import { commissionRuleForMethod, dateKey, providerCostIssueLabels, providerSplit, recordedPaymentCollector, reservationFinancials, signedPayment, type BusinessReservation } from './calculations.ts';
import type { ProviderService } from './addon-costs';
import type { ReportData, ReportRow } from './reports';
import type { CommissionPaymentMethod, CommissionRule, LedgerEntry, PaymentRecord } from './types';
import { currencyCode, currencyIssues } from './currency.ts';
import { hotelReceiptStatus, matchesDepartureRange, paymentReservationInfo, type HotelReceiptStatus } from '../admin/payments.ts';
import { adminCreationTime } from '../admin/dates.ts';
import type { HotelMoneyMovement } from './hotel-accounts';
import { moneyMethodLabels, moneyMethods, paymentPartsTotal } from './payment-allocation.ts';

export function sortFinanceRecordsByCreation<T extends { id: string; createdAt?: unknown }>(records: readonly T[]): T[] {
  return records
    .map((record) => ({ record, time: adminCreationTime(record.createdAt) ?? Number.NEGATIVE_INFINITY }))
    .sort((a, b) => a.time === b.time ? a.record.id.localeCompare(b.record.id) : b.time - a.time)
    .map(({ record }) => record);
}

export function effectiveLedger(ledger: LedgerEntry[]) {
  const reversed = new Set(ledger.map((entry) => entry.reversalOf).filter(Boolean));
  return ledger.filter((entry) => entry.kind !== 'reversal' && !reversed.has(entry.id));
}

export function providerPaymentsTotal(activeLedger: LedgerEntry[], reservationId: string, providerId: string, currency: string) {
  return activeLedger.filter((entry) =>
    entry.kind === 'provider_payment' && entry.reservationId === reservationId &&
    entry.counterpartyId === providerId && currencyCode(entry.currency) === currency,
  ).reduce((total, entry) => total + entry.amount, 0);
}

export function validateReservationProviderRate(
  reservation: BusinessReservation, payments: PaymentRecord[], ledger: LedgerEntry[], providerId: string, rule: CommissionRule,
  resolvingAlternatives = false,
) {
  const currency = currencyCode(reservation.currency);
  const { mainNet: netSale, moneyComplete, allocation } = reservationFinancials(reservation, payments, ledger);
  const { amount: cost, issue } = providerSplit(rule, netSale, reservation.people, currency);
  if (issue === 'excessive') throw new Error(providerCostIssueLabels.excessive);
  if (cost === null) throw new Error('La comisión debe ser válida y coincidir con la moneda de la reserva.');
  if (!moneyComplete) throw new Error('Revisá la moneda de los movimientos antes de calcular el costo del proveedor.');
  const active = effectiveLedger(ledger);
  if (active.some((entry) => entry.kind === 'provider_payment' && entry.reservationId === reservation.id &&
    entry.counterpartyId === providerId && currencyCode(entry.currency) !== currency)) {
    throw new Error('Hay pagos vigentes a este proveedor en otra moneda o sin moneda válida.');
  }
  // Resolving an ambiguous assignment must keep existing payments visible, including excesses.
  const additional = allocation?.lines.reduce((s, line) => s + (line.term.providerId === providerId ? line.service.cost ?? 0 : 0), 0) ?? 0;
  if (!resolvingAlternatives && cost + additional < providerPaymentsTotal(active, reservation.id, providerId, currency)) {
    throw new Error('El nuevo costo del proveedor no puede ser menor a lo ya pagado.');
  }
  return { netSale, cost: cost + additional, currency };
}

export function providerPaymentLimit(
  reservation: BusinessReservation, finance: ReturnType<typeof reservationFinancials>,
  activeLedger: LedgerEntry[], providerId: string, currency: string,
) {
  if (currencyCode(reservation.currency) !== currency) throw new Error('La moneda debe coincidir con la reserva');
  if (!finance.moneyComplete) throw new Error('Revisá la moneda de los cobros y movimientos antes de pagar al proveedor');
  if (!finance.serviceExecuted) throw new Error('El pago al proveedor se habilita cuando el servicio figura como realizado');
  if (finance.providerCostIssue === 'reconciliation') throw new Error(providerCostIssueLabels.reconciliation);
  const cost = finance.providers.find((provider) => provider.providerId === providerId)?.amount;
  if (cost == null) throw new Error(finance.providerCostIssue ? providerCostIssueLabels[finance.providerCostIssue] : 'Verificá el costo del proveedor');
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
  netSale?: number | null;
  services?: ProviderService[];
  providerCost?: number | null; providerCommission?: number | null; providerPaid?: number; providerServiceExecuted?: boolean; providerMoneyComplete?: boolean;
  paymentExcess?: number; receiptExcess?: number;
};

/** Each reservation has one currency. Reuse only within a single request. */
export function paymentCalculations(data: ReportData) {
  const payments = groupByReservation(data.payments);
  const ledger = groupByReservation(data.ledger);
  const active = groupByReservation(effectiveLedger(data.ledger));
  const amounts = new Map<string, ReturnType<typeof reservationFinancials>>();
  return {
    active,
    forReservation(row: BusinessReservation) {
      let result = amounts.get(row.id);
      if (!result) {
        result = reservationFinancials(row, payments.get(row.id) ?? [], ledger.get(row.id) ?? []);
        amounts.set(row.id, result);
      }
      return result;
    },
  };
}

export function buildFinancialDashboard(data: ReportData, currency: string, calculations = paymentCalculations(data), includeCash = true) {
  const reservations = sortFinanceRecordsByCreation(data.reservations.filter((r) => {
    const code = currencyCode(r.currency);
    return code && code === currency;
  }));
  const netSales = new Map<string, number | null>();
  const obligations = reservations.flatMap((r) => {
    const f = calculations.forReservation(r);
    const { netSale } = f;
    netSales.set(r.id, netSale);
    const active = calculations.active.get(r.id) ?? [];
    const rows: FinanceObligation[] = [];
    if (r.operations?.sellerHotelId) rows.push({ id: `${r.id}:hotel`, reservationId: r.id, reservationCode: r.reservationCode || 'Sin código', counterpartyId: r.operations.sellerHotelId, name: r.operations.sellerHotelName, type: 'hotel', date: r.date, excursion: r.packageTitle ?? r.experienceTitle ?? '', customer: r.customerName ?? '', people: r.people, payable: f.hotelPayable, receivable: f.hotelReceivable, provisional: f.hotelPaymentProvisional, receiptStatus: hotelReceiptStatus(f),
      netSale, paymentExcess: f.hotelPaymentProvisional ? undefined : f.hotelPaymentExcess,
      receiptExcess: f.hotelReceiptReview ? undefined : f.hotelReceiptExcess,
    });
    if (r.status !== 'cancelled' || f.serviceExecuted) f.providers.forEach((p) => {
      const paid = providerPaymentsTotal(active, r.id, p.providerId, currency);
      const complete = f.moneyComplete && f.providerCostIssue !== 'reconciliation';
      rows.push({ id: `${r.id}:${p.providerId}`, reservationId: r.id, reservationCode: r.reservationCode || 'Sin código', counterpartyId: p.providerId, name: p.name, type: 'provider', date: r.date, excursion: r.packageTitle ?? r.experienceTitle ?? '', customer: r.customerName ?? '', people: r.people,
        payable: Math.max(0, (p.amount ?? 0) - paid), receivable: 0, provisional: !complete || p.amount === null || !f.serviceExecuted,
        providerCost: p.amount, providerCommission: p.commission, providerPaid: paid, providerServiceExecuted: f.serviceExecuted, providerMoneyComplete: complete,
        ...(p.services.length && { services: p.services, netSale: p.services.reduce((sum, service) => sum + service.net, 0) }),
        paymentExcess: complete && p.amount !== null ? Math.max(0, paid - p.amount) : undefined,
      });
    });
    return rows;
  });
  const balances = new Map<string, ReportRow>();
  obligations.filter((o) => o.type === 'hotel').forEach((o) => {
    const row = balances.get(o.counterpartyId) ?? { HotelId: o.counterpartyId, Hotel: o.name, 'BAFT debe': 0, 'Hotel debe': 0, Saldo: 0 };
    row['BAFT debe'] = Number(row['BAFT debe']) + o.payable; row['Hotel debe'] = Number(row['Hotel debe']) + o.receivable; row.Saldo = Number(row['Hotel debe']) - Number(row['BAFT debe']); balances.set(o.counterpartyId, row);
  });
  const reservationsById = new Map(includeCash ? data.reservations.map((r) => [r.id, r] as const) : []);
  const cash = !includeCash ? [] : [
    ...data.payments.filter((p) => !!currencyCode(p.currency) && currencyCode(p.currency) === currency && recordedPaymentCollector(reservationsById.get(p.reservationId)?.operations?.sellerHotelId, p) !== 'hotel' && !['credit_balance', 'saldo_a_favor'].includes(p.method) && signedPayment(p) !== 0).map((p) => ({ id: p.id, date: dateKey(p.occurredAt ?? p.createdAt), method: p.method, amount: signedPayment(p), note: signedPayment(p) < 0 ? 'Devolución de reserva' : 'Cobro de reserva', reservationId: p.reservationId, counterpartyId: reservationsById.get(p.reservationId)?.operations?.sellerHotelId ?? '', receiptUrl: '' })),
    ...data.ledger.filter((e) => !!currencyCode(e.currency) && currencyCode(e.currency) === currency && e.kind !== 'offset').map((e) => {
      const original = e.kind === 'reversal' ? data.ledger.find((x) => x.id === e.reversalOf) : e;
      const sign = original && ['hotel_receipt', 'income'].includes(original.kind) ? 1 : -1;
      return { id: e.id, date: dateKey(e.occurredAt), method: e.method, amount: e.amount * sign * (e.kind === 'reversal' ? -1 : 1), note: e.note, reservationId: e.reservationId, counterpartyId: e.counterpartyId, receiptUrl: e.receiptUrl };
    }),
  ].sort((a, b) => b.date.localeCompare(a.date));
  return { obligations, netSales, balances: [...balances.values()], cash, currencyIssues: currencyIssues(data), totals: { payable: obligations.filter((o) => o.type === 'hotel').reduce((s, o) => s + o.payable, 0), receivable: obligations.filter((o) => o.type === 'hotel').reduce((s, o) => s + o.receivable, 0), providers: obligations.filter((o) => o.type === 'provider').reduce((s, o) => s + o.payable, 0) } };
}

export type HotelBalanceObligation = ReturnType<typeof buildFinancialDashboard>['obligations'][number];
export type HotelBalanceFilters = { hotelId?: string; excursion?: string; from?: string; to?: string; state?: 'pending' | 'settled' | 'all' };

export function filterHotelBalanceObligations(obligations: HotelBalanceObligation[], filters: HotelBalanceFilters = {}) {
  return obligations.filter((row) => {
    if (row.type !== 'hotel') return false;
    if (filters.hotelId && row.counterpartyId !== filters.hotelId) return false;
    if (filters.excursion && row.excursion !== filters.excursion) return false;
    if (!matchesDepartureRange(row.date, filters.from, filters.to)) return false;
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

export const liquidationPaymentLabels = {
  payable: 'Por pagar', partial: 'Pago parcial', settled: 'Saldado', waiting: 'Aún no habilitado', review: 'Por revisar',
} as const;
export const liquidationFilters = {
  all: 'Todos los estados', payable: 'Por pagar ahora', receivable: 'Por cobrar al hotel', waiting: 'Aún no habilitado', partial: 'Pago parcial', settled: 'Saldados', review: 'Por revisar',
} as const;

type LiquidationPayment = {
  paid: number | null;
  payable: number | null;
  status: keyof typeof liquidationPaymentLabels;
  paymentDate: string | null;
};
type LiquidationProvider = LiquidationPayment & { id: string; name: string; rule: CommissionRule | null; amount: number | null; commission: number | null; paymentExcess?: number; services?: ProviderService[] };
type LiquidationHotel = LiquidationPayment & {
  name: string; amount: number | null; retained: number | null; collected: number | null; received: number | null;
  receivable: number | null; compensatedPayable: number | null; compensatedReceivable: number | null; receiptDate: string | null;
  paymentExcess?: number; receiptExcess?: number;
  rates: Array<{ method: CommissionPaymentMethod; rule: CommissionRule | null; share: number | null }>;
};
type LiquidationVendor = LiquidationPayment & {
  id: string; name: string; currency: string; amount: number | null;
  baseCommission: number | null; bonusPercent: number; bonusAmount: number | null; bonusBase: number | null;
  paymentExcess: number;
  rate: Pick<CommissionRule, 'type' | 'value'> | null;
};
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
    extraNames?: string[];
    channel: string;
    total: number | null;
    extras: number;
    providerCost: number | null;
    commission: number | null;
    commissionNeedsReview: boolean;
    commissionReviewReason: string | null;
    providers: LiquidationProvider[];
    hotel: LiquidationHotel | null;
    vendor: LiquidationVendor | null;
  }>;
};
export type LiquidationReservation = Omit<BaftravelLiquidationData['reservations'][number], 'email' | 'phone'>;

function liquidationPayables(row: Pick<LiquidationReservation, 'providers' | 'hotel' | 'vendor'>) {
  const available = (party: LiquidationPayment | null) => party?.status === 'payable' || party?.status === 'partial' ? party.payable ?? 0 : 0;
  const providers = row.providers.reduce((sum, provider) => sum + available(provider), 0);
  const hotels = available(row.hotel);
  const vendors = available(row.vendor);
  return { providers, hotels, vendors, total: providers + hotels + vendors };
}

function liquidationNeedsReview(row: LiquidationReservation) {
  return row.commissionNeedsReview || row.providers.some(({ status }) => status === 'review') ||
    row.hotel?.status === 'review' || row.hotel?.receivable === null || row.vendor?.status === 'review';
}

export function matchesLiquidationFilters(row: LiquidationReservation, { hotel, vendor, excursion, from, to, state }: {
  hotel: string; vendor: string; excursion: string; from: string; to: string; state: string;
}) {
  if ((hotel && row.hotelId !== hotel) || (vendor && row.vendor?.id !== vendor) || (excursion && row.excursion !== excursion)) return false;
  if (!matchesDepartureRange(row.date, from, to)) return false;
  if (state === 'review') return liquidationNeedsReview(row);
  if (state === 'payable') return liquidationPayables(row).total > 0;
  if (state === 'receivable') return (row.hotel?.receivable ?? 0) > 0;
  if (state === 'waiting' || state === 'partial') return [...row.providers, row.hotel, row.vendor].some(party => party?.status === state);
  if (state === 'settled') return !liquidationNeedsReview(row) && !row.hotel?.receivable &&
    [...row.providers, row.hotel, row.vendor].every((party) => !party || party.status === 'settled');
  return true;
}

export function summarizeBaftravelLiquidation(reservations: LiquidationReservation[]) {
  const channels = new Map<string, { channel: string; count: number; total: number; unverifiedSales: number; commission: number; commissionNeedsReview: number }>();
  const totals = reservations.reduce((summary, reservation) => {
    summary.total += reservation.total ?? 0;
    if (reservation.total === null) summary.unverifiedSales++;
    if (reservation.commission === null) summary.commissionNeedsReview++;
    else summary.commission += reservation.commission;
    const channel = reservation.channel || 'other';
    const payable = liquidationPayables(reservation);
    summary.payable += payable.total;
    summary.providersPayable += payable.providers;
    summary.hotelsPayable += payable.hotels;
    summary.vendorsPayable += payable.vendors;
    summary.receivable += reservation.hotel?.receivable ?? 0;
    if (liquidationNeedsReview(reservation)) summary.needsReview++;
    const current = channels.get(channel) ?? { channel, count: 0, total: 0, unverifiedSales: 0, commission: 0, commissionNeedsReview: 0 };
    current.count++;
    current.total += reservation.total ?? 0;
    if (reservation.total === null) current.unverifiedSales++;
    if (reservation.commission === null) current.commissionNeedsReview++;
    else current.commission += reservation.commission;
    channels.set(channel, current);
    return summary;
  }, {
    count: reservations.length, total: 0, unverifiedSales: 0, commission: 0, commissionNeedsReview: 0,
    payable: 0, providersPayable: 0, hotelsPayable: 0, vendorsPayable: 0, receivable: 0, needsReview: 0,
  });

  return { ...totals, channels: [...channels.values()] };
}

function paymentStatus(payable: number | null, cleared: number, ready = true): LiquidationPayment['status'] {
  if (payable === null) return 'review';
  if (payable === 0) return 'settled';
  if (!ready) return 'waiting';
  return cleared > 0 ? 'partial' : 'payable';
}

function recordedDate(value: unknown) {
  return adminCreationTime(value) === undefined ? null : dateKey(value);
}

function lastLedgerDate(entries: LedgerEntry[]) {
  return entries.reduce<string | null>((last, entry) => {
    const date = recordedDate(entry.occurredAt);
    return date && (!last || date > last) ? date : last;
  }, null);
}

function groupByReservation<T extends { reservationId: string }>(entries: T[]) {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const group = groups.get(entry.reservationId);
    if (group) group.push(entry);
    else groups.set(entry.reservationId, [entry]);
  }
  return groups;
}

function liquidationHotel(reservation: BusinessReservation, finance: ReturnType<typeof reservationFinancials>, ledger: LedgerEntry[], currency: string, catalog: ReadonlyMap<string, string>): LiquidationHotel | null {
  const operations = reservation.operations;
  if (!operations?.sellerHotelId) return null;

  // Older reservations sometimes stored only one rate, or the rules without a recorded split.
  const rates: LiquidationHotel['rates'] = finance.commissionBreakdown.length
    ? finance.commissionBreakdown.map(({ method, rule, share }) => ({ method, rule, share }))
    : (operations.commissionMethod ? [operations.commissionMethod] : moneyMethods).flatMap((method) => {
      const rule = operations.commissions && commissionRuleForMethod(operations.commissions, method);
      return rule ? [{ method, rule, share: operations.commissionMethod ? paymentPartsTotal : null }] : [];
    });
  const hotelMovements = ledger.filter(({ kind }) => kind === 'hotel_payment' || kind === 'hotel_receipt' || kind === 'offset');
  const matching = hotelMovements.filter((entry) => entry.counterpartyId === operations.sellerHotelId);
  const payments = matching.filter(({ kind }) => kind === 'hotel_payment');
  const receipts = matching.filter(({ kind }) => kind === 'hotel_receipt');
  const offsets = matching.filter(({ kind }) => kind === 'offset');
  const wrongCurrency = (entries: LedgerEntry[]) => entries.some((entry) => currencyCode(entry.currency) !== currency);
  const wrongHotel = matching.length !== hotelMovements.length;
  const payableReview = wrongHotel || finance.hotelPaymentProvisional ||
    wrongCurrency([...payments, ...offsets.filter(({ offsetSide }) => offsetSide !== 'receivable')]);
  const receivableReview = payableReview || finance.hotelReceiptReview || wrongCurrency([...receipts, ...offsets.filter(({ offsetSide }) => offsetSide !== 'payable')]);
  const payable = payableReview ? null : finance.hotelPayable;
  const cleared = finance.hotelPaidInMoney + finance.hotelCommissionRetained + finance.hotelPayableOffset;
  return {
    name: operations.sellerHotelName || catalog.get(operations.sellerHotelId) || 'Hotel sin nombre',
    amount: finance.commissionComplete ? finance.hotelCommission : null, rates,
    paid: wrongHotel || wrongCurrency(payments) ? null : finance.hotelPaidInMoney, payable,
    status: (!catalog.has(operations.sellerHotelId) && (payable ?? 0) > 0) || (!payableReview && finance.hotelPaymentExcess > 0) ||
      (!receivableReview && finance.hotelReceiptExcess > 0) ? 'review' : paymentStatus(payable, cleared),
    paymentDate: lastLedgerDate(payments),
    retained: receivableReview ? null : finance.hotelCommissionRetained,
    collected: receivableReview ? null : finance.collectedByHotel,
    received: wrongHotel || wrongCurrency(receipts) ? null : finance.hotelReceivedInMoney,
    receivable: receivableReview ? null : finance.hotelReceivable,
    compensatedPayable: payableReview ? null : finance.hotelPayableOffset,
    compensatedReceivable: receivableReview ? null : finance.hotelReceivableOffset,
    paymentExcess: payableReview ? undefined : finance.hotelPaymentExcess,
    receiptExcess: receivableReview ? undefined : finance.hotelReceiptExcess,
    receiptDate: lastLedgerDate(receipts),
  };
}

export function liquidationVendor(reservation: BusinessReservation, finance: ReturnType<typeof reservationFinancials>, active: LedgerEntry[]): LiquidationVendor | null {
  const seller = reservation.referredBy;
  if (!seller) return null;
  const currency = currencyCode(seller.commissionCurrency);
  const settled = seller.payoutStatus === 'paid';
  // Keep evidence of historical payouts in their own currency even if the sale cannot be reconciled.
  const legacyPaid = settled && !seller.payoutSnapshot && currency && Number.isSafeInteger(seller.commissionAmount) && seller.commissionAmount >= 0;
  const amount = legacyPaid ? seller.commissionAmount : finance.vendorComplete
    ? settled ? finance.baseCommission + finance.bonusAmount! : finance.vendorCommission : null;
  const entries = active.filter(entry => entry.kind === 'vendor_payment' && entry.reservationId === reservation.id);
  const recorded = entries.reduce((sum, entry) => sum + entry.amount, 0);
  const conflict = entries.some(entry => entry.counterpartyId !== seller.vendorId || currencyCode(entry.currency) !== currency ||
    !Number.isSafeInteger(entry.amount) || entry.amount <= 0) || !Number.isSafeInteger(recorded) ||
    (seller.paidAmount !== undefined && seller.paidAmount !== recorded);
  const paid = conflict ? null : settled && !seller.payoutSnapshot && !entries.length ? amount : recorded;
  const waiting = seller.payoutStatus === 'pending';
  const accrued = seller.payoutStatus === 'accrued';
  const terms = settled && seller.payoutSnapshot?.commissionType ? seller.payoutSnapshot : seller;
  const rate = Number.isFinite(terms.commissionValue) && terms.commissionValue! >= 0
    && (terms.commissionType === 'percent' || terms.commissionType === 'fixed')
    ? { type: terms.commissionType === 'percent' ? 'percent' as const : 'per_booking' as const, value: terms.commissionValue! } : null;
  const paymentExcess = paid !== null && amount !== null ? Math.max(0, paid - amount) : 0;
  const review = !seller.vendorId || !finance.vendorComplete || conflict || paymentExcess > 0 ||
    (settled && paid !== amount) || reservation.status === 'cancelled' || (reservation.status === 'pending' && accrued) ||
    (!settled && (!finance.moneyComplete || reservation.vendorUnavailable));
  const payable = !review && amount !== null && paid !== null && (settled || accrued || waiting) ? amount - paid : null;
  return {
    id: seller.vendorId, name: seller.vendorName || 'Vendedor sin nombre', currency, rate, amount,
    baseCommission: finance.vendorComplete ? finance.baseCommission : null, bonusPercent: finance.bonusPercent,
    bonusAmount: finance.vendorComplete ? finance.bonusAmount : null, bonusBase: finance.bonusBase,
    paid: settled || waiting || accrued || recorded ? paid : null, payable, paymentExcess,
    status: paymentStatus(payable, paid ?? 0, !waiting),
    paymentDate: lastLedgerDate(entries) ?? (settled ? recordedDate(seller.payoutAt) : null),
  };
}

/** The list, workbook and individual settlement use the same costs, irrespective of payments. */
export function reservationLiquidation(
  reservation: BusinessReservation, finance: ReturnType<typeof reservationFinancials>,
  active: LedgerEntry[], currency: string, hotelNames: ReadonlyMap<string, string>, providerNames: ReadonlyMap<string, string>,
) {
  const hotel = liquidationHotel(reservation, finance, active, currency, hotelNames);
  const vendor = liquidationVendor(reservation, finance, active);
  const providers = finance.providers.map((provider): LiquidationProvider => {
    const movements = active.filter(({ kind, counterpartyId }) => kind === 'provider_payment' && counterpartyId === provider.providerId);
    const paid = !currency || movements.some((entry) => currencyCode(entry.currency) !== currency)
      ? null : providerPaymentsTotal(movements, reservation.id, provider.providerId, currency);
    const { amount, commission } = provider;
    const payable = paid === null || amount === null || !finance.moneyComplete || finance.providerCostIssue === 'reconciliation' ? null : Math.max(0, amount - paid);
    const paymentExcess = payable === null || paid === null || amount === null ? undefined : Math.max(0, paid - amount);
    return {
      id: provider.providerId, name: provider.name || providerNames.get(provider.providerId) || 'Proveedor sin nombre', rule: provider.rule, commission, amount, paid, payable,
      ...(provider.services.length && { services: provider.services }),
      paymentDate: lastLedgerDate(movements),
      status: (!providerNames.has(provider.providerId) && (payable ?? 0) > 0) || paymentExcess ? 'review' : paymentStatus(payable, paid ?? 0, finance.serviceExecuted),
      paymentExcess,
    };
  });
  // Only assigned parties incur costs. Ambiguous assignments still need review.
  const providerCostIssue = finance.providerCostIssue && finance.providerCostIssue !== 'missing'
    ? providerCostIssueLabels[finance.providerCostIssue] : null;
  const providerCost = providerCostIssue ? null : finance.providerCost;
  const { netSale: total, extras } = finance;
  const commissionReviewReason = [
    providerCostIssue,
    finance.moneyComplete ? null : 'Movimiento sin moneda válida',
    hotel?.amount === null ? 'Comisión del hotel por revisar' : null,
    vendor && (!finance.vendorComplete || reservation.referredBy?.payoutStatus === 'cancelled') ? 'Comisión del vendedor por revisar' : null,
    total === null || !Number.isSafeInteger(extras) ? 'Importe de venta por revisar' : null,
  ].filter(Boolean).join(' · ') || null;
  return {
    total, extras, providerCost, providers, hotel, vendor,
    commission: commissionReviewReason ? null : finance.result,
    commissionNeedsReview: !!commissionReviewReason,
    commissionReviewReason,
  };
}

export function buildBaftravelLiquidation(data: ReportData, currency: string, calculations = paymentCalculations(data)): BaftravelLiquidationData {
  const matchingReservations = data.reservations.filter((reservation) =>
    currencyCode(reservation.currency) === currency && reservation.status !== 'cancelled' && reservation.status !== 'pending',
  );
  const hotelNames = new Map(data.counterparties.filter(({ kind }) => kind === 'hotel').map(({ id, name }) => [id, name]));
  const providerNames = new Map(data.counterparties.filter(({ kind }) => kind === 'provider').map(({ id, name }) => [id, name]));
  const reservations = sortFinanceRecordsByCreation(matchingReservations)
    .map((reservation) => {
      const active = calculations.active.get(reservation.id) ?? [];
      const finance = calculations.forReservation(reservation);
      return {
        reservationId: reservation.id,
        reservationCode: reservation.reservationCode || 'Sin código',
        hotelId: reservation.operations?.sellerHotelId ?? '',
        date: reservation.date,
        customerName: reservation.customerName ?? '',
        email: reservation.customerEmail ?? '',
        phone: reservation.customerPhone ?? '',
        ...paymentReservationInfo(reservation, finance.extras),
        excursion: reservation.packageTitle ?? reservation.experienceTitle ?? 'Sin excursión',
        ...reservationLiquidation(reservation, finance, active, currency, hotelNames, providerNames),
      };
    });

  return { reservations };
}
