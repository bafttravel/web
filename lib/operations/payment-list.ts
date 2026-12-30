import { createPaymentSearch } from '../admin/payment-search.ts';
import { adminCreationTime } from '../admin/dates.ts';
import { paymentReservationInfo, paymentReservationLabel, type PaymentReservationInfo, type PaymentView } from '../admin/payments.ts';
import { currencyCode } from './currency.ts';
import { buildBaftravelLiquidation, buildFinancialDashboard, liquidationFilters, matchesLiquidationFilters, paymentCalculations, sortFinanceRecordsByCreation, type LiquidationReservation } from './finance.ts';
import { buildHotelAccounts, hotelAccountFilters, hotelAccountMatchesFilter, hotelReservationsWithoutCurrency, parseHotelAccountFilter } from './hotel-accounts.ts';
import { buildProviderPaymentRows, groupProviderPayments, providerPaymentRowVisible, providerPaymentStatusLabels } from './provider-payments.ts';
import type { ReportData } from './reports';
import type { LedgerEntry } from './types';

export function paymentCurrencyData(data: ReportData, currency: string, includeMissing = true, calculations = paymentCalculations(data)) {
  const { obligations, balances, totals, currencyIssues, netSales } = buildFinancialDashboard(data, currency, calculations, false);
  const baftravelLiquidation = buildBaftravelLiquidation(data, currency, calculations);
  const extras = new Map(baftravelLiquidation.reservations.map(row => [row.reservationId, row.extras]));
  const images = new Map(data.packages.map(pkg => [pkg.id,
    [pkg.imagenTarjeta, pkg.imagenPrincipal, pkg.imagenPortadaMobile, pkg.imagenPortada]
      .find((url): url is string => typeof url === 'string' && /^(https:\/\/|\/[^/])/.test(url))]));
  const reservations = data.reservations.filter(r => currencyCode(r.currency) === currency).map(r => ({
    ...paymentReservationInfo(r, extras.get(r.id)),
    id: r.id, name: paymentReservationLabel(r), hotelId: r.operations?.sellerHotelId ?? '', netSale: netSales.get(r.id),
    reservationCode: r.reservationCode, created: adminCreationTime(r.createdAt), date: r.date, packageTitle: r.packageTitle, experienceTitle: r.experienceTitle,
    customerName: r.customerName, currency: r.currency, image: images.get(r.packageId || r.experienceId || ''),
  }));
  const kinds = new Set<LedgerEntry['kind']>(['hotel_payment', 'hotel_receipt', 'provider_payment', 'vendor_payment', 'offset']);
  const entries = sortFinanceRecordsByCreation(data.ledger.filter(entry => currencyCode(entry.currency) === currency));
  const ids = new Set(entries.filter(e => kinds.has(e.kind)).map(e => e.id));
  return {
    obligations, balances, totals, currencyIssues, currency, reservations,
    ledger: entries.filter(e => kinds.has(e.kind) || e.kind === 'reversal' && ids.has(e.reversalOf)),
    counterparties: data.counterparties.map(({ id, name, kind, paymentAlias, image }) => ({
      id, name, kind, ...(kind === 'hotel' && { paymentAlias }),
      ...(typeof image === 'string' && /^(https:\/\/|\/[^/])/.test(image) && { image }),
    })),
    hotelCurrencyReview: includeMissing ? hotelReservationsWithoutCurrency(data.reservations) : [],
    baftravelLiquidation,
  };
}

export function paymentClientData({ baftravelLiquidation, ...data }: ReturnType<typeof paymentCurrencyData>) {
  const reservations = baftravelLiquidation.reservations.map(({ email: _email, phone: _phone, ...row }) => row);
  return { ...data, baftravelLiquidation: { reservations } };
}
export type FinanceData = ReturnType<typeof paymentClientData>;
export type PaymentFilters = {
  extras?: string[];
  view: PaymentView; grouped: boolean; party: string; vendor: string; excursion: string; from: string; to: string; query: string;
};

export function paymentIndex(data: Omit<FinanceData, 'baftravelLiquidation'>, includeProviders: boolean) {
  const reservationInfo = new Map<string, PaymentReservationInfo>(data.reservations.map(row => [row.id, row]));
  for (const row of data.hotelCurrencyReview) reservationInfo.set(row.reservationId, row);
  const providers = includeProviders
    ? buildProviderPaymentRows(data.obligations, data.ledger, data.reservations, data.counterparties, data.currency) : [];
  return { reservationInfo, providers };
}

// A scope always belongs to one currency, including its groups, search index and settlement targets.
export function paymentScope<T extends LiquidationReservation>(
  data: Omit<FinanceData, 'baftravelLiquidation'> & { baftravelLiquidation: { reservations: T[] } },
  { view, grouped, party, vendor, excursion, from, to, query, extras = [] }: PaymentFilters,
  index = paymentIndex(data, view === 'proveedores'),
) {
  const { reservationInfo, providers } = index;
  const selected = new Set(extras);
  const matchesExtras = ({ reservationId, services }: { reservationId: string; services?: FinanceData['obligations'][number]['services'] }) => {
    if (!selected.size) return true;
    if (services?.length && !selected.has('with') && !selected.has('without')) {
      return services.some(item => (item.addon ? [item.label] : item.includedExtras ?? []).some(label =>
        selected.has(`name:${label.trim().replace(/\s+/g, ' ')}`)));
    }
    const names = reservationInfo.get(reservationId)?.extraNames ?? [];
    return names.length ? selected.has('with') || names.some(name => selected.has(`name:${name}`)) : selected.has('without');
  };
  const search = createPaymentSearch(query, data.currency, reservationInfo);
  const candidates = providers.filter(row => matchesExtras(row) && providerPaymentRowVisible(row, { providerId: party, excursion, from, to }) && (!search || search.provider(row)));
  const obligations = selected.size ? data.obligations.filter(matchesExtras) : data.obligations;
  const review = selected.size ? data.hotelCurrencyReview.filter(matchesExtras) : data.hotelCurrencyReview;
  const accounts = (byReservation: boolean) => view === 'cuentas-hoteles'
    ? buildHotelAccounts(data.counterparties, obligations, review, { hotelId: party, excursion, from, to, byReservation })
      .filter(account => account.reservations.length || account.missingCurrency.length) : [];
  const hotels = accounts(false);
  const matchingHotels = (grouped ? hotels : accounts(true)).filter(account => !search || search.hotelAccount(account));
  const sales = view === 'liquidaciones' ? data.baftravelLiquidation.reservations.filter(row =>
    matchesExtras(row) && matchesLiquidationFilters(row, { hotel: party, vendor, excursion, from, to, state: 'all' }) && (!search || search.liquidation(row))) : [];
  const filter = (state: string) => {
    const rows = candidates.filter(row => providerPaymentRowVisible(row, { state }));
    const hotelRows = matchingHotels.filter(account => hotelAccountMatchesFilter(account, parseHotelAccountFilter(state)));
    const liquidations = sales.filter(row => matchesLiquidationFilters(row, { hotel: '', vendor: '', excursion: '', from: '', to: '', state }));
    const count = view === 'proveedores' ? grouped ? new Set(rows.map(row => row.counterpartyId)).size : rows.length
      : view === 'cuentas-hoteles' ? hotelRows.length : liquidations.length;
    return { rows, hotelRows, liquidations, count };
  };
  return { data, reservationInfo, providers, hotels, matchesExtras, filter, visible(state: string) {
    const result = filter(state);
    return { ...result, groups: grouped && view === 'proveedores' ? groupProviderPayments(result.rows) : undefined };
  } };
}

export const providerFilters = { all: 'Todos', ...providerPaymentStatusLabels, paid: 'Con pagos vigentes', blocked: 'Sin realizar o por revisar' };
export function paymentStates(view: PaymentView, scopes: Array<{ filter: (state: string) => { count: number } }>) {
  const labels = view === 'proveedores' ? providerFilters : view === 'liquidaciones' ? liquidationFilters : hotelAccountFilters;
  return Object.entries(labels).map(([id, label]) => ({
    id, label, count: scopes.reduce((sum, scope) => sum + scope.filter(id).count, 0),
  })).filter(({ id, count }) => id === 'all' || count > 0).sort((a, b) => Number(b.id === 'all') - Number(a.id === 'all'));
}
