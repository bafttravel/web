import { commissionRuleForMethod, dateKey, providerCostIssueLabels, providerSplit, reservationFinancials, ruleAmount, type BusinessReservation } from './calculations.ts';
import { currencyCode } from './currency.ts';
import { effectiveLedger, providerPaymentsTotal } from './finance.ts';
import { resolveHotelCommissions } from './hotel-commissions.ts';
import { sameProviderRule } from './reservation-provider.ts';
import { commissionRuleSchema, currencySchema } from './schemas.ts';
import type { CommissionRule, Counterparty, HotelCommissions, LedgerEntry, PackageOperations, PaymentRecord, ReservationOperations } from './types';

export type CommercialCatalog = { excursion?: PackageOperations; parties: ReadonlyMap<string, Counterparty> };
type Provider = ReservationOperations['providers'][number];

export function commercialPackageId(reservation: BusinessReservation) {
  return reservation.packageId || reservation.experienceId;
}

export function isHotelSettlement(entry: LedgerEntry) {
  return entry.kind === 'hotel_payment' || entry.kind === 'hotel_receipt' || entry.kind === 'offset';
}

function customProviderRate(provider: Provider) {
  // Older edits don't record their source. A confirmation field signals that the rate was edited on the reservation.
  return provider.rateSource === 'manual' || (provider.rateSource === undefined && provider.zeroCostConfirmed !== undefined);
}

function currentHotelRates(hotelId: string, catalog: CommercialCatalog) {
  const hotel = catalog.parties.get(hotelId);
  const override = catalog.excursion?.hotels?.find((item) => item.hotelId === hotelId);
  if ((hotel?.kind !== 'hotel' || !hotel.commissions) && !override) return null;
  const commissions = resolveHotelCommissions(hotel?.kind === 'hotel' ? hotel.commissions : undefined, override);
  for (const key of ['cash', 'deposit', 'creditCard'] as const) {
    if (!commissionRuleSchema.safeParse(commissions[key]).success) delete commissions[key];
  }
  return Object.keys(commissions).length ? commissions : null;
}

function currentProviderRate(provider: Provider, catalog: CommercialCatalog): Provider | null {
  const party = catalog.parties.get(provider.providerId);
  const configured = catalog.excursion?.providers?.find((item) => item.providerId === provider.providerId);
  const rule = commissionRuleSchema.safeParse(configured?.rule);
  if (party?.kind !== 'provider' || !rule.success) return null;
  return { ...provider, rule: rule.data, rateBasis: 'baft_commission', rateSource: 'catalog',
    zeroCostConfirmed: rule.data.value === 0 && catalog.excursion?.costsComplete === true };
}

export function liveCommercialRates<T extends BusinessReservation>(reservation: T, ledger: LedgerEntry[], catalog: CommercialCatalog): T {
  const operations = reservation.operations;
  if (!operations) return reservation;
  const hotelLocked = ledger.some((entry) => isHotelSettlement(entry) && entry.counterpartyId === operations.sellerHotelId);
  const providersLocked = new Set(ledger.filter((entry) => entry.kind === 'provider_payment').map((entry) => entry.counterpartyId));
  const parts = operations.hotelCommissionParts;
  const rates = operations.sellerHotelId && (!parts?.length || operations.hotelCommissionPartsSource === 'catalog') && !hotelLocked
    ? currentHotelRates(operations.sellerHotelId, catalog) : null;
  const liveParts = rates && withCurrentHotelParts(parts, rates);
  const commissions = rates ?? operations.commissions;
  const providers = (operations.providers ?? []).map((provider) =>
    customProviderRate(provider) || providersLocked.has(provider.providerId) ? provider : currentProviderRate(provider, catalog) ?? provider);
  return { ...reservation, operations: { ...operations, commissions, providers, ...(liveParts ? { hotelCommissionParts: liveParts } : {}) } };
}

function withCurrentHotelParts(parts: ReservationOperations['hotelCommissionParts'], rates: HotelCommissions) {
  if (!parts?.length) return undefined;
  const result = parts.flatMap((part) => {
    const rule = commissionRuleForMethod(rates, part.method);
    return rule ? [{ ...part, rule }] : [];
  });
  return result.length === parts.length ? result : undefined;
}

export function commercialRateOrigins(reservation: BusinessReservation, ledger: LedgerEntry[], catalog: CommercialCatalog) {
  const operations = reservation.operations;
  const seller = operations?.sellerHotelId;
  const hotel = !seller ? undefined : ledger.some((entry) => isHotelSettlement(entry) && entry.counterpartyId === seller) ? 'Condición guardada para la liquidación'
    : operations.hotelCommissionParts?.length && operations.hotelCommissionPartsSource !== 'catalog' ? 'Condición particular de la reserva'
      : currentHotelRates(seller, catalog) ? 'Catálogo vigente: condición de la excursión o del hotel, según el medio'
        : 'Condición guardada; no se encontró una vigente';
  const providers = new Map((operations?.providers ?? []).map((provider) => [provider.providerId,
    ledger.some((entry) => entry.kind === 'provider_payment' && entry.counterpartyId === provider.providerId) ? 'Tarifa guardada para la liquidación'
      : customProviderRate(provider) ? 'Tarifa particular o guardada sin origen confirmado'
        : currentProviderRate(provider, catalog) ? 'Tarifa vigente de la excursión' : 'Tarifa guardada; no se encontró una vigente',
  ]));
  return { hotel, providers };
}

export function settlementRateFields(stored: BusinessReservation, reservation: BusinessReservation, kind: LedgerEntry['kind'], counterpartyIds: string[]) {
  if (kind === 'provider_payment') {
    const applied = new Map(reservation.operations?.providers?.map((provider) => [provider.providerId, provider]));
    return { 'operations.providers': stored.operations?.providers?.map((provider) =>
      counterpartyIds.includes(provider.providerId) ? applied.get(provider.providerId) ?? provider : provider) ?? [] };
  }
  if (kind === 'hotel_payment' || kind === 'hotel_receipt' || kind === 'offset') {
    const operations = reservation.operations;
    if (operations?.sellerHotelId && counterpartyIds.includes(operations.sellerHotelId)) {
      return { 'operations.commissions': operations.commissions ?? null,
        ...(operations.hotelCommissionParts?.length ? { 'operations.hotelCommissionParts': operations.hotelCommissionParts } : {}),
      };
    }
  }
  return {};
}

function sameRule(a?: CommissionRule, b?: CommissionRule) {
  return b ? sameProviderRule(a, b) : !a;
}

function sameHotelRates(a: HotelCommissions | null, b: HotelCommissions) {
  return (['cash', 'transfer', 'card'] as const).every((method) =>
    sameRule(a ? commissionRuleForMethod(a, method) : undefined, commissionRuleForMethod(b, method)));
}

type RateAmounts = { amount: number | null; paid: number | null; payable: number | null; receivable?: number; excess?: number; receiptExcess?: number; received?: number };
export type HistoricalRateRow = {
  id: string; reservationId: string; code: string; excursion: string; date: string; currency: string; party: string;
  review?: string; before?: RateAmounts; after?: RateAmounts;
  baftCommission?: number;
};

export const historicalRateScopes = ['providers', 'hotels', 'all'] as const;
export type HistoricalRateScope = typeof historicalRateScopes[number];

export function planHistoricalRates(
  reservation: BusinessReservation, payments: PaymentRecord[], ledger: LedgerEntry[], catalog: CommercialCatalog, replaceCustom: boolean,
  scope: HistoricalRateScope = 'all',
) {
  const operations = reservation.operations;
  const currency = currencyCode(reservation.currency);
  const active = effectiveLedger(ledger);
  const beforeFinance = reservationFinancials(reservation, payments, ledger);
  const common = {
    reservationId: reservation.id, code: reservation.reservationCode || 'Sin código',
    excursion: reservation.packageTitle || reservation.experienceTitle || 'Sin excursión',
    date: dateKey(reservation.date), currency,
  };
  const rows: HistoricalRateRow[] = [];
  const review = (key: string, party: string, message: string) => rows.push({ ...common, id: `${reservation.id}:${key}`, party, review: message });
  const beforeHotel = (f: typeof beforeFinance): RateAmounts => ({
    amount: f.commissionComplete ? f.hotelCommission : null, paid: f.hotelPaidInMoney, received: f.hotelReceivedInMoney,
    payable: f.hotelPaymentProvisional ? null : f.hotelPayable,
    ...(f.hotelReceiptReview ? {} : { receivable: f.hotelReceivable, receiptExcess: f.hotelReceiptExcess }),
    ...(f.hotelPaymentProvisional ? {} : { excess: f.hotelPaymentExcess }),
  });
  const providerAmounts = (cost: number | null, paid: number): RateAmounts => ({
    amount: cost, paid, payable: cost === null ? null : Math.max(0, cost - paid), ...(cost === null ? {} : { excess: Math.max(0, paid - cost) }),
  });
  const needsProvider = scope !== 'hotels' && (reservation.status !== 'cancelled' || beforeFinance.serviceExecuted);
  const needsHotel = scope !== 'providers' && (operations?.sellerHotelId || ledger.some(isHotelSettlement));
  if (!currencySchema.safeParse(currency).success) {
    if (needsProvider || needsHotel) review('currency', 'Reserva', 'Moneda de reserva inválida o ausente.');
    return { rows, operations: undefined };
  }
  if (needsProvider && !operations?.providers?.length) review('providers', 'Proveedor', 'No hay un proveedor asignado a la reserva.');
  if (needsHotel && !operations?.sellerHotelId && active.some(isHotelSettlement)) review('hotel', 'Hotel', 'Hay movimientos de hotel sin un hotel vendedor asignado.');
  if (!operations) return { rows, operations: undefined };

  let next: ReservationOperations = { ...operations };
  let changed = false;
  const hotelId = operations.sellerHotelId;
  if (needsHotel && hotelId && reservation.status !== 'cancelled') {
    const name = catalog.parties.get(hotelId)?.name || operations.sellerHotelName || 'Hotel sin nombre';
    const rates = currentHotelRates(hotelId, catalog);
    const wrongMovements = active.some((entry) => isHotelSettlement(entry) &&
      (entry.counterpartyId !== hotelId || currencyCode(entry.currency) !== currency));
    if (!rates || wrongMovements) {
      review('hotel', name, wrongMovements ? 'Hay movimientos con otra moneda u otro hotel.' : 'No se encontró una comisión vigente.');
    } else {
      const parts = operations.hotelCommissionParts;
      const ratedParts = withCurrentHotelParts(parts, rates);
      const changesParts = !!parts?.some(({ method, rule }) => !sameRule(rule, commissionRuleForMethod(rates, method)));
      const customParts = parts?.length && operations.hotelCommissionPartsSource !== 'catalog';
      if (customParts && !replaceCustom) {
        if (changesParts) review('hotel', name, 'Comisión particular conservada.');
      } else if (!sameHotelRates(operations.commissions, rates) || changesParts || !beforeFinance.commissionComplete || customParts) {
        const candidate = { ...next, commissions: rates };
        if (ratedParts) {
          candidate.hotelCommissionParts = ratedParts;
          candidate.hotelCommissionPartsSource = 'catalog';
        }
        const after = reservationFinancials({ ...reservation, operations: candidate }, payments, ledger);
        if ((parts?.length && !ratedParts) || !after.commissionComplete ||
          !Number.isSafeInteger(after.hotelCommission) || (after.collectedByHotel > 0 && after.hotelReceiptReview)) {
          review('hotel', name, 'Revisá el medio, la moneda o los movimientos para calcular la comisión vigente.');
        } else {
          rows.push({ ...common, id: `${reservation.id}:hotel`, party: name, before: beforeHotel(beforeFinance), after: beforeHotel(after) });
          next = candidate;
          changed = true;
        }
      }
    }
  }
  if (needsProvider) {
    for (const entry of active.filter((entry) => entry.kind === 'provider_payment')) {
      if (operations.providers?.some((provider) => provider.providerId === entry.counterpartyId) ||
        rows.some((row) => row.id === `${reservation.id}:unassigned:${entry.counterpartyId}`)) continue;
      review(`unassigned:${entry.counterpartyId}`, catalog.parties.get(entry.counterpartyId)?.name || 'Proveedor', 'Hay pagos a un proveedor que no está asignado a la reserva.');
    }
    if (operations.providers?.length > 1) {
      review('providers', 'Proveedores', providerCostIssueLabels.multiple);
    } else if (operations.providers?.length === 1) {
      const [provider] = operations.providers;
      const id = provider.providerId;
      const name = catalog.parties.get(id)?.name || provider.name || 'Proveedor sin nombre';
      const current = currentProviderRate(provider, catalog);
      const { amount, commission, issue } = providerSplit(current?.rule, beforeFinance.base, reservation.people, currency);
      if (current?.rule.value === 0 && !current.zeroCostConfirmed) {
        review(id, name, providerCostIssueLabels.unconfirmed);
      } else if (!current || !beforeFinance.moneyComplete || amount === null ||
        active.some((entry) => entry.kind === 'provider_payment' && (entry.counterpartyId !== id || currencyCode(entry.currency) !== currency))) {
        review(id, name, issue === 'excessive' ? providerCostIssueLabels.excessive : 'No hay comisión vigente válida o hay una moneda o un movimiento por revisar.');
      } else if (!provider.rateBasis || customProviderRate(provider) || !sameProviderRule(provider.rule, current.rule) || beforeFinance.providerCostIssue) {
        // Older snapshots recorded the rule as the provider's cost, even if its numeric value hasn't changed.
        const previous = provider.rateBasis ? beforeFinance.providers[0].amount
          : ruleAmount(provider.rule, beforeFinance.base, reservation.people, currency);
        const paid = providerPaymentsTotal(active, reservation.id, id, currency);
        rows.push({ ...common, id: `${reservation.id}:${id}`, party: name, baftCommission: commission,
          before: providerAmounts(previous, paid), after: providerAmounts(amount, paid),
        });
        next.providers = [current];
        changed = true;
      }
    }
  }
  return { rows, operations: changed ? next : undefined };
}

export type HistoricalRateBatch = { ids: string[]; revision: string };
export type HistoricalRatePreview = { rows: HistoricalRateRow[]; batch: HistoricalRateBatch | null; cursor: string | null; scanned: number };
