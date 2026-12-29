import { commissionRuleForMethod, type BusinessReservation } from './calculations.ts';
import { currencyCode } from './currency.ts';
import { effectiveLedger } from './finance.ts';
import { resolveHotelCommissions } from './hotel-commissions.ts';
import { commissionRuleSchema } from './schemas.ts';
import { providerRuleForCurrency } from './provider-terms.ts';
import { EMPTY_RESERVATION_OPERATIONS, PROVIDER_RATE_BASIS, type Counterparty, type LedgerEntry, type PackageOperations, type ReservationOperations } from './types.ts';

export type CommercialCatalog = { excursion?: PackageOperations; parties: ReadonlyMap<string, Counterparty>; vendorBonuses?: ReadonlyMap<string, number>;
  excursions?: ReadonlyMap<string, PackageOperations> };

export function addonOrigin(source?: string | null) {
  const match = /^(?:pkg|catalog):([\w-]{1,128}):(.+)$/.exec(source ?? '');
  return match ? { packageId: match[1], addonId: match[2] } : null;
}

const normalizeTitle = (title?: string) => title?.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');

function currentAddons(row: BusinessReservation, catalog: CommercialCatalog): NonNullable<ReservationOperations['addonProviders']> {
  return (row.selectedExtras ?? []).flatMap((extra, index) => {
    const origin = addonOrigin(extra.source);
    const config = origin && origin.packageId !== commercialPackageId(row) ? catalog.excursions?.get(origin.packageId) : catalog.excursion;
    const terms = config?.addonProviders ?? [];
    const id = origin?.addonId ?? (extra.source?.startsWith('packageAddon:') ? extra.source.slice(13) : undefined);
    // Older manual reservations stored only the title. Never match a different explicit ID by title.
    const title = normalizeTitle(extra.label);
    const matches = terms.filter(term => id ? term.addonId === id :
      (!extra.source || extra.source === 'manualExtra') && title &&
        [term.title, ...term.aliases ?? []].some(label => normalizeTitle(label) === title));
    if (matches.length !== 1) return [];
    const { providerId, addonId, percent } = matches[0];
    const party = catalog.parties.get(providerId);
    return [{ index, addonId, providerId, percent, name: party?.name || 'Proveedor sin nombre',
      label: extra.label || matches[0].title || 'Adicional',
      ...(party?.kind !== 'provider' || !party.active ? { unavailable: true } : {}) }];
  });
}

export function commercialPackageId(reservation: BusinessReservation) {
  return reservation.packageId || reservation.experienceId;
}

export function isHotelSettlement(entry: LedgerEntry) {
  return entry.kind === 'hotel_payment' || entry.kind === 'hotel_receipt' || entry.kind === 'offset';
}

function currentHotelRates(hotelId: string, catalog: CommercialCatalog) {
  const hotel = catalog.parties.get(hotelId);
  if (hotel?.kind !== 'hotel') return null;
  const override = catalog.excursion?.hotels?.find((item) => item.hotelId === hotelId);
  const rates = resolveHotelCommissions(hotel.commissions, override);
  for (const key of ['cash', 'deposit', 'creditCard'] as const) {
    if (rates[key] !== undefined && !commissionRuleSchema.safeParse(rates[key]).success) {
      // Do not let a malformed explicit card rate fall back to the deposit rate.
      if (key === 'creditCard') rates.creditCard = null;
      else delete rates[key];
    }
  }
  return Object.keys(rates).length ? rates : null;
}

function currentProviders(reservation: BusinessReservation, ledger: LedgerEntry[], { excursion, parties }: CommercialCatalog, addonIds: Set<string>): ReservationOperations['providers'] {
  const previous = reservation.operations?.providers ?? [];
  const configured = new Map(excursion?.providers?.map(terms => [terms.providerId, terms]));
  const payments = effectiveLedger(ledger).filter((entry) => entry.reservationId === reservation.id && entry.kind === 'provider_payment' &&
    (!addonIds.has(entry.counterpartyId) || currencyCode(entry.currency) !== currencyCode(reservation.currency)));
  const paidIds = new Set(payments.map((entry) => entry.counterpartyId));
  const selected = previous.length === 1 && configured.has(previous[0].providerId) ? previous[0].providerId : null;
  // Alternatives are not cumulative costs. Keep an explicit selection while it is available.
  let ids = selected ? [selected] : Array.isArray(excursion?.providers) ? [...configured.keys()] : previous.map(p => p.providerId);
  const conflict = payments.some(entry => !ids.includes(entry.counterpartyId) || currencyCode(entry.currency) !== currencyCode(reservation.currency));
  if (conflict) ids = [...new Set([...previous.map(p => p.providerId), ...paidIds])];
  return ids.map(providerId => {
    const party = parties.get(providerId);
    const valid = party?.kind === 'provider' && party.active;
    const rule = valid ? providerRuleForCurrency(configured.get(providerId), reservation.currency ?? '') : null;
    return {
      providerId, name: party?.name || previous.find(p => p.providerId === providerId)?.name || 'Proveedor sin nombre',
      rule, rateBasis: PROVIDER_RATE_BASIS, rateSource: 'catalog',
      zeroCostConfirmed: rule?.value === 0 && excursion?.costsComplete === true,
      ...(conflict ? { needsReconciliation: true } : {}),
    };
  });
}

/** Same projection for financial reads, payment validation and durable synchronization. */
export function liveCommercialRates<T extends BusinessReservation>(reservation: T, ledger: LedgerEntry[], catalog: CommercialCatalog): T {
  if (reservation.referredBy?.vendorId && catalog.vendorBonuses) {
    const bonus = catalog.vendorBonuses.get(reservation.referredBy.vendorId);
    reservation = { ...reservation, vendorBonusPercent: bonus ?? 0, vendorUnavailable: bonus === undefined };
  }
  const addonProviders = currentAddons(reservation, catalog);
  const providers = currentProviders(reservation, ledger, catalog, new Set(addonProviders.map(item => item.providerId)));
  if (!reservation.operations && !providers.length && !addonProviders.length) return reservation;
  const previous: ReservationOperations = reservation.operations ?? {
    ...EMPTY_RESERVATION_OPERATIONS, channel: reservation.createdByAdmin ? 'front' : 'web',
    version: 1, sellerHotelName: '', pickupHotelName: '', providers: [], costsComplete: false, commissions: null,
  };
  const seller = catalog.parties.get(previous.sellerHotelId);
  const pickup = catalog.parties.get(previous.pickupHotelId);
  const commissions = previous.sellerHotelId ? currentHotelRates(previous.sellerHotelId, catalog) : null;
  const operations: ReservationOperations = {
    ...previous, commissions, providers, costsComplete: !!providers.length && catalog.excursion?.costsComplete === true,
    sellerHotelName: previous.sellerHotelId ? seller?.name ?? previous.sellerHotelName ?? '' : '',
    pickupHotelName: previous.pickupHotelId ? pickup?.name ?? previous.pickupHotelName ?? '' : '',
  };
  // The pickup address, method and shares are sale-specific, unlike the tariff.
  if (addonProviders.length) operations.addonProviders = addonProviders;
  else delete operations.addonProviders;
  if (previous.sellerHotelId && previous.hotelCommissionParts?.length) {
    operations.hotelCommissionParts = previous.hotelCommissionParts.map(({ method, share }) => ({
      method, share, rule: commissionRuleForMethod(commissions ?? {}, method) ?? null,
    }));
    operations.hotelCommissionPartsSource = 'catalog';
  } else {
    delete operations.hotelCommissionParts;
    delete operations.hotelCommissionPartsSource;
  }
  return { ...reservation, operations };
}

export function commercialRateOrigins({ operations }: BusinessReservation) {
  const hotel = operations?.sellerHotelId ? 'Catálogo vigente de la excursión y del hotel' : undefined;
  const providers = new Map((operations?.providers ?? []).map(provider => [provider.providerId,
    provider.needsReconciliation ? 'Pago por conciliar' : provider.rule ? 'Tarifa vigente de la excursión' : 'Sin tarifa vigente',
  ]));
  return { hotel, providers };
}
