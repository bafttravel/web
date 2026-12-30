import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import { reservationBusinessStatus, reservationStatusLabels } from '../reservas/business-status.ts';
import { financeStatusLabel, type VentaFinance } from '../sales/finance.ts';
import { paymentMethodLabel } from '../operations/labels.ts';
import { adminDateLabel, adminDateTimeLabel } from './dates.ts';
import { reservationOperationLabels } from './reservation-operation-labels.ts';
import { salesChannelLabel } from './sales-channels.ts';
import { isRealizedSale, orderStatusLabel, reservationSalesChannel } from './sales-page.ts';
import { normalizeSalesReservationCode } from './sales-search.ts';

type Field = string | number | null | undefined;
type SearchReservation = Reservation & { wetravelBookingId?: string; wetravelPaymentId?: string };

// Compare each word against individual fields. Ignore accents and formatting in
// phone numbers, document numbers, emails, codes, dates and currency amounts.
function compact(value: Field) {
  return String(value ?? '').normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function passengerFields(passengers: Reservation['passengerDetails']) {
  return (passengers ?? []).flatMap(p => p ? [
    p.firstName, p.lastName, p.phone, p.document, p.nationality, p.birthDate,
    p.birthDate && adminDateLabel(p.birthDate),
  ] : []);
}

function dateFields(date: string | undefined) {
  return [date, date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(date)];
}

function purchaseFields(createdAt: unknown) {
  const [day, time] = adminDateTimeLabel(createdAt).split(' ');
  return [day, day.split('/').reverse().join('-'), time];
}

function amountFields(cents: number | null) {
  if (cents === null || !Number.isSafeInteger(cents)) return ['Importe a confirmar'];
  return [Math.trunc(cents / 100), cents / 100];
}

function missing(terms: string[], fields: Field[]) {
  const values = fields.map(compact).filter(Boolean);
  return terms.filter(term => !values.some(value => value.includes(term)));
}

const financialWords = [
  ...Object.values(reservationStatusLabels), 'Importe a confirmar', 'Pago parcial', 'Saldo a favor', 'Saldo pendiente', 'Pagada',
  ...['cash', 'transfer', 'card', 'mercadopago', 'wetravel', 'credit_balance', 'admin', 'other']
    .flatMap(method => [method, paymentMethodLabel(method)]),
].map(compact);

export function salesSearchTerms(query: string) {
  return query.split(/\s+/).map(term => compact(term.replace(/(\d),00$/, '$1'))).filter(Boolean);
}

function orderFields(id: string, order: Order, extras: string[]) {
  const customer = order.customer;
  return [
    id, order.cartId, order.checkoutIntentId, order.payment?.paymentId, order.payment?.externalReference,
    order.referral?.code, customer?.name, customer?.email, customer?.phone, customer?.document,
    customer?.birthDate, customer?.birthDate && adminDateLabel(customer.birthDate),
    ...passengerFields(order.passengerDetails), ...extras, 'Orden', 'Mercado Pago', orderStatusLabel(order),
    ...purchaseFields(order.createdAt), order.currency, ...amountFields(order.amountTotal),
    ...(order.items ?? []).flatMap(item => [item.packageTitle, item.packageId, item.holdId, item.referralCode,
      item.people, ...dateFields(item.date)]),
  ];
}

function reservationFields(id: string, row: SearchReservation, extras: string[]) {
  const operation = reservationOperationLabels(row);
  const channel: string = reservationSalesChannel(row);
  return [
    id, row.reservationCode, normalizeSalesReservationCode(String(row.reservationCode ?? '')),
    row.orderId, row.cartId, row.checkoutIntentId, row.mercadoPagoPaymentId, row.externalReference,
    row.wetravelBookingId, row.wetravelPaymentId, row.customerName, row.customerEmail, row.customerPhone,
    row.customerDocument, row.customerCountry, row.customerBirthDate, row.customerBirthDate && adminDateLabel(row.customerBirthDate),
    ...passengerFields(row.passengerDetails), row.people, row.packageId, row.experienceId, row.packageTitle,
    row.experienceTitle, ...extras, operation.sellerHotel, operation.pickup, operation.pickupTime, operation.providers,
    ...(row.operations?.addonProviders ?? []).map(provider => provider.name),
    row.referredBy?.vendorName, row.referredBy?.code, ...dateFields(row.date), row.departureTime,
    ...purchaseFields(row.createdAt), row.currency, isRealizedSale(row) ? 'Realizada' : null,
    row.operations?.channel, row.operations?.channel && salesChannelLabel(row.operations.channel),
    channel, channel === 'admin' ? 'Manual' : channel === 'wetravel' ? 'WeeTravel' : paymentMethodLabel(channel),
  ];
}

function financeFields(row: Reservation, finance: VentaFinance, total: number | null) {
  return [
    ...amountFields(total), reservationStatusLabels[reservationBusinessStatus(row, finance)], financeStatusLabel(finance),
    ...finance.accreditedPaymentMethods.flatMap(method => [method, paymentMethodLabel(method)]),
  ];
}

// The continuous list can match each keystroke without rereading payments.
export function salesSearchIndex(row: Reservation | Order, extras: string[], finance?: VentaFinance, total?: number | null) {
  const fields = 'items' in row ? orderFields(row.id, row, extras) : [
    ...reservationFields(row.id, row, extras), ...(finance ? financeFields(row, finance, total ?? null) : []),
    row.operations?.notes, row.operations?.diet, row.customerComments,
  ];
  return [...new Set(fields.map(compact).filter(Boolean))].join(' ');
}

export function createSalesSearch(query: string) {
  const terms = salesSearchTerms(query);
  if (!terms.length) return null;
  return {
    order(id: string, order: Order, extras: string[]) {
      return !missing(terms, orderFields(id, order, extras)).length;
    },
    reservation(id: string, row: SearchReservation, extras: string[]) {
      const remaining = missing(terms, reservationFields(id, row, extras));
      if (!remaining.length) return true;
      // Don't read every payment subcollection on each keystroke of a name.
      if (remaining.some(term => !/^\d+$/.test(term) && !financialWords.some(word => word.includes(term)))) return false;
      return (finance: VentaFinance, total: number | null) => !missing(remaining, financeFields(row, finance, total)).length;
    },
  };
}
