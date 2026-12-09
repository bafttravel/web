import { adminDb } from '@/lib/firebaseAdmin';
import { buildClienteCompraConfirmadaHtml, buildClienteCompraConfirmadaText } from '@/lib/emails/reserva-confirmada';
import { buildVoucherReminder } from '@/lib/vouchers/delivery';
import { voucherData } from '@/lib/vouchers/model';
import { CONTACT_INFO, RESERVATIONS_EMAIL, SITE_NAME } from '@/lib/constants';
import { decideVoucherDelivery } from '@/lib/vouchers/schedule';
import { reservationStatusUrl } from '@/lib/reservas/status-link';
import { computeVentaFinance, financeStatusLabel } from '@/lib/sales/finance';
import { reservationBreakdown, reservationMoneyDetails, type ReservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { legacyBaseUnitAmountAt, reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { fractionDigitsForCents } from '@/lib/utils/currency';
import { reservationBusinessStatus, reservationServiceExecuted, reservationStatusLabels } from '@/lib/reservas/business-status';

/** Voucher contents are rebuilt at delivery, not frozen weeks before pickup is assigned. */
export async function currentReservationEmail(reservationId: string, type: string, queuedTo: unknown, issueAtMs: number, queuedVersion?: string | null, jobId?: string): Promise<{
  suppressed: boolean;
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
  if (!type.startsWith('cliente_')) return { suppressed: false };
  if (!adminDb || !reservationId) throw new Error('No se puede preparar el correo sin consultar la reserva.');
  const snap = await adminDb.collection('reservas').doc(reservationId).get();
  if (!snap.exists) return { suppressed: true };
  const r = snap.data()!;
  const activeVoucherJobId = r.emailDelivery?.customerVoucher?.jobId;
  if (voucher && jobId && activeVoucherJobId && activeVoucherJobId !== jobId) return { suppressed: true };
  const customerEmail = String(r.customerEmail ?? '').trim();
  if (!customerEmail || customerEmail.toLowerCase() !== String(queuedTo ?? '').trim().toLowerCase() ||
      (r.statusLinkVersion ?? null) !== (queuedVersion ?? null)) {
    return { suppressed: true, recipientChanged: true };
  }
  if (r.status === 'cancelled') return { suppressed: true };
  const op = r.operations;
  let voucherDecision: ReturnType<typeof decideVoucherDelivery> | undefined;
  if (voucher) {
    voucherDecision = decideVoucherDelivery({
      reservationStatus: reservationServiceExecuted({ status: r.status, createdByAdmin: r.createdByAdmin, serviceExecutedAt: r.serviceExecutedAt,
        operations: op, statusHistory: r.statusHistory }) ? 'completed' : r.status === 'completed' ? 'reserved' : r.status,
      date: r.date,
      departureTime: op?.pickupTime || r.departureTime,
      timeZone: r.timeZone ?? r.timezone,
    });
    if (voucherDecision.action !== 'send') return { suppressed: false, voucherDecision };
  }
  const code = String(r.reservationCode ?? '');
  const display = voucherData(r);
  const [payments, legacyBaseUnitAmount] = await Promise.all([reservationPaymentsAt(snap), legacyBaseUnitAmountAt(snap)]);
  const finance = computeVentaFinance(r as Parameters<typeof computeVentaFinance>[0], payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
  const status = reservationBusinessStatus({ status: r.status, complimentary: r.complimentary }, finance);
  if (voucher && status !== 'completed') return { suppressed: true };
  const lookupUrl = reservationStatusUrl(reservationId, customerEmail, r.statusLinkVersion, issueAtMs);
  const paid = Math.max(0, finance.totalPaid);
  const amountFormatted = `${(paid / 100).toLocaleString('es-AR', fractionDigitsForCents(paid))} ${String(r.currency ?? '').toUpperCase()}`.trim();
  const moneyDetails = reservationMoneyDetails(reservationBreakdown({ ...r, legacyBaseUnitAmount }, finance));
  const paymentLabel = r.complimentary && finance.billedTotal === 0 ? 'Cortesía' : moneyDetails ? financeStatusLabel(finance) : 'Importe a confirmar';
  if (voucher) {
    return {
      suppressed: false,
      voucherDecision,
      replyTo: RESERVATIONS_EMAIL,
      moneyDetails,
      ...await buildVoucherReminder(r, { name: SITE_NAME, email: RESERVATIONS_EMAIL, whatsapp: CONTACT_INFO.whatsapp }, lookupUrl, paymentLabel, moneyDetails),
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
  return { suppressed: false, replyTo: RESERVATIONS_EMAIL, subject: `${reservationStatusLabels[status]}: ${data.experienceTitle}`, html: buildClienteCompraConfirmadaHtml(data), text: buildClienteCompraConfirmadaText(data), moneyDetails };
}
