import { reservationMessageHtml, reservationMessageText, type ReservationMessage } from './reservation-message.ts';

type ReminderData = {
  customerName: string; experienceTitle: string; dateFormatted: string;
  pickupTime?: string; pickupHotel?: string; pickupAddress?: string;
  reservationCode?: string; lookupUrl?: string;
};
type Brand = { name: string; email: string; whatsapp: string };
function reminderMessage(data: ReminderData, brand: Brand): ReservationMessage {
  return {
    brand: brand.name,
    title: 'Tu voucher',
    intro: [
      data.customerName ? `Hola, ${data.customerName}.` : 'Hola,',
      'Te adjuntamos el voucher de tu próxima excursión.',
    ],
    details: [
      data.experienceTitle,
      `Salida: ${data.dateFormatted}`,
      `Horario: ${data.pickupTime || 'A confirmar'}`,
      `Retiro: ${[data.pickupHotel, data.pickupAddress].filter(Boolean).join(' — ') || 'A confirmar'}`,
      ...(data.reservationCode ? [`Reserva: ${data.reservationCode}`] : []),
    ],
    action: data.lookupUrl ? { label: 'Ver mi reserva', url: data.lookupUrl } : undefined,
    support: brand,
  };
}

export function reminderText(data: ReminderData, brand: Brand) {
  return reservationMessageText(reminderMessage(data, brand));
}

export function reminderHtml(data: ReminderData, brand: Brand) {
  return reservationMessageHtml(reminderMessage(data, brand));
}
