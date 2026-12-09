import { reservationMessageHtml, reservationMessageText, reservationSummary, type ReservationMessage } from './reservation-message.ts';

type ReminderData = {
  customerName: string; experienceTitle: string; dateFormatted: string;
  departureTime?: string; pickupTime?: string; pickupHotel?: string; pickupAddress?: string;
  people?: string; seatsLabel?: string; extras?: string[];
  reservationCode?: string; lookupUrl?: string; paymentLabel?: string;
};
type Brand = { name: string; email: string; whatsapp: string };
export function buildVoucherEmail(data: ReminderData, brand: Brand) {
  const message: ReservationMessage = {
    brand: brand.name,
    title: 'Voucher de tu excursión',
    intro: [
      '¡Hola! 😊',
      'Te confirmamos que tu reserva está OK ✅',
      'Adjuntamos el voucher de tu excursión con los datos de la reserva.',
    ],
    details: [
      ...reservationSummary({ ...data, paymentLabel: data.paymentLabel || 'Confirmado' }),
      ...(data.people ? [`Pasajeros: ${data.people}`] : []),
      ...(data.seatsLabel ? [`Butacas: ${data.seatsLabel}`] : []),
      ...(data.reservationCode ? [`Reserva: ${data.reservationCode}`] : []),
      ...(data.extras?.length ? ['', 'Adicionales incluidos:', ...data.extras.map((extra) => `- ${extra}`)] : []),
    ],
    outro: ['¡Ya está todo listo! 🙌', '¡Te esperamos para disfrutar de la Patagonia! 🏔️✨'],
    action: data.lookupUrl ? { label: 'Ver mi reserva', url: data.lookupUrl } : undefined,
    support: brand,
  };
  return {
    subject: `${message.title}: ${data.experienceTitle}`,
    html: reservationMessageHtml(message),
    text: reservationMessageText(message),
  };
}
