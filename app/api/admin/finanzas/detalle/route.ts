import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { guardAdmin } from '@/lib/vendor-admin';
import { deletionArchiveSource } from '@/lib/admin/reservation-deletion';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { buildFinanceReservationDetail, type FinanceDetailPayment, type FinanceDetailReservation } from '@/lib/operations/finance-detail';
import type { LedgerEntry } from '@/lib/operations/types';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { financialCorrectionSchema } from '@/lib/operations/payment-schemas';
import { commissionRuleSchema } from '@/lib/operations/schemas';
import { planFinancialCorrection } from '@/lib/operations/finance-correction';
import { resolveHotelCommissions } from '@/lib/operations/hotel-commissions';
import type { Counterparty, PackageOperations } from '@/lib/operations/types';
import { commercialRateOrigins, liveCommercialRates } from '@/lib/operations/commercial-rates';
import { readCommercialCatalogs } from '@/lib/operations/server';

export const runtime = 'nodejs';

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export async function PATCH(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = financialCorrectionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.find(({ code }) => code === 'custom')?.message ||
    'Revisá los medios de pago, los importes y la fecha.' }, { status: 400 });
  const input = parsed.data;
  const { db } = guard;
  const actor = auditActor(request, guard.user);
  const ref = db.collection('reservas').doc(input.reservationId);
  const payments = ref.collection('payments');
  const ledger = db.collection('operationsLedger');
  const receipt = db.collection('financeCorrections').doc(input.requestId);
  const fingerprint = digest(input);

  try {
    const result = await db.runTransaction(async (tx) => {
      const existing = input.expected ? await tx.get(receipt) : null;
      if (existing?.exists) {
        if (existing.get('fingerprint') !== fingerprint || existing.get('actor') !== actor.uid) {
          throw new Error('Esta corrección ya fue registrada. Volvé a abrir el detalle.');
        }
        return { saved: true };
      }
      const [snapshot, paymentDocs, movements] = await Promise.all([
        tx.get(ref), tx.get(payments), tx.get(ledger.where('reservationId', '==', ref.id)),
      ]);
      if (!snapshot.exists) throw new Error('Solo se pueden corregir reservas activas en el sistema.');
      const stored = { ...snapshot.data(), id: ref.id } as FinanceDetailReservation;
      const paymentRows = paymentDocs.docs.map((doc) => ({ ...doc.data(), id: doc.id, reservationId: ref.id })) as FinanceDetailPayment[];
      const ledgerRows = movements.docs.map((doc) => ({ ...doc.data(), id: doc.id })) as LedgerEntry[];
      const catalogFor = await readCommercialCatalogs(db, tx, [stored]);
      const reservation = liveCommercialRates(stored, ledgerRows, catalogFor(stored));
      let currentRules: Counterparty['commissions'] | undefined;
      if (input.edit.kind === 'commission' && input.edit.parts.some(({ rule }) => !rule)) {
        const hotelId = reservation.operations?.sellerHotelId;
        const packageId = reservation.packageId || reservation.experienceId;
        const [hotel, packageOps] = await Promise.all([
          validId(hotelId) ? tx.get(db.collection('counterparties').doc(hotelId)) : null,
          validId(packageId) ? tx.get(db.collection('packageOperations').doc(packageId)) : null,
        ]);
        const directory = hotel?.data() as Counterparty | undefined;
        const override = (packageOps?.data() as PackageOperations | undefined)?.hotels?.find((row) => row.hotelId === hotelId);
        currentRules = resolveHotelCommissions(directory?.kind === 'hotel' ? directory.commissions : undefined, override);
        for (const key of ['cash', 'deposit', 'creditCard'] as const) {
          if (!commissionRuleSchema.safeParse(currentRules[key]).success) delete currentRules[key];
        }
      }
      const now = new Date();
      const operation = planFinancialCorrection({ reservation, payments: paymentRows, ledger: ledgerRows }, input, now, currentRules);
      const versions = [snapshot, ...paymentDocs.docs, ...movements.docs].map((doc) =>
        [doc.ref.path, doc.updateTime?.seconds, doc.updateTime?.nanoseconds]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      const expected = digest([actor.uid, input.reservationId, input.requestId, input.edit, versions, operation.preview]);
      if (!input.expected) return { ...operation.preview, expected };
      if (input.expected !== expected) throw new Error('Los datos financieros cambiaron. Revisá la vista previa antes de guardar.');
      const { originalPayment, originalMovement, reversal, paymentParts, movementParts } = operation;
      const recordedBy = actor.email ?? actor.uid ?? 'admin';
      if (originalPayment) {
        tx.update(payments.doc(originalPayment.id), {
          status: 'voided', correctedBy: paymentParts[0].id, correctionReason: input.reason, correctedAt: now, updatedAt: now,
        });
        for (const { id, ...payment } of paymentParts) tx.create(payments.doc(id), { ...payment, recordedBy, updatedAt: now });
      }
      for (const { id, ...movement } of reversal ? [reversal, ...movementParts] : []) {
        tx.create(ledger.doc(id), { ...movement, recordedBy, createdAt: FieldValue.serverTimestamp() });
      }
      tx.update(ref, { financeVersion: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp(),
         ...(input.edit.kind === 'commission' ? {
           'operations.hotelCommissionParts': operation.next.reservation.operations?.hotelCommissionParts,
           'operations.hotelCommissionPartsSource': operation.next.reservation.operations?.hotelCommissionPartsSource,
         } : {}),
        statusHistory: FieldValue.arrayUnion({ status: reservation.status, actor: actor.role, actorEmail: recordedBy,
          createdAt: now, note: `Corrección financiera: ${input.reason}` }),
      });
      tx.create(receipt, { fingerprint, actor: actor.uid, createdAt: FieldValue.serverTimestamp() });
      appendAuditEvent(db, tx, actor, {
        module: input.edit.kind === 'commission' ? 'commissions' : 'payments', action: 'update',
        recordId: originalPayment?.id ?? originalMovement?.id ?? ref.id, label: reservation.reservationCode ?? ref.id,
        before: { balances: operation.preview.before, movement: originalPayment ?? originalMovement,
          commissionParts: input.edit.kind === 'commission' ? reservation.operations?.hotelCommissionParts : undefined,
          commissionMethod: input.edit.kind === 'commission' ? reservation.operations?.commissionMethod : undefined },
        after: { reason: input.reason, balances: operation.preview.after, replacements: originalPayment ? paymentParts : movementParts,
          commissionParts: input.edit.kind === 'commission' ? operation.next.reservation.operations?.hotelCommissionParts : undefined },
      });
      return { saved: true };
    }, input.expected ? undefined : { readOnly: true });
    if ('saved' in result && input.edit.kind === 'passenger') {
      await import('@/lib/operations/lifecycle').then(({ prepareReservationOperations }) => prepareReservationOperations(ref.id, true))
        .catch((error) => console.error('[finanzas/detalle] No se pudieron preparar los avisos', error));
    }
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof Error && !('code' in error)) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[finanzas/detalle] Error guardando corrección', error);
    return NextResponse.json({ error: 'No se pudo procesar la corrección. Volvé a intentarlo.' }, { status: 500 });
  }
}

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { db } = guard;
  const params = new URL(request.url).searchParams;
  const requestedReservation = params.get('reserva');
  const requestedMovement = params.get('movimiento');
  if (!(validId(requestedReservation) && !requestedMovement || !requestedReservation && validId(requestedMovement))) {
    return NextResponse.json({ error: 'Seleccioná una reserva o un movimiento válido' }, { status: 400 });
  }

  try {
    const reservations = db.collection('reservas');
    const archives = db.collection('reservationDeletionArchives');
    const ledgerCollection = db.collection('operationsLedger');
    const detail = await db.runTransaction(async (tx) => {
      // Legacy financial entries can exist without a linked reservation.
      const requested = requestedMovement ? await tx.get(ledgerCollection.doc(requestedMovement)) : null;
      if (requested && !requested.exists) return null;
      const linkedId: unknown = requested?.data()?.reservationId;
      const reservationId = requestedReservation || (validId(linkedId) ? linkedId : '');
      const [live, linkedMovements] = reservationId ? await Promise.all([
        tx.get(reservations.doc(reservationId)),
        tx.get(ledgerCollection.where('reservationId', '==', reservationId)),
      ]) : [null, null];
      const archive = reservationId && !live?.exists ? await tx.get(archives.doc(reservationId)) : null;
      const archivedDoc = archive?.data();
      const paymentSource = live?.exists ? live.ref : archive?.exists && archivedDoc ? deletionArchiveSource(archive.ref, archivedDoc) : null;
      const rawReservation = live?.data() ?? archivedDoc?.financialSnapshot;
      const reservation = rawReservation ? { ...rawReservation, id: reservationId } as FinanceDetailReservation : null;
      const ledger = (linkedMovements?.docs ?? (requested ? [requested] : []))
        .map((doc) => ({ ...doc.data(), id: doc.id })) as LedgerEntry[];
      if (!reservation && !ledger.length && !archivedDoc) return null;

      const partyIds = [...new Set([...ledger.map((entry) => entry.counterpartyId), reservation?.operations?.sellerHotelId].filter(validId))];
      const pairedIds = [...new Set(ledger.map((entry) => entry.pairedReservationId).filter(validId))];
      const [paymentDocs, partyDocs, pairedDocs] = await Promise.all([
        paymentSource ? tx.get(paymentSource.collection('payments')) : null,
        partyIds.length ? tx.getAll(...partyIds.map((id) => db.collection('counterparties').doc(id))) : [],
        pairedIds.length ? tx.getAll(...pairedIds.map((id) => reservations.doc(id))) : [],
      ]);
      const archivedPaired = pairedDocs.filter((doc) => !doc.exists).map((doc) => archives.doc(doc.id));
      const pairedArchives = archivedPaired.length ? await tx.getAll(...archivedPaired) : [];
      const relatedCodes = new Map([...pairedDocs, ...pairedArchives].map((doc) => [doc.id, String(doc.data()?.reservationCode || doc.id)]));
      const partyNames = new Map(partyDocs.map((doc) => [doc.id, String(doc.data()?.name ?? '')]));
      const payments = (paymentDocs?.docs ?? []).map((doc) => ({ ...doc.data(), id: doc.id, reservationId })) as FinanceDetailPayment[];
      const catalog = reservation && live?.exists ? (await readCommercialCatalogs(db, tx, [reservation]))(reservation) : null;
      return buildFinanceReservationDetail({
        reservation: reservation && catalog ? liveCommercialRates(reservation, ledger, catalog) : reservation,
        rateOrigins: reservation && catalog ? commercialRateOrigins(reservation, ledger, catalog) : undefined,
        payments, ledger, relatedCodes, partyNames,
        archived: archivedDoc ? { deletedAt: archivedDoc.deletedAt, deletedBy: archivedDoc.deletedBy } : null,
      });
    }, { readOnly: true });

    if (!detail) return NextResponse.json({ error: 'No encontramos la reserva ni sus movimientos' }, { status: 404 });
    return NextResponse.json(serializeFirestoreData(detail), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[admin/finanzas] No se pudo consultar el detalle', error);
    return NextResponse.json({ error: 'No se pudo cargar el detalle financiero' }, { status: 500 });
  }
}
