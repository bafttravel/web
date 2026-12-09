import { CONTACT_INFO, RESERVATIONS_EMAIL, SITE_NAME } from '@/lib/constants';
import { reservationStatusLabels, type ReservationBusinessStatus } from '../reservas/business-status.ts';
import { reservationMessageHtml, reservationMessageText, reservationSummary, type ReservationMessage } from './reservation-message.ts';
import { buildVoucherEmail } from './voucher-reminder.ts';
import { reservationMoneyTextLines, type ReservationMoneyDetails } from '../sales/reservation-breakdown.ts';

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
  paymentLabel?: string;
  moneyDetails?: ReservationMoneyDetails | null;
  baseSubtotalLabel?: string;
  extrasItems?: Array<{ label: string; amountFormatted: string }>;
  reservationCode?: string;
  lookupUrl?: string;
  reservationStatus?: ReservationBusinessStatus;
  sessionId: string;
  customerEmail: string;
  customerPhone?: string;
  customerCountry?: string;
  customerComments?: string;
};

function customerMessage(data: ReservaEmailData): ReservationMessage {
  const code = data.reservationCode || data.sessionId;
  const status = data.reservationStatus ?? 'completed';
  const awaitingPayment = status === 'pending' || status === 'reserved';
  const paymentLabel = data.paymentLabel || ({
    pending: 'Pendiente',
    reserved: data.amountFormatted ? `Seña abonada: ${data.amountFormatted}` : 'Seña abonada',
    completed: data.amountFormatted || 'Confirmado',
    cancelled: 'Reserva cancelada',
  })[status];
  return {
    brand: SITE_NAME,
    title: 'Tu reserva',
    intro: ['¡Hola! 😊'],
    status: status === 'completed' ? 'Te confirmamos que tu reserva está OK ✅' : reservationStatusLabels[status],
    details: [
      ...reservationSummary({ ...data, paymentLabel }),
      ...(data.peopleLabel ? [`Pasajeros: ${data.peopleLabel}`] : []),
      ...(code ? [`Reserva: ${code}`] : []),
      ...(data.seatsLabel ? [`Butacas: ${data.seatsLabel}`] : []),
      ...(data.moneyDetails ? ['', 'Detalle del importe:', ...reservationMoneyTextLines(data.moneyDetails)] : priceBreakdown(data)),
    ],
    outro: status === 'cancelled' ? undefined : [
      awaitingPayment ? 'Aguardamos comprobante para emitir el voucher' : '¡Ya está todo listo! 🙌',
      '¡Te esperamos para disfrutar de la Patagonia! 🏔️✨',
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

export function buildClienteVoucherEmail(data: ReservaEmailData) {
  return buildVoucherEmail(data, { name: SITE_NAME, email: RESERVATIONS_EMAIL, whatsapp: CONTACT_INFO.whatsapp });
}
