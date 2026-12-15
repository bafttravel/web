import { adminDb } from '@/lib/firebaseAdmin';
import { buildClienteCompraConfirmadaHtml, buildClienteCompraConfirmadaText } from '@/lib/emails/reserva-confirmada';
import { buildVoucherReminder, voucherReminderContent } from '@/lib/vouchers/delivery';
import { voucherData } from '@/lib/vouchers/model';
import { CONTACT_INFO, RESERVATIONS_EMAIL, SITE_NAME } from '@/lib/constants';
import { decideVoucherDelivery } from '@/lib/vouchers/schedule';
import { reservationStatusUrl } from '@/lib/reservas/status-link';
import { computeVentaFinance, financeStatusLabel } from '@/lib/sales/finance';
import { reservationBreakdown, reservationMoneyDetails, type ReservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { legacyBaseUnitAmountAt, reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { fractionDigitsForCents } from '@/lib/utils/currency';
import { reservationBusinessStatus, reservationServiceExecuted, reservationStatusLabels } from '@/lib/reservas/business-status';
import { emailDeliveryPathForJobType, type VentaEmailJobType } from '@/lib/sales/email-jobs';
import { reservationMessageHtml, reservationMessageText } from '@/lib/emails/reservation-message';
import type { Timestamp } from 'firebase-admin/firestore';

/** Voucher contents are rebuilt at delivery, not frozen weeks before pickup is assigned. */
export async function currentReservationEmail(reservationId: string, type: VentaEmailJobType, queuedTo: unknown, issueAtMs: number, queuedVersion?: string | null, jobId?: string, preview = false): Promise<{
  suppressed: boolean;
  version?: Timestamp;
  recipientChanged?: boolean;
  subject?: string;
  replyTo?: string;
  html?: string;
  text?: string;
  attachments?: Array<{ filename: string; content: Buffer }>;
  moneyDetails?: ReservationMoneyDetails | null;
  voucherDecision?: ReturnType<typeof decideVoucherDelivery>;
}> {
  const voucher = type === 'cliente_voucher_48hs' || type === 'cliente_confirmacion';
  if (voucher && !reservationId) throw new Error('El recordatorio requiere una reserva para adjuntar su voucher');
  if (!adminDb || !reservationId) throw new Error('No se puede preparar el correo sin consultar la reserva.');
  const snap = await adminDb.collection('reservas').doc(reservationId).get();
  if (!snap.exists) return { suppressed: true };
  const r = snap.data()!;
  const activeId = snap.get(emailDeliveryPathForJobType(type))?.jobId;
  if (jobId && activeId && activeId !== jobId) return { suppressed: true };
  const cancelled = r.status === 'cancelled' || r.cancelledByOperator === true;
  if (cancelled !== (type === 'cliente_cancelacion')) return { suppressed: true };
  if (!type.startsWith('cliente_')) return { suppressed: false };
  const customerEmail = String(r.customerEmail ?? '').trim();
  if (r.whatsappOnly || !customerEmail || customerEmail.toLowerCase() !== String(queuedTo ?? '').trim().toLowerCase() ||
      (r.statusLinkVersion ?? null) !== (queuedVersion ?? null)) {
    return { suppressed: true, recipientChanged: true };
  }
  if (type === 'cliente_cancelacion') {
    const message = {
      brand: SITE_NAME, title: 'Reserva cancelada',
      details: [`Reserva: ${r.reservationCode || reservationId}`, `Excursión: ${r.packageTitle || r.experienceTitle || SITE_NAME}`,
        `Fecha: ${voucherData(r).date}`, 'La reserva fue cancelada. El voucher de esta salida ya no es válido.'],
      support: { email: RESERVATIONS_EMAIL, whatsapp: CONTACT_INFO.whatsapp },
    };
    return { suppressed: false, version: snap.updateTime, subject: `Reserva cancelada · ${r.reservationCode || SITE_NAME}`,
      html: reservationMessageHtml(message), text: reservationMessageText(message) };
  }
  const op = r.operations;
  let voucherDecision: ReturnType<typeof decideVoucherDelivery> | undefined;
  if (voucher) {
    voucherDecision = decideVoucherDelivery({
      reservationStatus: reservationServiceExecuted({ status: r.status, createdByAdmin: r.createdByAdmin, serviceExecutedAt: r.serviceExecutedAt,
        operations: op, statusHistory: r.statusHistory }) ? 'completed' : r.status === 'completed' ? 'reserved' : r.status,
      date: r.date,
      departureTime: op?.pickupTime || r.pickupPointTime || r.serviceStartTime || r.departureTime,
      timeZone: r.timeZone ?? r.timezone,
    });
    if (voucherDecision.action === 'cancel' || voucherDecision.action === 'defer' && !preview) return { suppressed: false, voucherDecision };
  }
  const code = String(r.reservationCode ?? '');
  const display = voucherData(r);
  const [payments, legacyBaseUnitAmount] = await Promise.all([reservationPaymentsAt(snap), legacyBaseUnitAmountAt(snap)]);
  const finance = computeVentaFinance(r as Parameters<typeof computeVentaFinance>[0], payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
  const status = reservationBusinessStatus({ status: r.status, complimentary: r.complimentary }, finance);
  if (voucher && status !== 'completed') return { suppressed: true };
  const lookupUrl = preview ? 'https://preview.invalid/' : reservationStatusUrl(reservationId, customerEmail, r.statusLinkVersion, issueAtMs);
  const paid = Math.max(0, finance.totalPaid);
  const amountFormatted = `${(paid / 100).toLocaleString('es-AR', fractionDigitsForCents(paid))} ${String(r.currency ?? '').toUpperCase()}`.trim();
  const moneyDetails = reservationMoneyDetails(reservationBreakdown({ ...r, legacyBaseUnitAmount }, finance));
  const paymentLabel = r.complimentary && finance.billedTotal === 0 ? 'Cortesía' : moneyDetails ? financeStatusLabel(finance) : 'Importe a confirmar';
  if (voucher) {
    const brand = { name: SITE_NAME, email: RESERVATIONS_EMAIL, whatsapp: CONTACT_INFO.whatsapp };
    return {
      suppressed: false, version: snap.updateTime,
      voucherDecision,
      replyTo: RESERVATIONS_EMAIL,
      moneyDetails,
      ...(preview ? voucherReminderContent(r, brand, lookupUrl, paymentLabel, moneyDetails)
        : await buildVoucherReminder(r, brand, lookupUrl, paymentLabel, moneyDetails)),
    };
  }
  const data = {
    customerName: String(r.customerName ?? ''),
    experienceTitle: String(r.packageTitle || r.experienceTitle || 'Excursión'),
    dateFormatted: display.date,
    departureTime: display.departureTime,
    pickupTime: display.pickupTime,
    pickupAddress: display.pickup,
    peopleLabel: Number(r.people) === 1 ? '1 pasajero' : `${r.people} pasajeros`,
    seatsLabel: Array.isArray(r.selectedSeats) ? r.selectedSeats.join(', ') : undefined,
    amountFormatted, paymentLabel, moneyDetails,
    reservationCode: code, lookupUrl, sessionId: reservationId, customerEmail,
    reservationStatus: status,
  };
  return { suppressed: false, version: snap.updateTime, replyTo: RESERVATIONS_EMAIL, subject: `${jobId?.includes('_viaje_') ? 'Nueva fecha de tu reserva' : reservationStatusLabels[status]}: ${data.experienceTitle}`, html: buildClienteCompraConfirmadaHtml(data), text: buildClienteCompraConfirmadaText(data), moneyDetails };
}
