import { reservationMessageHtml, reservationMessageText, reservationSummary, type ReservationMessage } from './reservation-message.ts';
import { reservationMoneyTextLines, type ReservationMoneyDetails } from '../sales/reservation-breakdown.ts';

type ReminderData = {
  customerName: string; experienceTitle: string; dateFormatted: string;
  departureTime?: string; pickupTime?: string; pickupHotel?: string; pickupAddress?: string;
  people?: string; seatsLabel?: string; extras?: string[];
  reservationCode?: string; lookupUrl?: string; paymentLabel?: string;
  moneyDetails?: ReservationMoneyDetails | null;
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
      ...(data.extras?.length && (!data.moneyDetails || data.moneyDetails.incomplete)
        ? ['', 'Adicionales incluidos:', ...data.extras.map((extra) => `- ${extra}`)] : []),
      ...(data.moneyDetails ? ['', 'Detalle del importe:', ...reservationMoneyTextLines(data.moneyDetails)] : []),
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
