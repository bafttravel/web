import type { BusinessReservation } from './calculations';
import { matchesDepartureRange } from '../admin/payments.ts';
import { currencyCode } from './currency.ts';
import type { HotelBalanceObligation } from './finance';
import type { Counterparty, LedgerEntry } from './types';

export const MAX_PROVIDER_BATCH_SIZE = 50;

export const providerPaymentStatusLabels = {
  ready: 'Pendiente de pago',
  waiting: 'Aún no habilitado',
  review: 'Por revisar',
  settled: 'Saldado',
  historical: 'Histórico',
};
type ProviderPaymentStatus = keyof typeof providerPaymentStatusLabels;
type ProviderPayment = LedgerEntry & { kind: 'provider_payment' };
type ProviderMovement = { payment: ProviderPayment; reversal?: LedgerEntry };
export type ProviderPaymentRow = {
  id: string; reservationId: string; reservationCode: string; counterpartyId: string;
  name: string; date: string; excursion: string; customer: string;
  pending: number | null; paid: number; commission: number | null; status: ProviderPaymentStatus; movements: ProviderMovement[];
  cost?: number | null; paymentExcess?: number; netSale?: number | null;
  services?: HotelBalanceObligation['services'];
};

export function buildProviderPaymentRows(
  obligations: readonly HotelBalanceObligation[],
  ledger: readonly LedgerEntry[],
  reservations: readonly (Pick<BusinessReservation, 'id' | 'reservationCode' | 'packageTitle' | 'experienceTitle' | 'date' | 'customerName' | 'currency'> & { netSale?: number | null })[],
  counterparties: readonly Pick<Counterparty, 'id' | 'name' | 'kind'>[],
  currency: string,
) {
  const providers = new Map(counterparties.filter((party) => party.kind === 'provider').map((party) => [party.id, party.name]));
  const reservationsById = new Map(reservations.map((reservation) => [reservation.id, reservation]));
  const reversals = new Map(ledger.filter((entry) => entry.reversalOf).map((entry) => [entry.reversalOf, entry]));
  const groups = new Map<string, ProviderMovement[]>();
  for (const entry of ledger) {
    if (entry.kind !== 'provider_payment' || currencyCode(entry.currency) !== currency) continue;
    const id = entry.reservationId ? `${entry.reservationId}:${entry.counterpartyId}` : `movimiento:${entry.id}`;
    const group = groups.get(id) ?? [];
    group.push({ payment: { ...entry, kind: entry.kind }, reversal: reversals.get(entry.id) });
    groups.set(id, group);
  }
  const rows: ProviderPaymentRow[] = [];
  for (const row of obligations) {
    if (row.type !== 'provider') continue;
    const movements = groups.get(row.id) ?? [];
    groups.delete(row.id);
    const inCatalog = providers.has(row.counterpartyId);
    const needsReview = !row.providerMoneyComplete || row.providerCost == null;
    const status = needsReview || row.paymentExcess || (!inCatalog && row.payable > 0) ? 'review'
      : !row.providerServiceExecuted && row.payable > 0 ? 'waiting'
      : row.payable > 0 ? 'ready' : 'settled';
    rows.push({
      id: row.id, reservationId: row.reservationId, reservationCode: row.reservationCode, counterpartyId: row.counterpartyId,
      name: providers.get(row.counterpartyId) || row.name || 'Proveedor sin nombre', date: row.date, excursion: row.excursion,
      customer: row.customer, pending: needsReview ? null : row.payable, paid: row.providerPaid ?? 0, status, movements,
      cost: row.providerCost, commission: row.providerCommission ?? null, paymentExcess: row.paymentExcess,
      services: row.services, netSale: row.netSale ?? reservationsById.get(row.reservationId)?.netSale,
    });
  }
  // Preserve access to payments for providers or reservations no longer in the live obligations.
  for (const [id, movements] of groups) {
    const { payment } = movements[0];
    const candidate = reservationsById.get(payment.reservationId);
    const reservation = currencyCode(candidate?.currency) === currency ? candidate : undefined;
    rows.push({
      id, reservationId: payment.reservationId, reservationCode: reservation?.reservationCode || 'Sin código', counterpartyId: payment.counterpartyId,
      name: providers.get(payment.counterpartyId) || 'Proveedor sin nombre', date: reservation?.date ?? '',
      excursion: reservation?.packageTitle ?? reservation?.experienceTitle ?? '',
      customer: reservation?.customerName ?? '', pending: null, commission: null, status: 'historical', movements, netSale: reservation?.netSale,
      paid: movements.reduce((total, entry) => total + (entry.reversal ? 0 : entry.payment.amount), 0),
    });
  }
  const order: Record<ProviderPaymentStatus, number> = { ready: 0, waiting: 1, review: 1, settled: 2, historical: 2 };
  return rows.sort((a, b) => order[a.status] - order[b.status]);
}

export function providerPaymentRowVisible(row: ProviderPaymentRow, { providerId, excursion, state, from, to }: {
  providerId?: string; excursion?: string; state?: string; from?: string; to?: string;
}) {
  if ((providerId && row.counterpartyId !== providerId) || (excursion && row.excursion !== excursion)) return false;
  if (!matchesDepartureRange(row.date, from, to)) return false;
  if (state === 'pending') return row.status === 'ready' || row.status === 'waiting' || row.status === 'review';
  if (state === 'paid') return row.paid > 0;
  if (state === 'blocked') return row.status === 'waiting' || row.status === 'review';
  return !state || state === 'all' || row.status === state;
}

export function providerPaymentTotals(rows: readonly ProviderPaymentRow[]) {
  const totals = { payable: 0, paid: 0, waiting: 0, review: 0 };
  for (const row of rows) {
    totals.paid += row.paid;
    if (row.status === 'ready') totals.payable += row.pending ?? 0;
    if (row.status === 'waiting') totals.waiting += 1;
    if (row.status === 'review') totals.review += 1;
  }
  return totals;
}

export function groupProviderPayments(rows: readonly ProviderPaymentRow[]) {
  const groups = new Map<string, ProviderPaymentRow[]>();
  for (const row of rows) {
    const group = groups.get(row.counterpartyId) ?? [];
    group.push(row);
    groups.set(row.counterpartyId, group);
  }
  return Array.from(groups, ([id, items]) => {
    const totals = providerPaymentTotals(items);
    const sales = new Map(items.map(row => [row.reservationId, row.netSale]));
    const netSale = [...sales.values()].reduce<number | null>((sum, value) =>
      sum === null || value == null ? null : sum + value, 0);
    let pending: number | null = null, commission: number | null = null;
    let missingPending = false, missingCommission = false;
    const statuses = new Map<ProviderPaymentStatus, number>();
    for (const row of items) {
      statuses.set(row.status, (statuses.get(row.status) ?? 0) + 1);
      if (row.pending === null) missingPending = true;
      else pending = (pending ?? 0) + row.pending;
      if (row.commission === null) missingCommission = true;
      else commission = (commission ?? 0) + row.commission;
    }
    return { id, name: items[0].name, items, netSale, pending, commission, statuses,
      partial: (commission !== null && missingCommission) || (pending !== null && missingPending),
      ...totals };
  });
}
