import { FieldPath, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { calculateVoucherReminderSchedule, voucherScheduleFields } from '../vouchers/schedule.ts';
import { emailReservationRef, updateReservationEmailDelivery, type QueuedEmailJob } from './email-queue-server.ts';
import { MAX_EMAIL_RETRY_ATTEMPTS } from './email-batch.ts';

/** Reschedule jobs from before the 08:00 rule, including ones still waiting for their old due date. */
export async function migrateVoucherSchedule(db: Firestore) {
  const stateRef = db.collection('systemJobs').doc('voucher-schedule-08-argentina');
  await db.runTransaction(async (tx) => {
    const state = await tx.get(stateRef);
    if (state.get('done')) return;

    const pageSize = 50;
    const queue = db.collection('emailJobs').where('status', 'in', ['pending', 'failed']).orderBy(FieldPath.documentId()).limit(pageSize);
    const cursor = state.get('cursor');
    const page = await tx.get(typeof cursor === 'string' ? queue.startAfter(cursor) : queue);
    const candidates = page.docs.flatMap((doc) => {
      const job = doc.data() as QueuedEmailJob;
      if (!['cliente_voucher_48hs', 'cliente_confirmacion'].includes(job.type) || job.scheduledReminderAtMs != null ||
          job.status === 'failed' && !job.nextAttemptAt ||
          (job.retryAttempts ?? 0) >= MAX_EMAIL_RETRY_ATTEMPTS) return [];
      const ref = emailReservationRef(db, job);
      return ref ? [{ doc, job, ref }] : [];
    });
    const refs = [...new Map(candidates.map(({ ref }) => [ref.path, ref])).values()];
    const reservations = refs.length ? await tx.getAll(...refs) : [];
    const byPath = new Map(reservations.map((doc) => [doc.ref.path, doc]));
    const now = Timestamp.now();

    for (const { doc, job, ref } of candidates) {
      const reservation = byPath.get(ref.path);
      const data = reservation?.data();
      if (!data || data.status === 'cancelled' || (data.statusLinkVersion ?? null) !== (job.statusLinkVersion ?? null) ||
          (data.emailDelivery?.customerVoucher?.jobId && data.emailDelivery.customerVoucher.jobId !== doc.id)) continue;
      const schedule = calculateVoucherReminderSchedule({
        date: data.date, departureTime: data.operations?.pickupTime || data.pickupPointTime || data.serviceStartTime || data.departureTime,
        timeZone: data.timeZone ?? data.timezone, nowMs: now.toMillis(),
      });
      if (schedule.kind !== 'scheduled') continue;

      const oldAttempt = job.nextAttemptAt instanceof Timestamp ? job.nextAttemptAt.toMillis() : 0;
      const retryAt = job.status === 'failed' ? oldAttempt : 0;
      const nextAttemptAt = Timestamp.fromMillis(Math.max(schedule.nextAttemptAtMs, retryAt));
      tx.update(doc.ref, { nextAttemptAt, ...voucherScheduleFields(schedule), updatedAt: now });
      if (job.status === 'pending') updateReservationEmailDelivery(tx, reservation, doc.id, job, { status: 'queued', now, nextAttemptAt });
      else if (reservation) tx.update(reservation.ref, { voucherScheduledAt: nextAttemptAt });
    }

    tx.set(stateRef, { done: page.size < pageSize, cursor: page.docs.at(-1)?.id ?? cursor ?? null });
  });
}
