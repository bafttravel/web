import { createHash } from 'node:crypto';
import { FieldPath, FieldValue, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import type { BusinessReservation } from '@/lib/operations/calculations';
import { historicalRateScopes, planHistoricalRates, type HistoricalRateScope } from '@/lib/operations/commercial-rates';
import { readCommercialCatalogs } from '@/lib/operations/server';
import type { LedgerEntry, PaymentRecord } from '@/lib/operations/types';
import { guardAdmin } from '@/lib/vendor-admin';

export const runtime = 'nodejs';
export const maxDuration = 60;
const PAGE_SIZE = 25;
const documentId = z.string().min(1).max(1500).refine((id) => !id.includes('/') && id !== '.' && id !== '..');
const scopeSchema = z.enum(historicalRateScopes).default('all');
const applySchema = z.object({
  scope: scopeSchema,
  ids: z.array(documentId).min(1).max(PAGE_SIZE).refine((ids) => new Set(ids).size === ids.length),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  replaceCustom: z.boolean(),
  reason: z.string().trim().min(3).max(160),
});
const headers = { 'Cache-Control': 'private, no-store' };

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
  })).digest('hex');
}

async function readPlans(db: Firestore, tx: Transaction, documents: DocumentSnapshot[], replaceCustom: boolean, scope: HistoricalRateScope) {
  const ledger = db.collection('operationsLedger');
  const inputs = await Promise.all(documents.map(async (doc) => {
    const reservation = { ...doc.data(), id: doc.id } as BusinessReservation;
    const [payments, movements] = await Promise.all([
      tx.get(doc.ref.collection('payments')), tx.get(ledger.where('reservationId', '==', doc.id)),
    ]);
    return {
      doc, reservation,
      payments: payments.docs.map((payment) => ({ ...payment.data(), id: payment.id, reservationId: doc.id })) as PaymentRecord[],
      ledger: movements.docs.map((entry) => ({ ...entry.data(), id: entry.id })) as LedgerEntry[],
    };
  }));
  const catalogFor = await readCommercialCatalogs(db, tx, inputs.map(({ reservation }) => reservation),
    inputs.flatMap(({ ledger }) => ledger.filter((entry) => entry.kind === 'provider_payment').map((entry) => entry.counterpartyId)));
  return inputs.map(({ doc, reservation, payments, ledger }) => ({
    doc, reservation, ...planHistoricalRates(reservation, payments, ledger, catalogFor(reservation), replaceCustom, scope),
  }));
}

function revisionOf(plans: Awaited<ReturnType<typeof readPlans>>, replaceCustom: boolean, scope: HistoricalRateScope) {
  return digest([scope, replaceCustom, plans.map(({ doc, operations, rows }) =>
    [doc.id, doc.updateTime?.seconds, doc.updateTime?.nanoseconds, operations, rows])]);
}

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const params = new URL(request.url).searchParams;
  const cursor = params.get('cursor');
  const scope = scopeSchema.safeParse(params.get('scope') ?? undefined);
  if (!scope.success) return NextResponse.json({ error: 'Alcance inválido.' }, { status: 400 });
  const replaceCustom = params.get('replaceCustom') === 'true';
  if (cursor !== null && !documentId.safeParse(cursor).success) return NextResponse.json({ error: 'Paginación inválida.' }, { status: 400 });
  const { db } = guard;
  try {
    const data = await db.runTransaction(async (tx) => {
      const ordered = db.collection('reservas').orderBy(FieldPath.documentId());
      const page = await tx.get((cursor ? ordered.startAfter(cursor) : ordered).limit(PAGE_SIZE));
      const plans = await readPlans(db, tx, page.docs, replaceCustom, scope.data);
      const changes = plans.filter((plan) => plan.operations);
      return {
        rows: plans.flatMap((plan) => plan.rows),
        batch: changes.length ? { ids: changes.map(({ doc }) => doc.id), revision: revisionOf(changes, replaceCustom, scope.data) } : null,
        cursor: page.size === PAGE_SIZE ? page.docs.at(-1)!.id : null,
        scanned: page.size,
      };
    }, { readOnly: true });
    return NextResponse.json(data, { headers });
  } catch (error) {
    console.error('[finanzas/recalculo] Vista previa', error);
    return NextResponse.json({ error: 'No se pudo calcular la vista previa.' }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = applySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá el lote y el motivo de la corrección.' }, { status: 400, headers });
  const { db } = guard;
  const actor = auditActor(request, guard.user);
  const { ids, revision, replaceCustom, reason, scope } = parsed.data;
  const receipt = db.collection('financeCorrections').doc(`commercial_${digest([actor.uid, revision, reason])}`);
  try {
    const result = await db.runTransaction(async (tx) => {
      const previous = await tx.get(receipt);
      if (previous.exists) return { applied: Number(previous.get('applied')) };
      const documents = await tx.getAll(...ids.map((id) => db.collection('reservas').doc(id)));
      if (documents.some((doc) => !doc.exists)) return null;
      const plans = await readPlans(db, tx, documents, replaceCustom, scope);
      if (plans.some((plan) => !plan.operations) || revisionOf(plans, replaceCustom, scope) !== revision) return null;
      for (const { doc, reservation, operations, rows } of plans) {
        tx.update(doc.ref, { operations, financeVersion: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
        appendAuditEvent(db, tx, actor, {
          module: 'commissions', action: 'update', recordId: doc.id, label: reservation.reservationCode || doc.id,
          before: { comisiones: reservation.operations?.commissions, partes: reservation.operations?.hotelCommissionParts, tarifas: reservation.operations?.providers },
          after: { motivo: reason, comisiones: operations?.commissions, partes: operations?.hotelCommissionParts, tarifas: operations?.providers,
            diferencias: rows.filter(({ after }) => after).map(({ party, currency, before, after }) => ({
              party, currency, anterior: before?.amount, corregido: after?.amount, pagado: after?.paid, saldo: after?.payable, excedente: after?.excess,
            })) },
        });
      }
      tx.create(receipt, { applied: plans.length, actor: actor.uid, reason, createdAt: FieldValue.serverTimestamp() });
      return { applied: plans.length };
    });
    return result ? NextResponse.json(result, { headers })
      : NextResponse.json({ error: 'Cambiaron las tarifas, las reservas o los movimientos. Generá una nueva vista previa.' }, { status: 409, headers });
  } catch (error) {
    console.error('[finanzas/recalculo] Aplicar', error);
    return NextResponse.json({ error: 'No se pudo aplicar este lote. Podés reintentar sin duplicar cambios.' }, { status: 500, headers });
  }
}
