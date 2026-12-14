import {
  commissionPaymentMethod, dateKey, isCashPayment, recordedPaymentCollector, reservationFinancials, signedPayment,
  type BusinessReservation,
} from './calculations.ts';
import { isHotelSettlement } from './commercial-rates.ts';
import { currencyCode } from './currency.ts';
import { effectiveLedger } from './finance.ts';
import type { LedgerEntry, PaymentRecord, ReservationOperations } from './types';
import type { ReservationOperationDraft } from './reservation-provider';

type Collector = NonNullable<PaymentRecord['collectedBy']>;
export type SellerCollectorChoice = { id: string; collector: Collector };
export type SellerCorrectionDraft = Omit<ReservationOperationDraft, 'providerId' | 'providerRate'>;
export type SellerCorrectionRequest = {
  reservationId: string;
  operations: SellerCorrectionDraft;
  providerId?: string;
  providerRate?: ReservationOperationDraft['providerRate'];
};
export type SellerCorrectionConfirmation = { expected: string; collectors: SellerCollectorChoice[] };

export function planSellerCorrection(
  reservation: BusinessReservation, operations: ReservationOperations, payments: PaymentRecord[],
  ledger: LedgerEntry[], choices: SellerCollectorChoice[],
) {
  if (effectiveLedger(ledger).some(isHotelSettlement)) {
    throw new Error('Ya hay un pago, una entrega o una compensación vigente con un hotel. Revisá ese movimiento en Pagos antes de cambiar quién vendió.');
  }
  const previousId = reservation.operations?.sellerHotelId;
  const sellerId = operations.sellerHotelId;
  const selected = new Map(choices.map(({ id, collector }) => [id, collector]));
  const changes: Array<{ id: string; before: Collector; after: Collector }> = [];
  const review = payments.flatMap((payment) => {
    if (payment.correctedBy || !isCashPayment(payment)) return [];
    const before = recordedPaymentCollector(previousId, payment);
    if (commissionPaymentMethod(payment.method) !== 'cash' && before !== 'hotel') return [];
    const choice = selected.get(payment.id);
    if (choice === 'hotel' && !sellerId) throw new Error('Seleccioná un hotel vendedor para atribuirle el cobro.');
    // A recorded BAFT receipt stays with BAFT by default. Money attributed to another hotel requires confirmation.
    const collector = choice ?? (before === 'hotel' && previousId !== sellerId ? null : before);
    selected.delete(payment.id);
    if (collector && (choice || recordedPaymentCollector(sellerId, payment) !== collector || before !== collector ||
      (collector === 'hotel' && before === 'hotel' && previousId !== sellerId))) {
      changes.push({ id: payment.id, before, after: collector });
    }
    return [{
      id: payment.id, date: dateKey(payment.occurredAt ?? payment.createdAt), currency: currencyCode(payment.currency),
      amount: payment.amount, refund: payment.movementType === 'refund', before, collector,
    }];
  });
  if (selected.size) throw new Error('Cambió el historial de cobros. Actualizá la venta y volvé a revisar.');

  const changesById = new Map(changes.map(({ id, after }) => [id, after]));
  const projected = payments.map((payment) => {
    const collectedBy = changesById.get(payment.id);
    return collectedBy ? { ...payment, collectedBy, collectorConfirmed: true } : payment;
  });
  const before = reservationFinancials(reservation, payments, ledger);
  const after = reservationFinancials({ ...reservation, operations }, projected, ledger);
  const balances = (records: PaymentRecord[], hotelId?: string) => {
    const totals = new Map<string, number>();
    for (const payment of records) {
      const currency = currencyCode(payment.currency);
      if (!currency || !isCashPayment(payment)) continue;
      const group = `${currency}:${recordedPaymentCollector(hotelId, payment)}`;
      totals.set(group, (totals.get(group) ?? 0) + signedPayment(payment));
    }
    return totals;
  };
  const previousBalances = balances(payments, previousId);
  const wouldOverrefund = [...balances(projected, sellerId)].some(([group, amount]) => amount < Math.min(0, previousBalances.get(group) ?? 0));
  const issue = review.some((payment) => payment.collector === null) ? 'Confirmá quién recibió o devolvió los importes del hotel anterior.'
    : wouldOverrefund ? 'Revisá a quién corresponde el reintegro: no puede superar lo cobrado por esa parte en la misma moneda.' : null;
  const amounts = (finance: typeof after) => ({
    commission: finance.commissionComplete ? finance.hotelCommission : null,
    payable: finance.hotelPaymentProvisional ? null : finance.hotelPayable,
    receivable: finance.hotelReceiptReview ? null : finance.hotelReceivable,
  });
  return { changes, preview: {
    from: reservation.operations?.sellerHotelName || 'BAFT', to: operations.sellerHotelName || 'BAFT', hasHotel: !!sellerId,
    currency: currencyCode(reservation.currency), payments: review, issue, before: amounts(before), after: issue ? null : amounts(after),
  } };
}

export type SellerCorrectionPreview = ReturnType<typeof planSellerCorrection>['preview'] & { expected: string };
