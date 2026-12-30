import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { after } from 'next/server';
import { adminCreationTime } from '@/lib/admin/dates';
import { immediateEmailIds } from '@/lib/sales/email-batch';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';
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
export async function prepareReservationOperations(reservationId: string, queueCustomer = false, event?: 'itinerary' | 'manual' | 'repair' | 'contact') {
  if (!adminDb) throw new Error('Firebase Admin no está configurado');
  const db = adminDb;
  const ref = db.collection('reservas').doc(reservationId);
  const initial = await ref.get();
  if (!initial.exists) return;
  const data = initial.data()!;
  const packageId = String(data.packageId ?? data.experienceId ?? '');
  const customerOnly = event === 'repair' || event === 'contact';
  const packageOps = packageId && !data.operations && !customerOnly ? await db.collection('packageOperations').doc(packageId).get() : null;
  // An inactive provider in the commercial catalog must not block the passenger's email.
  const snapshot = !data.operations && !customerOnly ? await snapshotOperations({
    ...EMPTY_RESERVATION_OPERATIONS, channel: data.createdByAdmin ? 'front' : 'web',
  }, packageOps?.data() as PackageOperations | undefined, { currency: data.currency ?? '', webExtras: data.selectedExtras }).catch(error => {
    console.error('[operaciones] No se pudo preparar la ficha', reservationId, error);
    return null;
  }) : null;
  const operations = data.operations ?? snapshot ?? EMPTY_RESERVATION_OPERATIONS;
  const vendor = !customerOnly && data.referredBy?.vendorId ? await db.collection('vendors').doc(data.referredBy.vendorId).get() : null;
  const now = Timestamp.now();
  const confirmed = !data.cancelledByOperator && ['reserved', 'completed'].includes(data.status);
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
  if (!customerOnly && confirmed && queueCustomer && INTERNAL_NOTIFICATIONS_EMAIL && !data.emailDelivery?.adminNotification?.jobId) jobs.push({ id: `${reservationId}_admin_aviso`, type: 'admin_aviso', to: INTERNAL_NOTIFICATIONS_EMAIL, subject: `Nueva reserva: ${title}`, html: buildAdminNuevaReservaHtml(emailData), text: buildAdminNuevaReservaText(emailData), nextAttemptAt: now, path: 'adminNotification' });
  if (confirmed && queueCustomer && data.customerEmail && !data.whatsappOnly) {
    const nowConfirmed = businessStatus === 'completed' &&
      data.confirmationBusinessStatus && data.confirmationBusinessStatus !== 'completed' &&
      data.emailDelivery?.customerConfirmation?.status === 'sent';
    const changed = event === 'itinerary' && data.emailDelivery?.customerConfirmation?.status === 'sent';
    const suffix = changed ? `_viaje_${data.financeVersion}` : nowConfirmed ? '_pagada' : '';
    if ((!data.emailDelivery?.customerConfirmation?.jobId && data.emailDelivery?.customerConfirmation?.status !== 'sent') || nowConfirmed || changed) jobs.push({ id: `${reservationId}_cliente_confirmacion_compra${emailVersion}${suffix}`, type: 'cliente_confirmacion_compra', to: data.customerEmail, subject: `Estado de tu reserva: ${title}`, html: buildClienteCompraConfirmadaHtml(emailData), text: buildClienteCompraConfirmadaText(emailData), nextAttemptAt: now, path: 'customerConfirmation' });
    if (businessStatus === 'completed' && !reservationServiceExecuted({ status: data.status, createdByAdmin: data.createdByAdmin, serviceExecutedAt: data.serviceExecutedAt, operations, statusHistory: data.statusHistory })) {
      const schedule = calculateVoucherReminderSchedule({
        date: data.date,
        departureTime: operations.pickupTime || data.pickupPointTime || data.serviceStartTime || data.departureTime,
        timeZone: data.timeZone ?? data.timezone,
        nowMs: now.toMillis(),
      });
      if (schedule.kind === 'scheduled' && (data.emailDelivery?.customerVoucher?.jobId || !data.voucherSent && data.emailDelivery?.customerVoucher?.status !== 'sent')) {
        const previousId = data.emailDelivery?.customerVoucher?.jobId;
        const previous = previousId ? (await db.collection('emailJobs').doc(previousId).get()).data() : null;
        const replacement = previous?.status === 'sent' && !sentVoucherMatchesDate(previous, data.date, schedule);
        const jobId = replacement ? `${reservationId}_cliente_voucher_48hs${emailVersion}_${schedule.reminderAtMs}_${data.financeVersion ?? 0}`
          : previousId || `${reservationId}_cliente_voucher_48hs${emailVersion}`;
        jobs.push({
          id: jobId, type: 'cliente_voucher_48hs', to: data.customerEmail,
          ...buildClienteVoucherEmail(emailData),
          nextAttemptAt: Timestamp.fromMillis(schedule.nextAttemptAtMs), path: 'customerVoucher',
        });
      }
    }
  }
  const immediate = await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const existing = await Promise.all(jobs.map((j) => tx.get(db.collection('emailJobs').doc(j.id))));
    if (!current.exists) return;
    const history = event === 'repair'
      ? await tx.get(db.collection('emailJobs').where('reservationId', '==', reservationId).select('type')) : null;
    if (history && (businessStatus !== 'completed' || current.get('date') !== data.date || current.get('operations.automaticEmails') === false ||
        reservationServiceExecuted({ ...current.data(), status: current.get('status') }))) return;
    if (!current.get('operations') && snapshot) {
      const links = (packageOps?.data() as PackageOperations | undefined)?.addonLinks ?? [];
      for (const link of links) {
        if (snapshot.addonProviders?.some(rate => rate.addonId === link.addonId))
          tx.update(db.collection('globalAddons').doc(link.globalId), { uses: FieldValue.increment(1) });
      }
      tx.update(ref, { operations });
      appendAuditEvent(db, tx, actor, {
        module: 'reservations', action: 'update', recordId: reservationId, label: code, after: { operations },
      });
    }
    if (!['reserved', 'completed'].includes(current.data()?.status) || current.get('cancelledByOperator')) return;
    // Payment gateways may already have committed their jobs before this transaction.
    const delivery = { ...current.get('emailDelivery') };
    let voucherAt = adminCreationTime(current.get('voucherScheduledAt'));
    jobs.forEach((j, i) => {
      const currentData = current.data()!;
      if (history && (currentData.emailDelivery?.[j.path]?.jobId || ['sent', 'cancelled'].includes(currentData.emailDelivery?.[j.path]?.status) ||
          j.path === 'customerVoucher' && currentData.voucherSent ||
          history.docs.some(doc => doc.get('type') === j.type || j.path === 'customerVoucher' && doc.get('type') === 'cliente_confirmacion'))) return;
      if (j.path === 'customerConfirmation' && currentData.emailDelivery?.customerConfirmation?.jobId !== data.emailDelivery?.customerConfirmation?.jobId) return;
      if (j.type.startsWith('cliente_') && (currentData.customerEmail !== j.to ||
          currentData.statusLinkVersion !== data.statusLinkVersion || currentData.financeVersion !== data.financeVersion)) return;
      if (j.type === 'cliente_voucher_48hs' && (currentData.date !== data.date ||
          currentData.emailDelivery?.customerVoucher?.jobId !== data.emailDelivery?.customerVoucher?.jobId)) return;
      if (j.type === 'cliente_voucher_48hs' && reservationServiceExecuted({ status: currentData.status,
        createdByAdmin: currentData.createdByAdmin, serviceExecutedAt: currentData.serviceExecutedAt, operations: currentData.operations, statusHistory: currentData.statusHistory })) return;
      const voucherSchedule = j.type === 'cliente_voucher_48hs'
        ? calculateVoucherReminderSchedule({
            date: currentData.date,
            departureTime: currentData.operations?.pickupTime || currentData.pickupPointTime || currentData.serviceStartTime || currentData.departureTime,
            timeZone: currentData.timeZone ?? currentData.timezone,
            nowMs: now.toMillis(),
          })
        : null;
      if (voucherSchedule && voucherSchedule.kind !== 'scheduled') return;
      const nextAttemptAt = voucherSchedule?.kind === 'scheduled'
        ? Timestamp.fromMillis(voucherSchedule.nextAttemptAtMs)
        : j.nextAttemptAt;
      const prior = existing[i].data();
      if (prior && (prior.cancelledBy || prior.reservationId !== reservationId || prior.status === 'failed' && !prior.nextAttemptAt ||
          voucherSchedule?.kind !== 'scheduled' || prior.status === 'sent' || prior.status === 'sending' ||
          prior.status !== 'cancelled' && prior.scheduledReminderAtMs === voucherSchedule.reminderAtMs)) return;
      delivery[j.path] = { status: 'queued', jobId: j.id };
      if (voucherSchedule) voucherAt = nextAttemptAt.toMillis();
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
    return immediateEmailIds(customerOnly ? {
      customerConfirmation: delivery.customerConfirmation, customerVoucher: delivery.customerVoucher,
    } : delivery, now.toMillis(), voucherAt);
  });
  if (!immediate?.length || event === 'manual') return;
  // Start immediately, outside the retryable transaction. Next keeps the work alive
  // after acknowledging the payment; cron can take over if this worker is interrupted.
  const dispatch = async () => {
    for (const id of immediate) {
      try {
        const result = await sendEmailJobNow(id, { scheduled: true, reservationId });
        if (!result.ok && result.outcome === 'configuration') break;
      } catch (error) { console.error('[emails] Despacho inmediato', id, error); }
    }
  };
  if (event === 'repair') return dispatch();
  const work = dispatch();
  try { after(() => work); } catch { await work; }
}
