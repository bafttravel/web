import { collectorForPayment, dateKey, providerCostIssueLabels, reservationFinancials, ruleAmount, signedPayment, type BusinessReservation } from './calculations.ts';
import type { ReportData, ReportRow } from './reports';
import type { CommissionRule, LedgerEntry, PaymentRecord } from './types';
import { currencyCode, currencyIssues } from './currency.ts';
import { hotelReceiptStatus, type HotelReceiptStatus } from '../admin/payments.ts';
import { adminCreationTime } from '../admin/dates.ts';
import type { HotelMoneyMovement } from './hotel-accounts';

export function sortFinanceRecordsByCreation<T extends { id: string; createdAt?: unknown }>(records: readonly T[]): T[] {
  return records
    .map((record) => ({ record, time: adminCreationTime(record.createdAt) ?? Number.NEGATIVE_INFINITY }))
    .sort((a, b) => a.time === b.time ? a.record.id.localeCompare(b.record.id) : b.time - a.time)
    .map(({ record }) => record);
}

export function effectiveLedger(ledger: LedgerEntry[]) {
  return ledger.filter((e) => e.kind !== 'reversal' && !ledger.some((x) => x.reversalOf === e.id));
}

export function providerPaymentsTotal(activeLedger: LedgerEntry[], reservationId: string, providerId: string, currency: string) {
  return activeLedger.filter((entry) =>
    entry.kind === 'provider_payment' && entry.reservationId === reservationId &&
    entry.counterpartyId === providerId && currencyCode(entry.currency) === currency,
  ).reduce((total, entry) => total + entry.amount, 0);
}

export function validateReservationProviderRate(
  reservation: BusinessReservation, payments: PaymentRecord[], ledger: LedgerEntry[], providerId: string, rule: CommissionRule,
) {
  const currency = currencyCode(reservation.currency);
  const { base, moneyComplete } = reservationFinancials(reservation, payments, ledger);
  const cost = ruleAmount(rule, base, reservation.people, currency);
  if (cost === null || !Number.isSafeInteger(cost) || cost < 0) throw new Error('La tarifa debe ser válida y coincidir con la moneda de la reserva.');
  if (rule.type === 'percent' && !moneyComplete) throw new Error('Revisá la moneda de los movimientos antes de calcular una tarifa porcentual.');
  const active = effectiveLedger(ledger);
  if (active.some((entry) => entry.kind === 'provider_payment' && entry.reservationId === reservation.id &&
    entry.counterpartyId === providerId && currencyCode(entry.currency) !== currency)) {
    throw new Error('Hay pagos vigentes a este proveedor en otra moneda o sin moneda válida.');
  }
  if (cost < providerPaymentsTotal(active, reservation.id, providerId, currency)) {
    throw new Error('El nuevo costo del proveedor no puede ser menor a lo ya pagado.');
  }
  return { base, cost, currency };
}

export function providerPaymentLimit(
  reservation: BusinessReservation, finance: ReturnType<typeof reservationFinancials>,
  activeLedger: LedgerEntry[], providerId: string, currency: string,
) {
  if (currencyCode(reservation.currency) !== currency) throw new Error('La moneda debe coincidir con la reserva');
  if (!finance.moneyComplete) throw new Error('Revisá la moneda de los cobros y movimientos antes de pagar al proveedor');
  if (!finance.serviceExecuted) throw new Error('El pago al proveedor se habilita cuando el servicio figura como realizado');
  const cost = finance.providers.find((provider) => provider.providerId === providerId)?.amount;
  if (cost == null) throw new Error('Verificá el costo del proveedor');
  return Math.max(0, cost - providerPaymentsTotal(activeLedger, reservation.id, providerId, currency));
}

export function hotelMovementLimit(
  reservation: BusinessReservation, finance: ReturnType<typeof reservationFinancials>,
  kind: HotelMoneyMovement, hotelId: string, currency: string,
) {
  if (currencyCode(reservation.currency) !== currency) throw new Error('La moneda debe coincidir con la reserva');
  if (reservation.operations?.sellerHotelId !== hotelId) throw new Error('El hotel no corresponde a esta reserva');
  if (kind === 'hotel_payment') {
    if (finance.hotelPaymentProvisional) throw new Error('Faltan datos para calcular el pago al hotel');
    return finance.hotelPayable;
  }
  if (finance.hotelReceiptReview) throw new Error('Faltan datos para calcular la entrega del hotel');
  return finance.hotelReceivable;
}

type FinanceObligation = {
  id: string; reservationId: string; reservationCode: string; counterpartyId: string; name: string;
  type: 'hotel' | 'provider'; date: string; excursion: string; customer: string; people: number;
  payable: number; receivable: number; provisional: boolean; receiptStatus?: HotelReceiptStatus;
  providerCost?: number | null; providerPaid?: number; providerServiceExecuted?: boolean; providerMoneyComplete?: boolean;
};

export function buildFinancialDashboard(data: ReportData, currency: string) {
  const reservations = sortFinanceRecordsByCreation(data.reservations.filter((r) => {
    const code = currencyCode(r.currency);
    return code && code === currency;
  }));
  const activeLedger = effectiveLedger(data.ledger);
  const obligations = reservations.flatMap((r) => {
    const f = reservationFinancials(r, data.payments, data.ledger);
    const rows: FinanceObligation[] = [];
    if (r.operations?.sellerHotelId) rows.push({ id: `${r.id}:hotel`, reservationId: r.id, reservationCode: r.reservationCode || 'Sin código', counterpartyId: r.operations.sellerHotelId, name: r.operations.sellerHotelName, type: 'hotel', date: r.date, excursion: r.packageTitle ?? r.experienceTitle ?? '', customer: r.customerName ?? '', people: r.people, payable: f.hotelPayable, receivable: f.hotelReceivable, provisional: f.hotelPaymentProvisional, receiptStatus: hotelReceiptStatus(f) });
    if (r.status !== 'cancelled' || f.serviceExecuted) f.providers.forEach((p) => {
      const paid = providerPaymentsTotal(activeLedger, r.id, p.providerId, currency);
      rows.push({ id: `${r.id}:${p.providerId}`, reservationId: r.id, reservationCode: r.reservationCode || 'Sin código', counterpartyId: p.providerId, name: p.name, type: 'provider', date: r.date, excursion: r.packageTitle ?? r.experienceTitle ?? '', customer: r.customerName ?? '', people: r.people,
        payable: Math.max(0, (p.amount ?? 0) - paid), receivable: 0, provisional: !f.moneyComplete || p.amount === null || !f.serviceExecuted,
        providerCost: p.amount, providerPaid: paid, providerServiceExecuted: f.serviceExecuted, providerMoneyComplete: f.moneyComplete,
      });
    });
    return rows;
  });
  const balances = new Map<string, ReportRow>();
  obligations.filter((o) => o.type === 'hotel').forEach((o) => {
    const row = balances.get(o.counterpartyId) ?? { HotelId: o.counterpartyId, Hotel: o.name, 'BAFT debe': 0, 'Hotel debe': 0, Saldo: 0 };
    row['BAFT debe'] = Number(row['BAFT debe']) + o.payable; row['Hotel debe'] = Number(row['Hotel debe']) + o.receivable; row.Saldo = Number(row['Hotel debe']) - Number(row['BAFT debe']); balances.set(o.counterpartyId, row);
  });
  const reservationsById = new Map(data.reservations.map((r) => [r.id, r]));
  const cash = [
    ...data.payments.filter((p) => !!currencyCode(p.currency) && currencyCode(p.currency) === currency && collectorForPayment(reservationsById.get(p.reservationId)?.operations?.sellerHotelId, p.method) !== 'hotel' && !['credit_balance', 'saldo_a_favor'].includes(p.method) && signedPayment(p) !== 0).map((p) => ({ id: p.id, date: dateKey(p.occurredAt ?? p.createdAt), method: p.method, amount: signedPayment(p), note: signedPayment(p) < 0 ? 'Devolución de reserva' : 'Cobro de reserva', reservationId: p.reservationId, counterpartyId: reservationsById.get(p.reservationId)?.operations?.sellerHotelId ?? '', receiptUrl: '' })),
    ...data.ledger.filter((e) => !!currencyCode(e.currency) && currencyCode(e.currency) === currency && e.kind !== 'offset').map((e) => {
      const original = e.kind === 'reversal' ? data.ledger.find((x) => x.id === e.reversalOf) : e;
      const sign = original && ['hotel_receipt', 'income'].includes(original.kind) ? 1 : -1;
      return { id: e.id, date: dateKey(e.occurredAt), method: e.method, amount: e.amount * sign * (e.kind === 'reversal' ? -1 : 1), note: e.note, reservationId: e.reservationId, counterpartyId: e.counterpartyId, receiptUrl: e.receiptUrl };
    }),
  ].sort((a, b) => b.date.localeCompare(a.date));
  return { obligations, balances: [...balances.values()], cash, currencyIssues: currencyIssues(data), totals: { payable: obligations.filter((o) => o.type === 'hotel').reduce((s, o) => s + o.payable, 0), receivable: obligations.filter((o) => o.type === 'hotel').reduce((s, o) => s + o.receivable, 0), providers: obligations.filter((o) => o.type === 'provider').reduce((s, o) => s + o.payable, 0) } };
}

export type HotelBalanceObligation = ReturnType<typeof buildFinancialDashboard>['obligations'][number];
export type HotelBalanceFilters = { hotelId?: string; excursion?: string; from?: string; to?: string; state?: 'pending' | 'settled' | 'all' };

export function filterHotelBalanceObligations(obligations: HotelBalanceObligation[], filters: HotelBalanceFilters = {}) {
  return obligations.filter((row) => {
    if (row.type !== 'hotel') return false;
    if (filters.hotelId && row.counterpartyId !== filters.hotelId) return false;
    if (filters.excursion && row.excursion !== filters.excursion) return false;
    if (filters.from && (!row.date || row.date === 'sin-fecha' || row.date < filters.from)) return false;
    if (filters.to && (!row.date || row.date === 'sin-fecha' || row.date > filters.to)) return false;
    const needsReview = row.provisional || row.receiptStatus === 'review';
    if (filters.state === 'settled') return row.payable === 0 && row.receivable === 0 && !needsReview;
    if (filters.state === 'pending' || !filters.state) return row.payable > 0 || row.receivable > 0 || needsReview;
    return true;
  });
}

export function hotelBalanceTotals(obligations: HotelBalanceObligation[]) {
  const hotels = obligations.filter((row) => row.type === 'hotel');
  const payable = hotels.reduce((sum, row) => sum + (row.provisional ? 0 : row.payable), 0);
  const receivable = hotels.reduce((sum, row) => sum + (row.receiptStatus === 'review' ? 0 : row.receivable), 0);
  return { payable, receivable, balance: payable - receivable };
}

export type BaftravelLiquidationData = {
  reservations: Array<{
    reservationId: string;
    reservationCode: string;
    hotelId: string;
    date: string;
    customerName: string;
    email: string;
    phone: string;
    pax: string[];
    people: number;
    excursion: string;
    channel: string;
    total: number;
    providerCost: number | null;
    commission: number | null;
    commissionNeedsReview: boolean;
    commissionReviewReason: string | null;
    providers: Array<{ id: string; name: string; amount: number | null }>;
  }>;
};

export function summarizeBaftravelLiquidation(reservations: Array<Omit<BaftravelLiquidationData['reservations'][number], 'email' | 'phone'>>) {
  const channels = new Map<string, { channel: string; count: number; total: number; commission: number; commissionNeedsReview: number }>();
  const totals = reservations.reduce((summary, reservation) => {
    summary.total += reservation.total;
    if (reservation.commission === null) summary.commissionNeedsReview++;
    else summary.commission += reservation.commission;
    const channel = reservation.channel || 'other';
    const current = channels.get(channel) ?? { channel, count: 0, total: 0, commission: 0, commissionNeedsReview: 0 };
    current.count++;
    current.total += reservation.total;
    if (reservation.commission === null) current.commissionNeedsReview++;
    else current.commission += reservation.commission;
    channels.set(channel, current);
    return summary;
  }, { count: reservations.length, total: 0, commission: 0, commissionNeedsReview: 0 });

  return { ...totals, channels: [...channels.values()] };
}

export function buildBaftravelLiquidation(data: ReportData, currency: string): BaftravelLiquidationData {
  const matchingReservations = data.reservations.filter((reservation) =>
    currencyCode(reservation.currency) === currency && reservation.status !== 'cancelled' && reservation.status !== 'pending',
  );
  const reservations = sortFinanceRecordsByCreation(matchingReservations)
    .map((reservation) => {
      const finance = reservationFinancials(reservation, data.payments, data.ledger);
      const providers = finance.providers.map((provider) => ({
        id: provider.providerId,
        name: provider.name || 'Proveedor sin nombre',
        amount: provider.amount,
      }));
      const zeroCostNeedsReview = reservation.operations?.costsComplete !== true &&
        finance.providers.some((provider) => provider.rule.value === 0 && provider.amount === 0 && !provider.zeroCostConfirmed);
      const providerCostIssue = finance.providerCostIssue ? providerCostIssueLabels[finance.providerCostIssue]
        : zeroCostNeedsReview ? 'Costo cero sin confirmar' : null;
      const commissionReviewReason = [
        providerCostIssue,
        finance.moneyComplete ? null : 'Movimiento sin moneda válida',
      ].filter(Boolean).join(' · ') || null;
      const passengerNames = [
        reservation.customerName?.trim() ?? '',
        ...(reservation.passengerDetails ?? []).map((passenger) => `${passenger.firstName} ${passenger.lastName}`.trim()),
      ].filter(Boolean);

      return {
        reservationId: reservation.id,
        reservationCode: reservation.reservationCode || 'Sin código',
        hotelId: reservation.operations?.sellerHotelId ?? '',
        date: reservation.date,
        customerName: reservation.customerName ?? '',
        email: reservation.customerEmail ?? '',
        phone: reservation.customerPhone ?? '',
        pax: passengerNames,
        people: reservation.people,
        excursion: reservation.packageTitle ?? reservation.experienceTitle ?? 'Sin excursión',
        channel: reservation.operations?.channel ?? 'other',
        total: finance.gross,
        providerCost: providerCostIssue ? null : finance.providerCost,
        commission: commissionReviewReason ? null : finance.gross - finance.providerCost,
        commissionNeedsReview: !!commissionReviewReason,
        commissionReviewReason,
        providers: providers.length ? providers : [{ id: '', name: 'Sin proveedor', amount: null }],
      };
    });

  return { reservations };
}
