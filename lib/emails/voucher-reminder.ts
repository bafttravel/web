import { reservationMessageHtml, reservationMessageText, type ReservationMessage } from './reservation-message.ts';

type ReminderData = {
  customerName: string; experienceTitle: string; dateFormatted: string;
  pickupTime?: string; pickupHotel?: string; pickupAddress?: string;
  reservationCode?: string; lookupUrl?: string;
};
type Brand = { name: string; email: string; whatsapp: string };
export function buildVoucherEmail(data: ReminderData, brand: Brand) {
  const message: ReservationMessage = {
    brand: brand.name,
    title: 'Voucher de tu excursión',
    intro: [
      data.customerName ? `Hola, ${data.customerName}.` : 'Hola,',
      'Adjuntamos el voucher de tu excursión con los datos de la reserva.',
    ],
    details: [
      data.experienceTitle,
      `Salida: ${data.dateFormatted}`,
      `Horario: ${data.pickupTime || 'A confirmar'}`,
      `Punto de encuentro: ${[data.pickupHotel, data.pickupAddress].filter(Boolean).join(' — ') || 'A confirmar'}`,
      ...(data.reservationCode ? [`Reserva: ${data.reservationCode}`] : []),
    ],
    action: data.lookupUrl ? { label: 'Ver mi reserva', url: data.lookupUrl } : undefined,
    support: brand,
  };
  return {
    subject: `${message.title}: ${data.experienceTitle}`,
    html: reservationMessageHtml(message),
    text: reservationMessageText(message),
  };
}
