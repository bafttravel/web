import type { BusinessReservation } from './calculations';
import { matchesDepartureRange, paymentReservationInfo, type PaymentReservationInfo } from '../admin/payments.ts';
import { adminCreationTime } from '../admin/dates.ts';
import { currencyCode } from './currency.ts';
import type { HotelBalanceFilters, HotelBalanceObligation } from './finance';
import type { Counterparty } from './types';

export type HotelAccountParty = Pick<Counterparty, 'id' | 'kind' | 'name' | 'paymentAlias'>;
export type HotelCurrencyReview = PaymentReservationInfo & {
  reservationId: string;
  reservationCode: string;
  counterpartyId: string;
  name: string;
  excursion: string;
  date: string;
};

export const hotelAccountStatusLabels = {
  receivable: 'Hotel debe a BAFT',
  payable: 'BAFT debe al hotel',
  offset: 'Ambos tienen saldo pendiente',
  review: 'Por revisar',
  settled: 'Cuenta saldada',
};
type HotelAccountStatus = keyof typeof hotelAccountStatusLabels;

export const hotelAccountFilters = {
  pending: 'Pendientes y por revisar',
  receivable: 'Con saldo por cobrar',
  payable: 'Con saldo por pagar',
  offset: 'Ambos tienen saldo pendiente',
  review: 'Por revisar',
  settled: 'Saldadas',
  all: 'Todas',
};
export type HotelAccountFilter = keyof typeof hotelAccountFilters;

export function parseHotelAccountFilter(value: unknown): HotelAccountFilter {
  return typeof value === 'string' && Object.hasOwn(hotelAccountFilters, value) ? value as HotelAccountFilter : 'all';
}

export type HotelAccount = {
  id: string;
  name: string;
  paymentAlias?: string;
  inCatalog: boolean;
  reservations: HotelBalanceObligation[];
  missingCurrency: HotelCurrencyReview[];
  netSale: number | null;
  saleIncomplete: boolean;
  payable: number;
  receivable: number;
  payableNeedsReview: boolean;
  receivableNeedsReview: boolean;
  status: HotelAccountStatus;
};

export type HotelMoneyMovement = 'hotel_payment' | 'hotel_receipt';
export type HotelAccountMovement = HotelMoneyMovement | 'offset';

// A settlement writes one ledger entry and updates one reservation per item.
export const MAX_HOTEL_BATCH_SIZE = 250;

export function parseHotelSettlementAmount(value: string): number | null {
  const text = value.trim();
  const localized = /^(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(text);
  const decimal = localized ?? /^(\d+)\.(\d{1,2})$/.exec(text);
  if (!decimal) return null;
  const amount = Number(decimal[1].replace(/\./g, '')) * 100 + Number((decimal[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function canSettleHotelReservation(row: HotelBalanceObligation, kind: HotelAccountMovement) {
  if (kind === 'hotel_receipt') return row.receivable > 0 && row.receiptStatus !== 'review';
  return row.payable > 0 && !row.provisional && (kind !== 'offset' || row.receiptStatus !== 'review');
}

export function canOffsetHotelAccount(account: HotelAccount) {
  return account.inCatalog && account.reservations.some((row) => canSettleHotelReservation(row, 'offset'))
    && account.reservations.some((row) => !row.provisional && canSettleHotelReservation(row, 'hotel_receipt'));
}

export function hotelReservationsWithoutCurrency(reservations: readonly BusinessReservation[]): HotelCurrencyReview[] {
  return reservations.flatMap((reservation) => {
    const hotel = reservation.operations;
    if (!hotel?.sellerHotelId || currencyCode(reservation.currency)) return [];
    return [{
      ...paymentReservationInfo(reservation),
      reservationId: reservation.id, reservationCode: reservation.reservationCode || 'Sin código', created: adminCreationTime(reservation.createdAt),
      counterpartyId: hotel.sellerHotelId, name: hotel.sellerHotelName,
      excursion: reservation.packageTitle ?? reservation.experienceTitle ?? '', date: reservation.date,
    }];
  });
}

export function hotelAccountStatus(account: Pick<HotelAccount, 'payable' | 'receivable' | 'payableNeedsReview' | 'receivableNeedsReview'>): HotelAccountStatus {
  if (account.payableNeedsReview || account.receivableNeedsReview) return 'review';
  if (account.payable > 0 && account.receivable > 0) return 'offset';
  if (account.receivable > 0) return 'receivable';
  if (account.payable > 0) return 'payable';
  return 'settled';
}

export function buildHotelAccounts(
  counterparties: readonly HotelAccountParty[],
  obligations: readonly HotelBalanceObligation[],
  missingCurrency: readonly HotelCurrencyReview[] = [],
  { hotelId, excursion, from, to, byReservation = false }: Omit<HotelBalanceFilters, 'state'> & { byReservation?: boolean } = {},
) {
  const matches = (row: HotelBalanceObligation | HotelCurrencyReview) =>
    (!hotelId || row.counterpartyId === hotelId) && (!excursion || row.excursion === excursion)
    && matchesDepartureRange(row.date, from, to);
  const accounts = new Map<string, HotelAccount>();
  const hotels = new Map(counterparties.filter((party) => party.kind === 'hotel').map((party) => [party.id, party]));
  function getAccount(id: string, name: string, reservationId = id) {
    // The movement target is always the hotel, even when displaying a single reservation.
    const key = byReservation ? reservationId : id;
    const existing = accounts.get(key);
    if (existing) return existing;
    const party = hotels.get(id);
    const account: HotelAccount = {
      id, name: party?.name || name || 'Hotel sin nombre', paymentAlias: party?.paymentAlias, inCatalog: !!party,
      reservations: [], missingCurrency: [], netSale: null, saleIncomplete: false, payable: 0, receivable: 0,
      payableNeedsReview: false, receivableNeedsReview: false, status: 'settled',
    };
    accounts.set(key, account);
    return account;
  }
  if (!byReservation && !excursion && !from && !to) {
    for (const party of hotels.values()) {
      if (!hotelId || party.id === hotelId) getAccount(party.id, party.name);
    }
  }
  for (const row of obligations) {
    if (row.type !== 'hotel' || !matches(row)) continue;
    const account = getAccount(row.counterpartyId, row.name, row.reservationId);
    account.reservations.push(row);
    if (row.netSale == null) account.saleIncomplete = true;
    else account.netSale = (account.netSale ?? 0) + row.netSale;
    if (row.provisional) account.payableNeedsReview = true;
    else account.payable += row.payable;
    if (row.receiptStatus === 'review') account.receivableNeedsReview = true;
    else account.receivable += row.receivable;
  }
  for (const row of missingCurrency) {
    if (!matches(row)) continue;
    const account = getAccount(row.counterpartyId, row.name, row.reservationId);
    account.missingCurrency.push(row);
    account.saleIncomplete = true;
    account.payableNeedsReview = true;
    account.receivableNeedsReview = true;
  }
  for (const account of accounts.values()) {
    if (!account.saleIncomplete && !account.reservations.length) account.netSale = 0;
    account.status = account.reservations.some((row) => row.paymentExcess || row.receiptExcess) ? 'review' : hotelAccountStatus(account);
  }
  if (byReservation) return [...accounts.values()];
  return [...accounts.values()].sort((a, b) =>
    Number(a.status === 'settled') - Number(b.status === 'settled') ||
    Math.max(b.receivable, b.payable) - Math.max(a.receivable, a.payable) ||
    a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id),
  );
}

export function hotelAccountMatchesFilter(account: HotelAccount, filter: HotelAccountFilter) {
  if (filter === 'pending') return account.status !== 'settled';
  if (filter === 'payable') return account.payable > 0;
  if (filter === 'receivable') return account.receivable > 0;
  if (filter === 'offset') return account.payable > 0 && account.receivable > 0;
  return filter === 'all' || account.status === filter;
}

export function hotelAccountTotals(accounts: readonly HotelAccount[]) {
  let payable = 0, receivable = 0, review = 0, sales = 0;
  let saleIncomplete = false, hasSale = false;
  for (const account of accounts) {
    payable += account.payable;
    receivable += account.receivable;
    review += Number(account.status === 'review');
    saleIncomplete ||= account.saleIncomplete;
    if (account.netSale !== null && account.reservations.length) {
      sales += account.netSale;
      hasSale = true;
    }
  }
  return { payable, receivable, review, netSale: saleIncomplete && !hasSale ? null : sales, saleIncomplete };
}
