import { FieldPath, Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { appendAuditEvent } from '../admin/audit-server.ts';
import { reservationServiceExecuted } from '../reservas/business-status.ts';
import { calculateVoucherReminderSchedule } from '../vouchers/schedule.ts';

const voucher = (job: DocumentData) => ['cliente_voucher_48hs', 'cliente_confirmacion'].includes(job.type);

// A pending record alone is not proof of a duplicate. Require a current, dated
// replacement for the same passenger and never discard an uncertain attempt.
export function obsoleteVoucherIds(r: DocumentData, jobs: DocumentData[], now: number) {
  const active = r.emailDelivery?.customerVoucher;
  if (!active?.jobId || active.status !== 'queued' || r.voucherSent || r.cancelledByOperator ||
      !['reserved', 'completed'].includes(r.status) || reservationServiceExecuted({ ...r, status: r.status })) return [];
  const schedule = calculateVoucherReminderSchedule({
    date: r.date, timeZone: r.timeZone ?? r.timezone, nowMs: now,
    departureTime: r.operations?.pickupTime || r.pickupPointTime || r.serviceStartTime || r.departureTime,
  });
  const email = String(r.customerEmail ?? '').trim().toLowerCase();
  const matches = (j: DocumentData) => voucher(j) && j.status === 'pending' && !j.providerMessageId && !j.sentAt &&
    !j.firstProviderAttemptAt && !j.claimId && !j.dispatchKey && !j.attempts && !j.retryAttempts && !j.failureKind &&
    (j.statusLinkVersion ?? null) === (r.statusLinkVersion ?? null) && String(j.to ?? '').trim().toLowerCase() === email;
  const current = jobs.find(j => j.id === active.jobId);
  if (!email || schedule.kind !== 'scheduled' || !current || !matches(current) ||
      current.scheduledReminderAtMs !== schedule.reminderAtMs || !(current.nextAttemptAt instanceof Timestamp)) return [];
  return jobs.filter(j => j.id !== active.jobId && matches(j)).map(j => String(j.id));
}

export async function cancelObsoleteVouchers(db: Firestore, reservationId: string, expected?: { code: string; date: string; count: number }) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(db.collection('reservas').doc(reservationId));
    const r = snap.data();
    if (!r) return 0;
    const jobs = await tx.get(db.collection('emailJobs').where('reservationId', '==', reservationId).where('status', '==', 'pending'));
    const now = Timestamp.now();
    const obsolete = obsoleteVoucherIds(r, jobs.docs.map(doc => ({ ...doc.data(), id: doc.id })), now.toMillis());
    if (expected && (expected.code !== r.reservationCode || expected.date !== r.date || expected.count !== obsolete.length)) {
      throw new Error('Cambió la reserva o la cantidad de vouchers obsoletos.');
    }
    const reason = 'Voucher reemplazado por el envío vigente de la reserva.';
    const uid = 'voucher-deduplication';
    for (const job of jobs.docs) {
      if (!obsolete.includes(job.id)) continue;
      tx.update(job.ref, {
        status: 'cancelled', cancelledBy: uid, cancelledAt: now, updatedAt: now, nextAttemptAt: null, lastError: reason,
      });
      appendAuditEvent(db, tx, { uid, role: 'system', email: null, browser: null, ip: null }, {
        module: 'emails', action: 'cancel', recordId: job.id, label: r.reservationCode || reservationId,
        before: { status: 'pending', nextAttemptAt: job.get('nextAttemptAt') },
        after: { status: 'cancelled', reason, reservationId, replacement: r.emailDelivery.customerVoucher.jobId },
      });
    }
    return obsolete.length;
  });
}

/** Scan pending vouchers across all departure dates, independently of the urgent queue. */
export async function reconcileObsoleteVouchers(db: Firestore) {
  const state = db.collection('systemJobs').doc('voucher-deduplication');
  const previous = await state.get();
  if (previous.get('nextCheck') > Date.now()) return;
  const query = db.collection('emailJobs').where('status', '==', 'pending')
    .orderBy(FieldPath.documentId()).select('type', 'reservationId').limit(50);
  const cursor = previous.get('cursor');
  const page = await (cursor ? query.startAfter(cursor) : query).get();
  const ids = [...new Set(page.docs.filter(d => voucher(d.data())).map(d => d.get('reservationId'))
    .filter((id): id is string => typeof id === 'string' && !!id && !id.includes('/')))];
  const refs = ids.map(id => db.collection('reservas').doc(id));
  const reservations = refs.length ? await db.getAll(...refs, { fieldMask: ['emailDelivery.customerVoucher.jobId'] }) : [];
  for (const r of reservations) {
    const current = r.get('emailDelivery.customerVoucher.jobId');
    if (current && page.docs.some(d => d.get('reservationId') === r.id && voucher(d.data()) && d.id !== current)) {
      await cancelObsoleteVouchers(db, r.id);
    }
  }
  await state.set({ cursor: page.size === 50 ? page.docs.at(-1)!.id : null, nextCheck: Date.now() + (page.size === 50 ? 0 : 3_600_000) });
}
