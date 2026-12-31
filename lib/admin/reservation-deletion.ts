import { FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { appendAuditEvent } from './audit-server.ts';
import type { AuditActor } from './audit';

function financialSnapshot(reservation: Record<string, any>) {
  const operations = reservation.operations ?? {};
  const referredBy = reservation.referredBy ?? null;
  return {
    reservationCode: reservation.reservationCode ?? null,
    packageId: reservation.packageId ?? reservation.experienceId ?? null,
    packageTitle: reservation.packageTitle ?? reservation.experienceTitle ?? null,
    date: reservation.date ?? null,
    people: reservation.people ?? null,
    amountTotal: reservation.amountTotal ?? null,
    currency: reservation.currency ?? null,
    paymentMethod: reservation.paymentMethod ?? null,
    status: reservation.status ?? null,
    serviceExecutedAt: reservation.serviceExecutedAt ?? null,
    createdAt: reservation.createdAt ?? null,
    customerName: reservation.customerName ?? null,
    selectedExtras: reservation.selectedExtras ?? [],
    pricingSnapshot: reservation.pricingSnapshot ?? null,
    mercadoPagoPaymentId: reservation.mercadoPagoPaymentId ?? null,
    mercadoPagoPreferenceId: reservation.mercadoPagoPreferenceId ?? null,
    mercadoPagoStatus: reservation.mercadoPagoStatus ?? null,
    externalReference: reservation.externalReference ?? null,
    orderId: reservation.orderId ?? null,
    checkoutIntentId: reservation.checkoutIntentId ?? null,
    operations: {
      serviceExecuted: Boolean(operations.serviceExecuted),
      sellerHotelId: operations.sellerHotelId ?? '',
      sellerHotelName: operations.sellerHotelName ?? '',
      commissionMethod: operations.commissionMethod ?? '',
      commissions: operations.commissions ?? null,
      providers: operations.providers ?? [],
      addonProviders: operations.addonProviders ?? [],
      costsComplete: Boolean(operations.costsComplete),
    },
    referredBy: referredBy
      ? {
          vendorId: referredBy.vendorId ?? '',
          vendorName: referredBy.vendorName ?? '',
          code: referredBy.code ?? '',
          commissionType: referredBy.commissionType ?? null,
          commissionValue: referredBy.commissionValue ?? null,
          commissionAmount: referredBy.payoutSnapshot
            ? referredBy.payoutSnapshot.baseCommission + referredBy.payoutSnapshot.bonusAmount : referredBy.commissionAmount ?? null,
          ...(referredBy.payoutSnapshot && { payoutSnapshot: referredBy.payoutSnapshot }),
          commissionCurrency: referredBy.commissionCurrency ?? null,
          payoutStatus: referredBy.payoutStatus ?? null,
        }
      : null,
  };
}

export function deletionArchiveSource(ref: DocumentReference, archive: { snapshotId?: unknown }) {
  return typeof archive.snapshotId === 'string' && /^[\w-]+$/.test(archive.snapshotId)
    ? ref.collection('snapshots').doc(archive.snapshotId) : ref;
}

export async function archiveReservation(db: Firestore, reservationId: string, actor: AuditActor, confirmationCode?: string) {
  const reservationRef = db.collection('reservas').doc(reservationId);
  const archiveRef = db.collection('reservationDeletionArchives').doc(reservationId);
  const snapshotRef = archiveRef.collection('snapshots').doc();
  return db.runTransaction(async (tx) => {
    const reservation = (await tx.get(reservationRef)).data();
    if (!reservation) return { alreadyDeleted: true };
    const code = String(reservation.reservationCode || reservationId);
    if (confirmationCode !== undefined && confirmationCode !== code) throw new ReservationArchiveConflict('El código de reserva no coincide.');
    const [payments, jobs] = await Promise.all([
      tx.get(reservationRef.collection('payments')),
      tx.get(db.collection('emailJobs').where('reservationId', '==', reservationId)),
    ]);
    if (jobs.docs.some((job) => job.get('status') === 'sending')) {
      throw new ReservationArchiveConflict('Hay un correo en proceso de envío. Esperá a que termine antes de eliminar.');
    }
    const cancellable = jobs.docs.filter((job) => ['pending', 'failed'].includes(job.get('status')));
    if (payments.size * 2 + cancellable.length > 450) {
      throw new ReservationArchiveConflict('La reserva supera el límite de registros para archivarla en una sola operación.');
    }
    const deletedAt = FieldValue.serverTimestamp();
    const deletedBy = actor.email ?? actor.uid;
    tx.create(snapshotRef, { reservation, deletedAt, deletedBy });
    tx.set(archiveRef, {
      reservationId, reservationCode: reservation.reservationCode ?? null,
      snapshotId: snapshotRef.id, deletedAt, deletedBy, restoredAt: null,
      financialSnapshot: financialSnapshot(reservation), paymentEventCount: payments.size,
      preservedOperationsLedger: true,
    });
    for (const payment of payments.docs) {
      tx.create(snapshotRef.collection('payments').doc(payment.id), payment.data());
      tx.delete(payment.ref);
    }
    for (const job of cancellable) {
      tx.update(job.ref, {
        status: 'cancelled', lastError: 'Reserva eliminada', cancelledBy: deletedBy ?? 'admin',
        cancelledAt: deletedAt, updatedAt: deletedAt, nextAttemptAt: null,
      });
    }
    tx.delete(reservationRef);
    appendAuditEvent(db, tx, actor, {
      module: 'reservations', action: 'delete', recordId: reservationId, label: code,
      before: financialSnapshot(reservation), after: { snapshotId: snapshotRef.id, cancelledEmailCount: cancellable.length },
    });
    return { alreadyDeleted: false };
  });
}

export class ReservationArchiveConflict extends Error {}

export async function restoreArchivedReservation(db: Firestore, reservationId: string, actor: AuditActor, expectedSnapshotId?: string) {
  const liveRef = db.collection('reservas').doc(reservationId);
  const archiveRef = db.collection('reservationDeletionArchives').doc(reservationId);
  return db.runTransaction(async (tx) => {
    const [live, archived] = await tx.getAll(liveRef, archiveRef);
    if (live.exists) throw new ReservationArchiveConflict('La reserva ya está disponible en Ventas.');
    const archive = archived.data();
    if (!archive?.snapshotId || archive.restoredAt) throw new ReservationArchiveConflict('No hay una copia completa disponible para restaurar.');
    if (expectedSnapshotId && archive.snapshotId !== expectedSnapshotId) {
      throw new ReservationArchiveConflict('La copia cambió. Volvé a abrir el detalle antes de restaurar.');
    }
    const source = deletionArchiveSource(archiveRef, archive);
    const [snapshot, payments] = await Promise.all([tx.get(source), tx.get(source.collection('payments'))]);
    const reservation = snapshot.get('reservation');
    if (!reservation?.status || source.path === archiveRef.path || archive.paymentEventCount !== payments.size || payments.size > 450) {
      throw new ReservationArchiveConflict('La copia de la reserva está incompleta.');
    }
    const now = Timestamp.now();
    const restoredBy = actor.email ?? actor.uid;
    const status = reservation.status;
    const emailDelivery = Object.fromEntries(Object.entries(reservation.emailDelivery ?? {}).map(([key, value]) => {
      const delivery = value as { status?: string };
      return [key, delivery?.status === 'queued' || delivery?.status === 'failed'
        ? { ...delivery, status: 'cancelled', error: 'Restaurada sin reactivar correos anteriores' } : value];
    }));
    tx.create(liveRef, {
      ...reservation,
      emailDelivery, voucherScheduledAt: null, updatedAt: now,
      statusHistory: [...(Array.isArray(reservation.statusHistory) ? reservation.statusHistory : []),
        { status, actor: 'admin', actorEmail: restoredBy, createdAt: now, note: 'Reserva restaurada desde Auditoría' }],
    });
  for (const payment of payments.docs) tx.create(liveRef.collection('payments').doc(payment.id), payment.data());
    tx.update(source, { restoredAt: now, restoredBy });
    tx.update(archiveRef, { restoredAt: now, restoredBy });
    appendAuditEvent(db, tx, actor, {
      module: 'reservations', action: 'restore', recordId: reservationId,
      label: String(reservation.reservationCode || reservationId), after: { status, snapshotId: source.id },
    });
  });
}
