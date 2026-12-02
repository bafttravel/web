import { voucherData, type VoucherSource } from '../vouchers/model.ts';

export function reservationWhatsAppUrl(reservation: VoucherSource & {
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
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
