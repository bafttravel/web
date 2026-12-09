import { getCountryDialCode } from '../countries.ts';
import { paymentMethodLabel } from '../operations/labels.ts';
import { reservationCustomerName, voucherData, type VoucherSource } from '../vouchers/model.ts';
import { reservationMoneyTextLines, type ReservationMoneyDetails } from '../sales/reservation-breakdown.ts';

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
  siteOrigin: string,
  paymentMethods: readonly string[] = [],
  statusLink?: string | null,
  moneyDetails?: ReservationMoneyDetails | null,
) {
  const details = voucherData(reservation);
  const hasPeople = details.people !== 'Sin informar';
  const customer = reservationCustomerName(details);
  const greeting = details.customer === 'Sin informar' ? '¡Hola!' : `¡Hola, ${customer}${hasPeople ? ` x ${details.people}` : ''}!`;
  const methods = [...new Set(paymentMethods.map(paymentMethodLabel))];
  const lookup = new URL(statusLink || '/consultar-reserva', siteOrigin);
  const hasCode = details.code !== 'Sin código';
  if (!statusLink && hasCode) lookup.searchParams.set('code', details.code);
  const message = [
    greeting,
    '',
    `Gracias por elegirnos para disfrutar de *${details.service}*. Acá tenés los datos de tu salida:`,
    '',
    `*Fecha:* ${details.date}`,
    ...(details.departureTime ? [`*Horario de salida:* ${details.departureTime}`] : []),
    `*Horario de encuentro:* ${details.pickupTime || 'A confirmar'}`,
    `*Punto de encuentro:* ${details.pickup}`,
    ...(hasPeople ? [`*Pasajeros:* ${details.people}`] : []),
    ...(methods.length ? [`*Medio de pago:* ${methods.join(', ')}`] : []),
    ...(details.seats.length ? [`*Butacas:* ${details.seats.join(', ')}`] : []),
    ...(hasCode ? [`*Código de reserva:* ${details.code}`] : []),
    ...(details.extras.length && (!moneyDetails || moneyDetails.incomplete)
      ? ['', '*Adicionales incluidos:*', ...details.extras.map((extra) => `- ${extra}`)] : []),
    ...(moneyDetails ? ['', '*Detalle del importe:*', ...reservationMoneyTextLines(moneyDetails)] : []),
    '',
    `Podés consultar tu reserva en este enlace: ${lookup}`,
    '',
    'Seguinos en nuestras redes sociales: *@baftravel*',
    '',
    'Si tenés alguna consulta o querés sumar otra excursión a tu viaje, respondé este mensaje. Con gusto te ayudamos a elegir.',
    '',
    '¡Nos vemos pronto!',
    '*Equipo BAFT*',
  ].join('\n');
  return `https://wa.me/${reservationWhatsAppRecipient(reservation)}?text=${encodeURIComponent(message)}`;
}
