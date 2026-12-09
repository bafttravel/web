import { voucherData, type VoucherSource } from './model.ts';
import { buildReservationVoucher } from './server.ts';
import { buildVoucherEmail } from '../emails/voucher-reminder.ts';

/** Generate at send time. If PDF generation fails, reject the whole delivery instead
 * of sending a reminder claiming an attachment that does not exist. */
export async function buildVoucherReminder(source: VoucherSource, brand: { name: string; email: string; whatsapp: string }, lookupUrl?: string, paymentLabel?: string) {
  const data = voucherData(source);
  const reminder = {
    customerName: data.customer, experienceTitle: data.service, dateFormatted: data.date,
    departureTime: data.departureTime, pickupTime: data.pickupTime, pickupAddress: data.pickup,
    people: data.people === 'Sin informar' ? undefined : data.people,
    seatsLabel: data.seats.join(', '), extras: data.extras,
    reservationCode: data.code === 'Sin código' ? undefined : data.code, lookupUrl, paymentLabel,
  };
  const pdf = await buildReservationVoucher(source);
  return {
    ...buildVoucherEmail(reminder, brand),
    attachments: [{ filename: pdf.filename, content: Buffer.from(pdf.bytes) }],
  };
}
