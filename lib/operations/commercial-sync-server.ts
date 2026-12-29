import { isDeepStrictEqual } from 'node:util';
import { FieldPath, FieldValue, Filter, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { appendAuditEvent, auditCollection } from '../admin/audit-server.ts';
import type { AuditActor } from '../admin/audit';
import { assignedProviderSplit, reservationFinancials, ruleAmount, type BusinessReservation } from './calculations.ts';
import { addonOrigin, commercialPackageId } from './commercial-rates.ts';
import { currencyCode } from './currency.ts';
import { effectiveLedger, reservationLiquidation } from './finance.ts';
import { readCommercialPage } from './server.ts';
import { PROVIDER_RATE_BASIS, type LedgerEntry, type PaymentRecord } from './types.ts';

const collection = 'commercialSyncJobs';
const pageSize = 25;
const system: AuditActor = { role: 'system', uid: 'commercial-sync', email: null, ip: null, browser: null };
type Source = 'excursion' | 'provider' | 'hotel' | 'history';
type Job = {
  source: Source; sourceId: string; eventId: string; actor: AuditActor; cursor: string | null;
  scanned: number; matched: number; changed: number; review: number;
};

// One outstanding cursor per source. A subsequent edit restarts its scan, never
// letting a worker for the previous version write back a stale cursor.
export function enqueueCommercialSync(db: Firestore, tx: Transaction, source: Source, sourceId: string, actor: AuditActor) {
  const eventId = db.collection(auditCollection).doc().id;
  const job: Job = { source, sourceId, eventId, actor, cursor: null, scanned: 0, matched: 0, changed: 0, review: 0 };
  // Admin changes take priority over the periodic repair, including when a scan is already running.
  tx.set(db.collection(collection).doc(`${source}_${sourceId}`), {
    ...job, pendingAt: source === 'history' ? Timestamp.fromMillis(0) : FieldValue.serverTimestamp(),
    ...(source === 'history' ? { providerSettlement: PROVIDER_RATE_BASIS } : {}),
  });
  return eventId;
}

export async function scheduleHistory(db: Firestore) {
  return db.runTransaction(async tx => {
    const last = await tx.get(db.collection(collection).doc('history_all'));
    // Finish an in-flight scan first. On upgrade, audit the new basis at the next cron tick.
    if (last.exists && (last.get('pendingAt') || (last.get('providerSettlement') === PROVIDER_RATE_BASIS
      && last.get('completedAt')?.toMillis() > Date.now() - 86_400_000))) return;
    const id = enqueueCommercialSync(db, tx, 'history', 'all', system);
    appendAuditEvent(db, tx, system, {
      module: 'commissions', action: 'create', recordId: id, label: 'Revisión automática de todas las ventas',
    }, id);
  });
}

function matches(job: Job, row: BusinessReservation) {
  switch (job.source) {
    case 'history': return true;
    case 'excursion': return commercialPackageId(row) === job.sourceId ||
      row.selectedExtras?.some(extra => addonOrigin(extra.source)?.packageId === job.sourceId);
    case 'hotel': return row.operations?.sellerHotelId === job.sourceId || row.operations?.pickupHotelId === job.sourceId;
    case 'provider': return row.operations?.providers?.some(p => p.providerId === job.sourceId) ||
      row.operations?.addonProviders?.some(p => p.providerId === job.sourceId);
  }
}

function reservationQuery(db: Firestore, job: Job) {
  const all = db.collection('reservas');
  // Imported extras can refer to an excursion other than the one sold.
  if (job.source === 'excursion') return all.where(Filter.or(Filter.where('packageId', '==', job.sourceId),
    Filter.where('experienceId', '==', job.sourceId), Filter.where('addonPackageIds', 'array-contains', job.sourceId))).orderBy(FieldPath.documentId());
  const keys = job.source === 'hotel' ? ['operations.sellerHotelId', 'operations.pickupHotelId'] : [];
  // Firestore cannot query a nested property of the providers array.
  const query = keys.length ? all.where(Filter.or(...keys.map(key => Filter.where(key, '==', job.sourceId)))) : all;
  return query.orderBy(FieldPath.documentId());
}

// If a hotel and a provider are edited together, each directory job must
// attribute only its own changes to the corresponding administrator.
export function commercialUpdateForSource(job: Pick<Job, 'source' | 'sourceId'>, stored: BusinessReservation, current: BusinessReservation) {
  const previous = stored.operations;
  const next = current.operations;
  if (!previous || !next || job.source === 'history' || job.source === 'excursion') return current;
  const operations = { ...previous };
  if (job.source === 'provider') {
    const updated = next.providers.find(p => p.providerId === job.sourceId);
    if (updated) operations.providers = previous.providers.map(p => p.providerId === job.sourceId ? updated : p);
    if (previous.addonProviders) operations.addonProviders = previous.addonProviders.map(term =>
      term.providerId === job.sourceId ? next.addonProviders?.find(item => item.index === term.index && item.providerId === term.providerId) ?? term : term);
  } else {
    if (previous.pickupHotelId === job.sourceId) operations.pickupHotelName = next.pickupHotelName;
    if (previous.sellerHotelId === job.sourceId) {
      operations.sellerHotelName = next.sellerHotelName;
      operations.commissions = next.commissions;
      if (next.hotelCommissionParts) {
        operations.hotelCommissionParts = next.hotelCommissionParts;
        operations.hotelCommissionPartsSource = 'catalog';
      }
    }
  }
  return { ...stored, operations };
}

export function commercialImpact(row: BusinessReservation, payments: PaymentRecord[], ledger: LedgerEntry[], names: Map<string, string>) {
  const ops = row.operations;
  const currency = currencyCode(row.currency);
  const finance = reservationFinancials(row, payments, ledger);
  // Reconstruct previous terms only for the audit. Payment validation always uses the live split.
  const waived = row.status === 'cancelled' && !finance.serviceExecuted;
  const basis = ops?.providers[0]?.rateBasis;
  if (!ops?.addonProviders?.length && finance.providers.length === 1 && basis !== PROVIDER_RATE_BASIS) {
    const provider = finance.providers[0];
    const old = assignedProviderSplit(ops, finance.base, row.people, currency);
    const baseOnly = basis === 'baft_commission';
    const payoutBase = baseOnly ? finance.base : finance.netSale;
    const legacyCost = !basis && finance.moneyComplete ? ruleAmount(provider.rule, finance.base, row.people, currency) : null;
    provider.commission = legacyCost !== null ? finance.base - legacyCost : old.commission;
    provider.amount = legacyCost ?? (old.commission !== null && payoutBase !== null ? payoutBase - old.commission : null);
    finance.providerCostIssue = old.issue;
    finance.providerCost = waived ? 0 : provider.amount ?? 0;
    finance.result = finance.result !== null && finance.netSale !== null && provider.amount !== null
      ? finance.netSale - (baseOnly ? finance.extras : 0) - provider.amount - finance.hotelCommission - finance.vendorCommission : null;
  }
  const sale = reservationLiquidation(row, finance, effectiveLedger(ledger), currency, names, names);
  const provider = sale.providers.length === 1 ? sale.providers[0] : null;
  const hotel = sale.hotel;
  const review = sale.commissionReviewReason || (sale.providers.some(p => p.status === 'review') || hotel?.status === 'review'
    ? 'Revisar saldos y movimientos' : null);
  return {
    proveedores: ops?.providers ?? [], adicionales: ops?.addonProviders ?? [],
    saldosProveedores: sale.providers.map(p => ({ id: p.id, costo: p.amount, pagado: p.paid, saldo: p.payable, excedente: p.paymentExcess ?? 0 })),
    hotel: ops?.sellerHotelName ?? '', retiro: ops?.pickupHotelName ?? '',
    criterioProveedor: !provider ? null : basis === PROVIDER_RATE_BASIS ? 'Comisión sobre la venta neta'
      : basis === 'baft_commission_net_sale' ? 'Venta neta menos comisión sobre la excursión'
      : basis === 'baft_commission' ? 'Base de la excursión menos comisión BAFT' : 'Tarifa histórica del proveedor',
    condicionesHotel: ops?.commissions ?? null, distribución: ops?.hotelCommissionParts ?? [],
    costoProveedor: sale.providerCost, comisiónBAFT: provider?.commission ?? null,
    pagadoProveedor: provider?.paid ?? null,
    pendienteProveedor: waived ? 0 : provider?.payable ?? null,
    excedenteProveedor: provider?.paymentExcess ?? null,
    comisiónHotel: hotel?.amount ?? null, pagarHotel: hotel?.payable ?? null, cobrarHotel: hotel?.receivable ?? null,
    comisiónVendedor: sale.vendor?.baseCommission ?? null, plusVendedor: sale.vendor?.bonusAmount ?? null,
    excedentePagoHotel: hotel?.paymentExcess ?? null, excedenteCobroHotel: hotel?.receiptExcess ?? null,
    resultadoBAFT: sale.commission,
    revisión: review,
  };
}

async function syncPage(db: Firestore) {
  return db.runTransaction(async tx => {
    const pending = await tx.get(db.collection(collection).orderBy('pendingAt', 'desc').limit(1));
    if (pending.empty) return null;
    const doc = pending.docs[0];
    const job = doc.data() as Job;
    const ordered = reservationQuery(db, job);
    const page = await tx.get((job.cursor ? ordered.startAfter(job.cursor) : ordered).limit(pageSize));
    const rows = page.docs.map(snap => ({ ...snap.data(), id: snap.id } as BusinessReservation)).filter(row => matches(job, row));
    const priced = await readCommercialPage(db, tx, rows);
    const changed = priced.map(item => ({ ...item, current: commercialUpdateForSource(job, item.stored, item.current) }))
      .filter(({ stored, current }) => !isDeepStrictEqual(stored.operations, current.operations));
    const changes = await Promise.all(changed.map(async ({ stored, current, ledger, catalog }) => {
      const ref = db.collection('reservas').doc(stored.id);
      const snapshot = await tx.get(ref.collection('payments'));
      const payments = snapshot.docs.map(p => ({ ...p.data(), id: p.id, reservationId: stored.id } as PaymentRecord));
      const names = new Map([...catalog.parties].map(([id, party]) => [id, party.name]));
      const vendorBonusPercent = stored.referredBy && catalog.vendorBonuses.get(stored.referredBy.vendorId);
      return { ref, current, before: commercialImpact({ ...stored, vendorBonusPercent }, payments, ledger, names),
        after: commercialImpact({ ...current, vendorBonusPercent }, payments, ledger, names) };
    }));
    const origin = { origen: job.source, registroOrigen: job.sourceId, eventoOrigen: job.eventId };
    for (const { ref, current, before, after } of changes) {
      tx.update(ref, { operations: current.operations, financeVersion: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
      appendAuditEvent(db, tx, job.actor, {
        module: 'commissions', action: 'update', recordId: ref.id, label: current.reservationCode || ref.id, before,
        after: { ...after, ...origin, excursión: commercialPackageId(current), moneda: currencyCode(current.currency), unidad: 'centavos' },
      });
    }
    const totals = {
      scanned: job.scanned + page.size, matched: job.matched + rows.length, changed: job.changed + changes.length,
      review: job.review + changes.filter(change => change.after.revisión).length,
    };
    const done = page.size < pageSize;
    tx.update(doc.ref, { ...totals, cursor: done ? null : page.docs.at(-1)!.id,
      ...(done ? { pendingAt: FieldValue.delete(), completedAt: FieldValue.serverTimestamp() } : {}),
    });
    if (done) appendAuditEvent(db, tx, job.actor, {
      module: 'commissions', action: 'update', recordId: job.eventId, label: 'Sincronización comercial finalizada',
      after: { ...origin, revisadas: totals.scanned, relacionadas: totals.matched, actualizadas: totals.changed, actualizadasPorRevisar: totals.review },
    });
    return { scanned: page.size, changed: changes.length, done };
  });
}

export async function runCommercialSync(db: Firestore, budgetMs = 40_000) {
  const deadline = Date.now() + budgetMs;
  const result = { scanned: 0, changed: 0, completed: 0 };
  do {
    const page = await syncPage(db);
    if (!page) return { ...result, hasMore: false };
    result.scanned += page.scanned;
    result.changed += page.changed;
    if (page.done) result.completed++;
  } while (Date.now() < deadline);
  return { ...result, hasMore: true };
}
