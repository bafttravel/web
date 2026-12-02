import { getCountryDialCode } from '../countries.ts';
import { voucherData, type VoucherSource } from '../vouchers/model.ts';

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

export function reservationWhatsAppUrl(reservation: VoucherSource & ReservationContact & {
  customerHotel?: string;
  pickupPoint?: string;
  pickupPointTime?: string;
}, siteOrigin: string) {
  const details = voucherData({
    ...reservation,
    operations: {
      pickupHotelName: reservation.operations?.pickupHotelName || reservation.customerHotel,
      pickupAddress: reservation.operations?.pickupAddress || reservation.pickupPoint,
      pickupTime: reservation.operations?.pickupTime || reservation.pickupPointTime,
    },
  });
  const lookup = new URL('/consultar-reserva', siteOrigin);
  const hasCode = details.code !== 'Sin código';
  if (hasCode) lookup.searchParams.set('code', details.code);
  const message = [
    details.customer === 'Sin informar' ? '¡Hola! 👋' : `¡Hola, ${details.customer}! 👋`,
    '',
    `Gracias por elegirnos para disfrutar de *${details.service}*. Acá tenés los datos de tu salida:`,
    '',
    `📅 *Fecha:* ${details.date}`,
    `🕒 *Horario de encuentro:* ${details.time}`,
    `📍 *Punto de encuentro:* ${details.pickup}`,
    ...(hasCode ? [`🎟️ *Código de reserva:* ${details.code}`] : []),
    '',
    `Podés consultar tu reserva en este enlace: ${lookup}`,
    '',
    'Si tenés alguna consulta o querés sumar otra excursión a tu viaje, respondé este mensaje. Con gusto te ayudamos a elegir.',
    '',
    '¡Nos vemos pronto!',
    '*Equipo BAFT*',
  ].join('\n');
  return `https://wa.me/${reservationWhatsAppRecipient(reservation)}?text=${encodeURIComponent(message)}`;
}
