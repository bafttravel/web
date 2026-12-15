import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { appendAuditEvent } from '../admin/audit-server.ts';
import type { AuditActor } from '../admin/audit';
import { contactRevision, currentHandover, handoverKey, reviewDaysUntil, reviewSchedule } from './email-review.ts';
import { sentVoucherMatchesDate, voucherScheduleFields } from '../vouchers/schedule.ts';
import { emailDeliveryPathForJobType } from './email-jobs.ts';
import { computeVentaFinance } from './finance.ts';
import { reservationBusinessStatus } from '../reservas/business-status.ts';

export async function recordHandover(db: Firestore, actor: AuditActor, id: string, revision: string) {
  return db.runTransaction(async tx => {
    const ref = db.collection('reservationHandovers').doc(id);
    const [reservation, last] = await Promise.all([tx.get(db.collection('reservas').doc(id)), tx.get(ref)]);
    const r = reservation.data();
    if (!r || revision !== contactRevision(reservation.updateTime!) || reviewDaysUntil(r, Date.now()) === null ||
      currentHandover(r, last.data())) return null;
    const record = { key: handoverKey(r), at: new Date().toISOString(), by: actor.email || actor.uid || 'Administración' };
    tx.set(ref, record);
    appendAuditEvent(db, tx, actor, { module: 'reservations', action: 'update', recordId: id, label: r.reservationCode,
      after: { documentationChannel: 'WhatsApp', deliveredAt: record.at, departure: r.date } });
    return { at: record.at, by: record.by };
  });
}

export function scheduleWindow(job: DocumentData, id: string, r: DocumentData, now: number) {
  if (job.status !== 'pending' || job.attempts || job.claimId || job.firstProviderAttemptAt || job.providerMessageId ||
    job.sentAt || job.dispatchKey || job.cancelledBy || job.failureKind || job.retryAttempts)
    return null;
  const voucher = ['cliente_confirmacion', 'cliente_voucher_48hs'].includes(job.type);
  const active = r.emailDelivery?.[emailDeliveryPathForJobType(job.type).split('.')[1]];
  if (active?.jobId !== id || active.status !== 'queued' || r.cancelledByOperator || r.status === 'cancelled' ||
      job.type === 'cliente_cancelacion' || job.type.startsWith('cliente_') && (r.whatsappOnly || !job.to ||
        String(job.to).trim().toLowerCase() !== String(r.customerEmail).trim().toLowerCase() ||
        (r.statusLinkVersion ?? null) !== (job.statusLinkVersion ?? null))) return null;
  const schedule = reviewSchedule(r, now);
  if (schedule.kind !== 'scheduled' || reviewDaysUntil(r, now) === null ||
    voucher && (r.voucherSent || !sentVoucherMatchesDate(job, r.date, schedule))) return null;
  const first = Math.ceil(Math.max(now + 1, voucher ? schedule.nextAttemptAtMs : now) / 60_000) * 60_000;
  const last = Math.floor((schedule.departureAtMs - 1) / 60_000) * 60_000;
  return first > last ? null : { first: new Date(first).toISOString(), last: new Date(last).toISOString() };
}

export function scheduleConflict(job: DocumentData, id: string, r: DocumentData, time: number, now: number) {
  const window = scheduleWindow(job, id, r, now);
  if (!window) return 'El envío ya no admite cambios. Revisá la reserva y los intentos anteriores.';
  if (!Number.isFinite(time) || time < Date.parse(window.first) || time > Date.parse(window.last))
    return 'Elegí un horario futuro dentro del intervalo permitido y anterior a la salida.';
  return null;
}

export async function rescheduleMail(db: Firestore, actor: AuditActor, id: string, revision: string, time: number) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(db.collection('emailJobs').doc(id));
    const job = snap.data();
    if (!job?.reservationId || revision !== contactRevision(snap.updateTime!)) return 'Cambió el correo. Actualizá la bandeja.';
    const reservation = await tx.get(db.collection('reservas').doc(job.reservationId));
    const r = reservation.data();
    if (!r) return 'No encontramos la reserva.';
    const now = Date.now();
    const conflict = scheduleConflict(job, id, r, time, now);
    if (conflict) return conflict;
    const voucher = ['cliente_confirmacion', 'cliente_voucher_48hs'].includes(job.type);
    if (voucher) {
      const payments = await tx.get(reservation.ref.collection('payments'));
      const finance = computeVentaFinance(r as Parameters<typeof computeVentaFinance>[0],
        payments.docs.map(p => p.data()) as Parameters<typeof computeVentaFinance>[1]);
      if (reservationBusinessStatus({ status: r.status, complimentary: r.complimentary }, finance) !== 'completed')
        return 'El voucher requiere el pago completo o una cortesía.';
    }
    const nextAttemptAt = Timestamp.fromMillis(time);
    // Preserve the itinerary anchor even on legacy jobs, so reconciliation keeps the chosen time.
    tx.update(snap.ref, { nextAttemptAt, updatedAt: Timestamp.now(), ...(voucher && voucherScheduleFields(reviewSchedule(r, now))) });
    if (voucher) tx.update(reservation.ref, { voucherScheduledAt: nextAttemptAt });
    appendAuditEvent(db, tx, actor, { module: 'emails', action: 'update', recordId: id, label: r.reservationCode,
      before: { nextAttemptAt: job.nextAttemptAt }, after: { nextAttemptAt, reason: 'Reprogramación manual' } });
    return null;
  });
}
