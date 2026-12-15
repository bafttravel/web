import { argentinaDateKey } from '../admin/dates.ts';
import { getCountryDialCode } from '../countries.ts';
import { paymentMethodLabel } from '../operations/labels.ts';
import { reservationCustomerName, voucherData, type VoucherSource } from '../vouchers/model.ts';
import type { ReservationMoneyDetails } from '../sales/reservation-breakdown.ts';

type ReservationContact = {
  customerPhone?: string | null;
  customerCountry?: string | null;
};

export function reservationWhatsAppRecipient({ customerPhone, customerCountry }: ReservationContact): string {
  const phone = customerPhone?.trim() ?? '';
  if (!/^\+?[\d(][\d\s().-]*$/.test(phone)) return '';

  const digits = phone.replace(/\D/g, '');
  const internationalPrefix = phone.startsWith('+') || digits.startsWith('00');
  const number = digits.startsWith('00') && !phone.startsWith('+') ? digits.slice(2) : digits;
  const country = getCountryDialCode(customerCountry);
  const argentineNumber = number.startsWith('54') && (internationalPrefix ||
    country === '+54' || (!customerCountry?.trim() && number.length >= 12));

  if (internationalPrefix && !argentineNumber) {
    if (number.startsWith('1') && number.length !== 11) return '';
    return /^[1-9]\d{7,14}$/.test(number) ? number : '';
  }
  // A nationality alone is not enough to infer an international phone number.
  if (!argentineNumber && customerCountry?.trim() && country !== '+54') return '';

  const national = (argentineNumber ? number.slice(2) : number).replace(/^0/, '');
  const mobile = /^9\d{10}$/.test(national) ? national.slice(1) : national;
  const withoutLocalMobilePrefix = mobile.length === 12
    ? mobile.replace(/^(11|[23]\d{2,3})15(?=\d+$)/, '$1')
    : mobile;
  return /^(?:11|[23]\d)\d{8}$/.test(withoutLocalMobilePrefix) ? `549${withoutLocalMobilePrefix}` : '';
}

export function reservationWhatsAppUrl(
  reservation: VoucherSource & ReservationContact,
  paymentMethods: readonly string[] = [],
  moneyDetails?: ReservationMoneyDetails | null,
  now = new Date(),
) {
  const details = voucherData(reservation);
  const hasPeople = details.people !== 'Sin informar';
  const customer = reservationCustomerName(details);
  const greeting = details.customer === 'Sin informar' ? '¡Hola!' : `¡Hola, ${customer}${hasPeople ? ` x ${details.people}` : ''}!`;
  const methods = [...new Set(paymentMethods.map(paymentMethodLabel))];
  const tomorrow = new Date(`${argentinaDateKey(now)}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const forTomorrow = typeof reservation.date === 'string' && reservation.date.trim() === tomorrow.toISOString().slice(0, 10);
  const hasCode = details.code !== 'Sin código';
  const paymentRows = moneyDetails?.rows ?? [];
  const paymentStatus = paymentRows.find((row) => row.emphasis === 'paymentState')?.value
    ?? paymentRows.find((row) => row.emphasis === 'due' || row.emphasis === 'credit')?.label
    ?? paymentRows.find((row) => row.label === 'Pago en proceso')?.label
    ?? 'A confirmar';
  const message = [
    greeting,
    `Te confirmamos tu excursión${forTomorrow ? ' para mañana' : ''}: ${details.service}.`,
    '',
    `Fecha: ${details.date}`,
    `Horario de encuentro: ${details.pickupTime || 'A confirmar'}`,
    `Punto de encuentro: ${details.pickup}`,
    ...(hasPeople ? [`Pasajeros: ${details.people}`] : []),
    ...(methods.length ? [`Medio de pago: ${methods.join(', ')}`] : []),
    ...(hasCode ? [`Código de reserva: ${details.code}`] : []),
    '',
    `Estado del pago: ${paymentStatus}`,
    '',
    'Seguinos en nuestras redes sociales: @baftravel',
    '',
    'Si tenés alguna consulta o querés sumar otra excursión a tu viaje, respondé este mensaje. Con gusto te ayudamos a elegir.',
    '',
    '¡Nos vemos pronto!',
    'BAFT STAFF',
  ].join('\n');
  return `https://wa.me/${reservationWhatsAppRecipient(reservation)}?text=${encodeURIComponent(message)}`;
}
