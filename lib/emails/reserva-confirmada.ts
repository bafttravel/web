import { CONTACT_INFO, RESERVATIONS_EMAIL, SITE_NAME } from '@/lib/constants';
import { reservationMessageHtml, reservationMessageText, type ReservationMessage } from './reservation-message.ts';
import { reminderHtml, reminderText } from './voucher-reminder.ts';

type ReservaEmailData = {
  pickupAddress?: string;
  pickupTime?: string;
  pickupHotel?: string;
  departureTime?: string;
  customerName: string;
  experienceTitle: string;
  dateFormatted: string;
  peopleLabel: string;
  seatsLabel?: string;
  amountFormatted: string;
  baseSubtotalLabel?: string;
  extrasItems?: Array<{ label: string; amountFormatted: string }>;
  reservationCode?: string;
  lookupUrl?: string;
  reservationStatusLabel?: string;
  sessionId: string;
  customerEmail: string;
  customerPhone?: string;
  customerCountry?: string;
  customerComments?: string;
};

function customerMessage(data: ReservaEmailData): ReservationMessage {
  const code = data.reservationCode || data.sessionId;
  const status = data.reservationStatusLabel ?? 'Confirmada';
  const departure = [data.dateFormatted, data.departureTime].filter(Boolean).join(' · ');
  return {
    brand: SITE_NAME,
    title: 'Tu reserva',
    intro: [data.customerName ? `Hola, ${data.customerName}.` : 'Hola,'],
    status,
    details: [
      [data.experienceTitle, data.peopleLabel].filter(Boolean).join(' · '),
      `Salida: ${departure || 'A coordinar'}`,
      ...(code ? [`Reserva: ${code}`] : []),
      ...(data.seatsLabel ? [`Butacas: ${data.seatsLabel}`] : []),
      ...priceBreakdown(data),
      ...(data.amountFormatted ? [`Abonado: ${data.amountFormatted}`] : []),
    ],
    action: data.lookupUrl ? { label: 'Ver mi reserva', url: data.lookupUrl } : undefined,
    support: { email: RESERVATIONS_EMAIL, whatsapp: CONTACT_INFO.whatsapp },
  };
}

function priceBreakdown(data: ReservaEmailData) {
  return [
    ...(data.baseSubtotalLabel ? [`Subtotal: ${data.baseSubtotalLabel}`] : []),
    ...(data.extrasItems ?? []).filter((extra) => extra.label).map((extra) => `${extra.label}: ${extra.amountFormatted}`),
  ];
}

function adminMessage(data: ReservaEmailData): ReservationMessage {
  const code = data.reservationCode || data.sessionId;
  return {
    brand: SITE_NAME,
    title: 'Nueva reserva',
    details: [
      [data.experienceTitle, data.peopleLabel].filter(Boolean).join(' · '),
      `Salida: ${data.dateFormatted}`,
      ...(code ? [`Reserva: ${code}`] : []),
      ...(data.seatsLabel ? [`Butacas: ${data.seatsLabel}`] : []),
      ...priceBreakdown(data),
      `Monto total: ${data.amountFormatted}`,
      `Cliente: ${data.customerName || 'Sin informar'}`,
      ...(data.customerEmail ? [`Email: ${data.customerEmail}`] : []),
      ...(data.customerPhone ? [`Teléfono: ${data.customerPhone}`] : []),
      ...(data.customerCountry ? [`País: ${data.customerCountry}`] : []),
      ...(data.customerComments ? [`Comentarios: ${data.customerComments}`] : []),
    ],
    action: data.lookupUrl ? { label: 'Consultar reserva', url: data.lookupUrl } : undefined,
  };
}

export function buildClienteCompraConfirmadaHtml(data: ReservaEmailData) {
  return reservationMessageHtml(customerMessage(data));
}

export function buildClienteCompraConfirmadaText(data: ReservaEmailData) {
  return reservationMessageText(customerMessage(data));
}

export function buildAdminNuevaReservaHtml(data: ReservaEmailData) {
  return reservationMessageHtml(adminMessage(data));
}

export function buildAdminNuevaReservaText(data: ReservaEmailData) {
  return reservationMessageText(adminMessage(data));
}

const reminderBrand = { name: SITE_NAME, email: RESERVATIONS_EMAIL, whatsapp: CONTACT_INFO.whatsapp };

export function buildClienteVoucher48hsHtml(data: ReservaEmailData) {
  return reminderHtml(data, reminderBrand);
}

export function buildClienteVoucher48hsText(data: ReservaEmailData) {
  return reminderText(data, reminderBrand);
}
