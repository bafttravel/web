import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { deletionArchiveSource } from '@/lib/admin/reservation-deletion';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { buildFinanceReservationDetail, type FinanceDetailPayment, type FinanceDetailReservation } from '@/lib/operations/finance-detail';
import type { LedgerEntry } from '@/lib/operations/types';

export const runtime = 'nodejs';

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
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
      return buildFinanceReservationDetail({
        reservation, payments, ledger, relatedCodes, partyNames,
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
