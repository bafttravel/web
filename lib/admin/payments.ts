import type { LedgerEntry } from '../operations/types';
import type { BusinessReservation } from '../operations/calculations';
import { fractionDigitsForCents } from '../utils/currency.ts';
export { matchesDepartureRange } from './dates.ts';

export const paymentSections = [
  { id: 'proveedores', tabLabel: 'Proveedores', label: 'Pagos a proveedores', description: 'En azul, la ganancia bruta de BAFT. En rojo, el saldo pendiente con el proveedor.', kind: 'provider_payment' },
  { id: 'cuentas-hoteles', tabLabel: 'Hoteles', label: 'Cuentas de hoteles', description: 'Consultá y liquidá los saldos pendientes con cada hotel.', kind: null },
  { id: 'liquidaciones', tabLabel: 'Liquidaciones', label: 'Liquidaciones BAFT', description: 'En Proveedores, el rojo indica cuánto falta pagar y el azul, la ganancia de BAFT antes de las comisiones del hotel y del vendedor.', kind: null },
] as const;

export type PaymentView = typeof paymentSections[number]['id'];
export const legacyHotelPaymentFilters = { hoteles: 'payable', 'cobros-hoteles': 'receivable', balance: 'pending' } as const;
type LegacyHotelPaymentView = keyof typeof legacyHotelPaymentFilters;
export type PaymentReportView = PaymentView | LegacyHotelPaymentView;
export type PaymentEntryKind = Extract<LedgerEntry['kind'], 'hotel_payment' | 'hotel_receipt' | 'provider_payment' | 'vendor_payment' | 'offset' | 'reversal'>;
export type HotelReceiptStatus = 'receivable' | 'settled' | 'not_collected' | 'review';

export const paymentEntryLabels: Record<PaymentEntryKind, string> = {
  hotel_payment: 'Pago a hotel',
  hotel_receipt: 'Pago de hotel a BAFT',
  provider_payment: 'Pago a proveedor',
  vendor_payment: 'Pago a vendedor',
  offset: 'Compensación con hotel',
  reversal: 'Anulación de movimiento',
};

export function paymentMoneyFormatter(currency: string, displayCode = false) {
  const options = { style: 'currency', currency, currencyDisplay: displayCode ? 'code' : 'symbol' } as const;
  const whole = new Intl.NumberFormat('es-AR', { ...options, ...fractionDigitsForCents(0) });
  const fractional = new Intl.NumberFormat('es-AR', { ...options, ...fractionDigitsForCents(1) });
  return (amount: number) => (amount % 100 === 0 ? whole : fractional).format(amount / 100);
}

export function paymentReservationLabel(reservation: { reservationCode?: string; customerName?: string; packageTitle?: string; experienceTitle?: string }) {
  return `${reservation.reservationCode || 'Sin código'} — ${reservation.customerName ?? ''} — ${reservation.packageTitle ?? reservation.experienceTitle ?? ''}`;
}

export function paymentExtraNames(reservation: BusinessReservation, extras = 0) {
  const names = (reservation.selectedExtras ?? []).map(extra =>
    (typeof extra.label === 'string' && extra.label.trim().replace(/\s+/g, ' ')) || 'Adicional sin nombre');
  if (!names.length && (extras > 0 || (reservation.extrasTotalAmount ??
    reservation.amountTotal - (reservation.baseSubtotalAmount ?? reservation.amountTotal)) > 0)) {
    names.push('Adicional sin nombre');
  }
  return [...new Set(names)];
}

export function paymentReservationInfo(reservation: BusinessReservation, extras = 0) {
  return {
    extraNames: paymentExtraNames(reservation, extras),
    people: reservation.people,
    pax: [
      reservation.customerName?.trim() ?? '',
      ...(reservation.passengerDetails ?? []).map(({ firstName, lastName }) => [firstName, lastName].filter(Boolean).join(' ').trim()),
    ].filter(Boolean),
    channel: reservation.operations?.channel ?? 'other',
  };
}

export type PaymentReservationInfo = ReturnType<typeof paymentReservationInfo> & { created?: number };

export function parsePaymentView(value: unknown): PaymentView {
  if (isLegacyHotelPaymentView(value)) return 'cuentas-hoteles';
  return paymentSections.some((section) => section.id === value) ? value as PaymentView : 'proveedores';
}

export function isLegacyHotelPaymentView(value: unknown): value is LegacyHotelPaymentView {
  return typeof value === 'string' && Object.hasOwn(legacyHotelPaymentFilters, value);
}

export function paymentKindForView(view: PaymentReportView): 'provider_payment' | 'hotel_payment' | 'hotel_receipt' | null {
  if (view === 'hoteles') return 'hotel_payment';
  if (view === 'cobros-hoteles') return 'hotel_receipt';
  return paymentSections.find((section) => section.id === view)?.kind ?? null;
}

export function paymentPartyKind(view: PaymentReportView): 'hotel' | 'provider' {
  return view === 'proveedores' ? 'provider' : 'hotel';
}

export function paymentLimit(kind: PaymentEntryKind, obligation: { payable: number; receivable: number }): number {
  return kind === 'hotel_receipt' ? obligation.receivable : kind === 'offset' ? Math.min(obligation.payable, obligation.receivable) : obligation.payable;
}

export function hotelReceiptStatus(finance: { hotelReceiptReview: boolean; hotelReceivable: number; collectedByHotel: number }): HotelReceiptStatus {
  if (finance.hotelReceiptReview) return 'review';
  if (finance.hotelReceivable > 0) return 'receivable';
  return finance.collectedByHotel > 0 ? 'settled' : 'not_collected';
}

export function hotelReceiptExplanation(status: HotelReceiptStatus): string {
  return {
    receivable: 'Efectivo pendiente de entrega.',
    settled: 'El hotel no tiene saldo pendiente de entrega por esta reserva.',
    not_collected: 'Sin efectivo recibido en el hotel.',
    review: 'Faltan datos para calcular el saldo.',
  }[status];
}

export function paymentObligationVisible(view: PaymentReportView, state: string, obligation: { payable: number; receivable: number; provisional: boolean; receiptStatus?: HotelReceiptStatus }): boolean {
  if (state === 'all') return true;
  if (view === 'cobros-hoteles') {
    if (state === 'review') return obligation.receiptStatus === 'review';
    if (state === 'not_collected') return obligation.receiptStatus === 'not_collected';
    if (state === 'settled') return obligation.receiptStatus === 'settled';
    return obligation.receivable > 0 && obligation.receiptStatus !== 'review';
  }
  const pending = view === 'liquidaciones' ? obligation.payable + obligation.receivable : obligation.payable;
  return state === 'pending' ? pending > 0 || obligation.provisional : pending === 0 && !obligation.provisional;
}
