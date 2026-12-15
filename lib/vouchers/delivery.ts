import { voucherData, type VoucherSource } from './model.ts';
import { buildReservationVoucher } from './server.ts';
import { buildVoucherEmail } from '../emails/voucher-reminder.ts';
import type { ReservationMoneyDetails } from '../sales/reservation-breakdown.ts';

type Brand = { name: string; email: string; whatsapp: string };

export function voucherReminderContent(source: VoucherSource, brand: Brand, lookupUrl?: string, paymentLabel?: string, moneyDetails?: ReservationMoneyDetails | null) {
  const data = voucherData(source);
  const reminder = {
    customerName: data.customer, experienceTitle: data.service, dateFormatted: data.date,
    departureTime: data.departureTime, pickupTime: data.pickupTime, pickupAddress: data.pickup,
    people: data.people === 'Sin informar' ? undefined : data.people,
    seatsLabel: data.seats.join(', '), extras: data.extras,
    reservationCode: data.code === 'Sin código' ? undefined : data.code, lookupUrl, paymentLabel, moneyDetails,
  };
  return buildVoucherEmail(reminder, brand);
}

/** Generate at send time. If PDF generation fails, reject the whole delivery instead
 * of sending a reminder claiming an attachment that does not exist. */
export async function buildVoucherReminder(source: VoucherSource, brand: Brand, lookupUrl?: string, paymentLabel?: string, moneyDetails?: ReservationMoneyDetails | null) {
  const pdf = await buildReservationVoucher(source, moneyDetails);
  return {
    ...voucherReminderContent(source, brand, lookupUrl, paymentLabel, moneyDetails),
    attachments: [{ filename: pdf.filename, content: Buffer.from(pdf.bytes) }],
  };
}
