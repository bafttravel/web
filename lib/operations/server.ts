import type { Firestore, Query, QueryDocumentSnapshot, QuerySnapshot, Transaction } from 'firebase-admin/firestore';
import { FieldPath } from 'firebase-admin/firestore';
import { adminDb } from '../firebaseAdmin.ts';
import type { BusinessReservation } from './calculations';
import { PROVIDER_RATE_BASIS, type Counterparty, type LedgerEntry, type PaymentRecord, type ReservationOperations, type ReservationOperationsInput, type PackageOperations, type ReservationCatalog } from './types.ts';
import { isHotelSellerAllowed, resolveHotelCommissions } from './hotel-commissions.ts';
import { addonOrigin, commercialPackageId, liveCommercialRates } from './commercial-rates.ts';
import { providerRuleForCurrency } from './provider-terms.ts';
import { addonPartyIds, selectedAddonRates } from './addon-rates.ts';
import { globalCatalog, globalIdFromSource, globalSourceId, type GlobalAddon } from './global-addons.ts';

/** Read every page; never silently cap financial totals at the first 200 records. */
export async function readAll(query: Query, parentCollection?: string): Promise<Array<Record<string, unknown> & { id: string }>> {
  const rows: Array<Record<string, unknown> & { id: string }> = [];
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const page: QuerySnapshot = await (cursor ? query.orderBy(FieldPath.documentId()).startAfter(cursor).limit(400) : query.orderBy(FieldPath.documentId()).limit(400)).get();
    for (const doc of page.docs) {
      if (!parentCollection) rows.push({ ...doc.data(), id: doc.id });
      else {
        const parent = doc.ref.parent.parent;
        if (parent?.parent.path === parentCollection) rows.push({ ...doc.data(), id: doc.id, reservationId: parent.id });
      }
    }
    if (page.size < 400) break;
    cursor = page.docs[page.docs.length - 1];
  }
  return rows;
}
export async function readOperationsData(db: Firestore) {
  const [reservations, counterparties, packages, ledger, excursions, vendors, movementsByPath, globals] = await Promise.all([
    readAll(db.collection('reservas')), readAll(db.collection('counterparties')),
    readAll(db.collection('paquetes').select('titulo', 'visible', 'imagenTarjeta', 'imagenPrincipal', 'imagenPortadaMobile', 'imagenPortada')),
    readAll(db.collection('operationsLedger')), readAll(db.collection('packageOperations')),
    readAll(db.collection('vendors').select('bonusPercent')),
    readAll(db.collectionGroup('payments'), 'reservas'),
    readAll(db.collection('globalAddons')),
  ]);
  const ids = new Set(reservations.map(row => row.id));
  const payments = (movementsByPath as unknown as PaymentRecord[]).filter(row => ids.has(row.reservationId));
  const parties = new Map(counterparties.map((row) => [row.id, row as unknown as Counterparty]));
  const configurations = new Map(excursions.map((row) => [row.id, row as unknown as PackageOperations]));
  for (const row of globals) configurations.set(globalSourceId(row.id), globalCatalog(row as unknown as GlobalAddon));
  const vendorBonuses = new Map(vendors.map(row => [row.id, Number(row.bonusPercent ?? 0)]));
  const movements = ledger as unknown as LedgerEntry[];
  const movementsByReservation = new Map<string, LedgerEntry[]>();
  for (const entry of movements) {
    const entries = movementsByReservation.get(entry.reservationId);
    if (entries) entries.push(entry);
    else movementsByReservation.set(entry.reservationId, [entry]);
  }
  const pricedReservations = (reservations as unknown as BusinessReservation[]).map((reservation) => {
    const id = commercialPackageId(reservation);
    return liveCommercialRates(reservation, movementsByReservation.get(reservation.id) ?? [], { parties, vendorBonuses, excursions: configurations, excursion: id ? configurations.get(id) : undefined });
  });
  return { reservations: pricedReservations, counterparties: [...parties.values()], packages, ledger: movements, payments };
}
const validDocumentId = (value: unknown): value is string => typeof value === 'string' && !!value && !value.includes('/') && value !== '.' && value !== '..';

export async function readAddonConfigs(db: Firestore, tx: Transaction, ids: string[]) {
  const refs = ids.map(id => {
    const globalId = globalIdFromSource(id);
    return globalId ? db.collection('globalAddons').doc(globalId) : db.collection('packageOperations').doc(id);
  });
  const configs = refs.length ? await tx.getAll(...refs) : [];
  const result = new Map<string, PackageOperations>();
  configs.forEach((doc, index) => {
    if (!doc.exists) return;
    const id = ids[index];
    result.set(id, globalIdFromSource(id) ? globalCatalog({ ...doc.data(), id: doc.id } as GlobalAddon) : doc.data() as PackageOperations);
  });
  return result;
}

export async function readCommercialCatalogs(db: Firestore, tx: Transaction, reservations: BusinessReservation[], extraPartyIds: string[] = []) {
  const excursionIds = [...new Set(reservations.flatMap(row => [commercialPackageId(row),
    ...(row.selectedExtras ?? []).map(extra => addonOrigin(extra.source)?.packageId)]).filter(validDocumentId))];
  const excursions = await readAddonConfigs(db, tx, excursionIds);
  const partyIds = [...extraPartyIds, ...reservations.flatMap(row => {
    const id = commercialPackageId(row);
    const local = id ? excursions.get(id) : undefined;
    const operations = row.operations;
    return [operations?.sellerHotelId, operations?.pickupHotelId,
      ...(operations?.providers ?? []).map(p => p.providerId), ...(operations?.addonProviders ?? []).map(p => p.providerId),
      ...(local?.providers ?? []).map(p => p.providerId), ...addonPartyIds(row.selectedExtras ?? [], id, local, excursions)];
  })];
  const vendorIds = [...new Set(reservations.map(row => row.referredBy?.vendorId).filter(validDocumentId))];
  const [parties, vendors] = await Promise.all([
    readCounterparties(db, partyIds.filter(validDocumentId), tx),
    vendorIds.length ? tx.getAll(...vendorIds.map(id => db.collection('vendors').doc(id))) : [],
  ]);
  const vendorBonuses = new Map(vendors.filter(doc => doc.exists).map(doc => [doc.id, Number(doc.data()?.bonusPercent ?? 0)]));
  return (reservation: BusinessReservation) => {
    const id = commercialPackageId(reservation);
    return { parties, vendorBonuses, excursions, excursion: id ? excursions.get(id) : undefined };
  };
}

export async function readCommercialPage(db: Firestore, tx: Transaction, rows: BusinessReservation[]) {
  const groups = new Map<string, LedgerEntry[]>();
  const recipients = new Set<string>();
  for (let start = 0; start < rows.length; start += 30) {
    const ids = rows.slice(start, start + 30).map(row => row.id);
    const ledger = await tx.get(db.collection('operationsLedger').where('reservationId', 'in', ids));
    for (const doc of ledger.docs) {
      const entry = { ...doc.data(), id: doc.id } as LedgerEntry;
      if (entry.kind === 'provider_payment') recipients.add(entry.counterpartyId);
      const group = groups.get(entry.reservationId) ?? [];
      group.push(entry);
      groups.set(entry.reservationId, group);
    }
  }
  const catalogFor = await readCommercialCatalogs(db, tx, rows, [...recipients]);
  return rows.map(stored => {
    const ledger = groups.get(stored.id) ?? [];
    const catalog = catalogFor(stored);
    return { stored, ledger, catalog, current: liveCommercialRates(stored, ledger, catalog) };
  });
}

export async function currentSales<T extends { id: string }>(db: Firestore, rows: T[]): Promise<T[]> {
  if (!rows.length) return [];
  const priced = await db.runTransaction(tx => readCommercialPage(db, tx, rows as unknown as BusinessReservation[]), { readOnly: true });
  return priced.map(({ current }) => current as unknown as T);
}
export async function readCounterparties(db: Firestore, ids: string[], tx?: Transaction) {
  const refs = [...new Set(ids.filter(Boolean))].map((id) => db.collection('counterparties').doc(id));
  const docs = refs.length ? await (tx ? tx.getAll(...refs) : db.getAll(...refs)) : [];
  return new Map(docs.filter((doc) => doc.exists).map((doc) => [doc.id, { ...doc.data(), id: doc.id } as Counterparty]));
}

function activeProviderRules(rules: PackageOperations['providers'], parties: Map<string, Counterparty>) {
  return rules.filter(({ providerId }) => {
    const party = parties.get(providerId);
    return party?.kind === 'provider' && party.active;
  });
}

export async function loadReservationCatalog(db: Firestore, packageId: string, currency?: string): Promise<ReservationCatalog> {
  const config = await db.collection('packageOperations').doc(packageId).get();
  const operations = config.data() as PackageOperations | undefined;
  const rules = operations?.providers ?? [];
  const addonTerms = operations?.addonProviders ?? [];
  const parties = await readCounterparties(db, [...rules, ...addonTerms].map(row => row.providerId));
  const providers = activeProviderRules(rules, parties).map(terms => {
    const rule = providerRuleForCurrency(terms, currency);
    return {
      id: terms.providerId, name: parties.get(terms.providerId)!.name, rule: rule ?? undefined,
      ...(rule?.value === 0 && !operations?.costsComplete ? { zeroCommissionUnconfirmed: true } : {}),
    };
  })
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return { providers, sellerHotelIds: operations?.sellerHotelIds ?? null,
    ...(operations?.hotels?.length && { hotels: operations.hotels }),
    ...(addonTerms.length > 0 && { addonProviders: addonTerms.map(term =>
      ({ ...term, name: parties.get(term.providerId)?.name ?? 'Proveedor por revisar',
        active: parties.get(term.providerId)?.kind === 'provider' && parties.get(term.providerId)?.active === true })) }) };
}

export async function snapshotOperations(
  input: ReservationOperationsInput,
  packageOps?: PackageOperations,
  { allowInactive = [], selectProvider = false, preserveProviders, previousSeller, tx, db = adminDb, currency, webExtras }: {
    webExtras?: BusinessReservation['selectedExtras'];
    currency?: string;
    allowInactive?: string[];
    selectProvider?: boolean;
    preserveProviders?: Pick<ReservationOperations, 'providers' | 'costsComplete'>;
    previousSeller?: Pick<ReservationOperations, 'sellerHotelId' | 'sellerHotelName' | 'commissions'>;
    tx?: Transaction;
    db?: Firestore | null;
  } = {},
): Promise<ReservationOperations> {
  if (!db) throw new Error('Firebase Admin no está configurado');
  const { providerId, ...operationInput } = input;
  const rules = preserveProviders ? [] : packageOps?.providers ?? [];
  const savedSeller = previousSeller?.sellerHotelId === input.sellerHotelId ? previousSeller : undefined;
  const sellerId = savedSeller ? '' : input.sellerHotelId;
  if (sellerId && !isHotelSellerAllowed(packageOps?.sellerHotelIds, sellerId)) {
    throw new Error('El hotel vendedor ya no está confirmado para esta excursión. Elegí otro hotel.');
  }
  const hotelIds = [sellerId, input.pickupType === 'hotel' ? input.pickupHotelId : ''].filter(Boolean);
  const webProviders = addonPartyIds(webExtras ?? [], undefined, packageOps, new Map());
  const parties = await readCounterparties(db, [...hotelIds, ...webProviders, ...rules.map((p) => p.providerId)], tx);
  for (const id of hotelIds) {
    const party = parties.get(id);
    if (!party || party.kind !== 'hotel') throw new Error('El hotel seleccionado ya no está disponible.');
    if (!party.active && !allowInactive.includes(id)) throw new Error(`${party.name} está inactivo`);
  }
  const seller = parties.get(sellerId);
  const pickup = input.pickupType === 'hotel' ? parties.get(input.pickupHotelId) : undefined;
  const available = selectProvider ? activeProviderRules(rules, parties) : rules;
  const providerRules = selectProvider && providerId ? available.filter((row) => row.providerId === providerId) : available;
  if (selectProvider && providerId && !providerRules.length) throw new Error('El proveedor seleccionado no está disponible para esta excursión.');
  if (selectProvider && providerRules.length > 1) throw new Error('Seleccioná un proveedor para esta excursión.');
  const override = packageOps?.hotels.find((p) => p.hotelId === seller?.id);
  const result: ReservationOperations = {
    ...operationInput, version: 1, sellerHotelName: savedSeller?.sellerHotelName ?? seller?.name ?? '', pickupHotelName: pickup?.name ?? '',
    pickupHotelId: pickup?.id ?? '', pickupAddress: pickup?.address || input.pickupAddress,
    commissions: savedSeller ? savedSeller.commissions ?? null : seller ? resolveHotelCommissions(seller.commissions, override) : null,
    providers: preserveProviders?.providers ?? providerRules.map((p) => {
      const party = parties.get(p.providerId);
      if (!party || party.kind !== 'provider') throw new Error('Revisá el proveedor configurado para esta excursión.');
      if (!party.active && !allowInactive.includes(p.providerId)) throw new Error(`${party.name} está inactivo`);
      const rule = providerRuleForCurrency(p, currency);
      return { providerId: p.providerId, rule, name: party.name, rateBasis: PROVIDER_RATE_BASIS, rateSource: 'catalog' as const,
        zeroCostConfirmed: rule?.value === 0 && packageOps?.costsComplete === true };
    }),
    costsComplete: preserveProviders?.costsComplete ?? (Boolean(providerRules.length) && (packageOps?.costsComplete ?? false)),
  };
  if (webExtras?.length) {
    const main = result.providers.length === 1 ? result.providers[0] : undefined;
    const rates = selectedAddonRates(webExtras, undefined, main, packageOps?.addonProviders, undefined, { parties });
    if (rates.length) result.addonProviders = rates;
  }
  return result;
}
