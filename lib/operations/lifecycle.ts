import { Timestamp } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebaseAdmin';
import { snapshotOperations } from './server';
import { EMPTY_RESERVATION_OPERATIONS, type PackageOperations } from './types';
import { buildAdminNuevaReservaHtml, buildAdminNuevaReservaText, buildClienteCompraConfirmadaHtml, buildClienteCompraConfirmadaText, buildClienteVoucherEmail } from '@/lib/emails/reserva-confirmada';
import { getFromEmail } from '@/lib/resend';
import { INTERNAL_NOTIFICATIONS_EMAIL, SITE_NAME } from '@/lib/constants';
import { calculateVoucherReminderSchedule, sentVoucherMatchesDate, voucherScheduleFields } from '@/lib/vouchers/schedule';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBusinessStatus, reservationServiceExecuted } from '@/lib/reservas/business-status';
import { appendAuditEvent } from '@/lib/admin/audit-server';
import type { AuditActor } from '@/lib/admin/audit';

const escape = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const actor: AuditActor = { uid: 'reservation-workflow', role: 'system', email: null, ip: null, browser: null };
/** Stable job IDs + transaction: retries never enqueue another sale notification. */
export async function prepareReservationOperations(reservationId: string, queueCustomer = false) {
  if (!adminDb) throw new Error('Firebase Admin no está configurado');
  const db = adminDb;
  const ref = db.collection('reservas').doc(reservationId);
  const initial = await ref.get();
  if (!initial.exists) return;
  const data = initial.data()!;
  const packageId = String(data.packageId ?? data.experienceId ?? '');
  const packageOps = packageId ? await db.collection('packageOperations').doc(packageId).get() : null;
  const operations = data.operations ?? await snapshotOperations({ ...EMPTY_RESERVATION_OPERATIONS, channel: data.createdByAdmin ? 'front' : 'web' }, packageOps?.data() as PackageOperations | undefined);
  const vendor = data.referredBy?.vendorId ? await db.collection('vendors').doc(data.referredBy.vendorId).get() : null;
  const now = Timestamp.now();
  const confirmed = ['reserved', 'completed'].includes(data.status);
  const paymentDocs = (queueCustomer && data.customerEmail || vendor?.exists) ? await ref.collection('payments').get() : null;
  const finance = computeVentaFinance(data as Parameters<typeof computeVentaFinance>[0], (paymentDocs?.docs.map((doc) => doc.data()) ?? []) as Parameters<typeof computeVentaFinance>[1]);
  const businessStatus = reservationBusinessStatus({ status: data.status, complimentary: data.complimentary }, finance);
  const emailVersion = data.statusLinkVersion ? `_${data.statusLinkVersion}` : '';
  const jobs: Array<{ id: string; type: string; to: string; subject: string; html: string; text: string; nextAttemptAt: Timestamp; path: string }> = [];
  const title = String(data.packageTitle ?? data.experienceTitle ?? SITE_NAME);
  const code = String(data.reservationCode ?? reservationId);
  const siteUrl = String(process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/+$/, '');
  if (businessStatus === 'completed' && vendor?.exists && vendor.data()?.active && vendor.data()?.email) {
    const text = `Venta confirmada\nReserva: ${code}\nExcursión: ${title}\nFecha: ${data.date}\nPasajeros: ${data.people}\nCliente: ${data.customerName ?? ''}\nImporte: ${(Number(data.amountTotal) / 100).toFixed(2)} ${String(data.currency).toUpperCase()}`;
    jobs.push({ id: `${reservationId}_vendedor_aviso`, type: 'vendedor_aviso', to: vendor.data()!.email, subject: `Venta confirmada: ${title}`, html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Una venta referida por vos fue confirmada</h2><p>${escape(text).replace(/\n/g, '<br/>')}</p></div>`, text, nextAttemptAt: now, path: 'vendorNotification' });
  }
  const emailData = { customerName: String(data.customerName ?? ''), experienceTitle: title, dateFormatted: String(data.date), peopleLabel: `${data.people} pasajeros`, amountFormatted: `${(Number(data.amountTotal) / 100).toFixed(2)} ${String(data.currency).toUpperCase()}`, reservationCode: code, lookupUrl: siteUrl ? `${siteUrl}/consultar-reserva?code=${encodeURIComponent(code)}` : undefined, sessionId: reservationId, customerEmail: String(data.customerEmail ?? ''), pickupAddress: operations.pickupAddress, pickupTime: operations.pickupTime, pickupHotel: operations.pickupHotelName };
  if (confirmed && queueCustomer && INTERNAL_NOTIFICATIONS_EMAIL && !data.emailDelivery?.adminNotification?.jobId) jobs.push({ id: `${reservationId}_admin_aviso`, type: 'admin_aviso', to: INTERNAL_NOTIFICATIONS_EMAIL, subject: `Nueva reserva: ${title}`, html: buildAdminNuevaReservaHtml(emailData), text: buildAdminNuevaReservaText(emailData), nextAttemptAt: now, path: 'adminNotification' });
  if (confirmed && queueCustomer && data.customerEmail) {
    const nowConfirmed = data.createdByAdmin && businessStatus === 'completed' &&
      data.confirmationBusinessStatus && data.confirmationBusinessStatus !== 'completed' &&
      data.emailDelivery?.customerConfirmation?.status === 'sent';
    if (!data.emailDelivery?.customerConfirmation?.jobId || nowConfirmed) jobs.push({ id: `${reservationId}_cliente_confirmacion_compra${emailVersion}${nowConfirmed ? '_pagada' : ''}`, type: 'cliente_confirmacion_compra', to: data.customerEmail, subject: `Estado de tu reserva: ${title}`, html: buildClienteCompraConfirmadaHtml(emailData), text: buildClienteCompraConfirmadaText(emailData), nextAttemptAt: now, path: 'customerConfirmation' });
    if (businessStatus === 'completed' && !reservationServiceExecuted({ status: data.status, createdByAdmin: data.createdByAdmin, serviceExecutedAt: data.serviceExecutedAt, operations, statusHistory: data.statusHistory })) {
      const schedule = calculateVoucherReminderSchedule({
        date: data.date,
        departureTime: operations.pickupTime || data.departureTime,
        timeZone: data.timeZone ?? data.timezone,
        nowMs: now.toMillis(),
      });
      if (schedule.kind === 'scheduled') {
        const previousId = data.emailDelivery?.customerVoucher?.jobId;
        const previous = previousId ? (await db.collection('emailJobs').doc(previousId).get()).data() : null;
        const replacement = previous?.status === 'sent' && !sentVoucherMatchesDate(previous, data.date, schedule);
        const jobId = replacement ? `${reservationId}_cliente_voucher_48hs${emailVersion}_${schedule.reminderAtMs}`
          : previousId || `${reservationId}_cliente_voucher_48hs${emailVersion}`;
        jobs.push({
          id: jobId, type: 'cliente_voucher_48hs', to: data.customerEmail,
          ...buildClienteVoucherEmail(emailData),
          nextAttemptAt: Timestamp.fromMillis(schedule.nextAttemptAtMs), path: 'customerVoucher',
        });
      }
    }
  }
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const existing = await Promise.all(jobs.map((j) => tx.get(db.collection('emailJobs').doc(j.id))));
    if (!current.exists) return;
    if (!current.get('operations')) {
      tx.update(ref, { operations });
      appendAuditEvent(db, tx, actor, {
        module: 'reservations', action: 'update', recordId: reservationId, label: code, after: { operations },
      });
    }
    if (!['reserved', 'completed'].includes(current.data()?.status)) return;
    jobs.forEach((j, i) => {
      const currentData = current.data()!;
      if (j.type.startsWith('cliente_') && (currentData.customerEmail !== j.to ||
          currentData.statusLinkVersion !== data.statusLinkVersion || currentData.financeVersion !== data.financeVersion)) return;
      if (j.type === 'cliente_voucher_48hs' && (currentData.date !== data.date ||
          currentData.emailDelivery?.customerVoucher?.jobId !== data.emailDelivery?.customerVoucher?.jobId)) return;
      if (j.type === 'cliente_voucher_48hs' && reservationServiceExecuted({ status: currentData.status,
        createdByAdmin: currentData.createdByAdmin, serviceExecutedAt: currentData.serviceExecutedAt, operations: currentData.operations, statusHistory: currentData.statusHistory })) return;
      const voucherSchedule = j.type === 'cliente_voucher_48hs'
        ? calculateVoucherReminderSchedule({
            date: currentData.date,
            departureTime: currentData.operations?.pickupTime || currentData.departureTime,
            timeZone: currentData.timeZone ?? currentData.timezone,
            nowMs: now.toMillis(),
          })
        : null;
      if (voucherSchedule && voucherSchedule.kind !== 'scheduled') return;
      const nextAttemptAt = voucherSchedule?.kind === 'scheduled'
        ? Timestamp.fromMillis(voucherSchedule.nextAttemptAtMs)
        : j.nextAttemptAt;
      const prior = existing[i].data();
      if (prior && (prior.cancelledBy || voucherSchedule?.kind !== 'scheduled' || prior.status === 'sent' || prior.status === 'sending' ||
          prior.status !== 'cancelled' && prior.scheduledReminderAtMs === voucherSchedule.reminderAtMs)) return;
      tx.set(db.collection('emailJobs').doc(j.id), {
        type: j.type,
        status: 'pending',
        to: j.to,
        from: getFromEmail(),
        subject: j.subject,
        html: j.html,
        text: j.text,
        reservationId,
        ...(j.type.startsWith('cliente_') ? { statusLinkVersion: data.statusLinkVersion ?? null } : {}),
        attempts: 0,
        lastError: null,
        nextAttemptAt,
        ...(voucherSchedule ? voucherScheduleFields(voucherSchedule) : {}),
        createdAt: now,
        updatedAt: now,
      });
      tx.update(ref, {
        [`emailDelivery.${j.path}`]: { status: 'queued', jobId: j.id, provider: 'resend', sentAt: null },
        ...(j.path === 'customerVoucher' ? { voucherScheduledAt: nextAttemptAt, voucherSent: false, voucherSentAt: null } : {}),
        ...(j.path === 'customerConfirmation' ? { confirmationBusinessStatus: businessStatus } : {}),
      });
      appendAuditEvent(db, tx, actor, {
        module: 'emails', action: prior ? 'update' : 'create', recordId: j.id, label: code,
        before: prior ? { status: prior.status, nextAttemptAt: prior.nextAttemptAt } : null,
        after: { status: 'pending', nextAttemptAt, type: j.type, recipient: j.to, reservationId },
      });
    });
  });
}
