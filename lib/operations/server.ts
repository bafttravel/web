import type { Firestore, Query, QueryDocumentSnapshot, QuerySnapshot, Transaction } from 'firebase-admin/firestore';
import { FieldPath } from 'firebase-admin/firestore';
import { adminDb } from '../firebaseAdmin.ts';
import type { BusinessReservation } from './calculations';
import type { Counterparty, LedgerEntry, PaymentRecord, ReservationOperations, ReservationOperationsInput, PackageOperations } from './types';

/** Read every page; never silently cap financial totals at the first 200 records. */
export async function readAll(query: Query): Promise<Array<Record<string, unknown> & { id: string }>> {
  const rows: Array<Record<string, unknown> & { id: string }> = [];
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const page: QuerySnapshot = await (cursor ? query.orderBy(FieldPath.documentId()).startAfter(cursor).limit(400) : query.orderBy(FieldPath.documentId()).limit(400)).get();
    rows.push(...page.docs.map((d) => ({ ...d.data(), id: d.id })));
    if (page.size < 400) break;
    cursor = page.docs[page.docs.length - 1];
  }
  return rows;
}
export async function readOperationsData(db: Firestore) {
  const [reservations, counterparties, packages, ledger] = await Promise.all([
    readAll(db.collection('reservas')), readAll(db.collection('counterparties')),
    readAll(db.collection('paquetes')), readAll(db.collection('operationsLedger')),
  ]);
  const payments: PaymentRecord[] = [];
  // Bounded parallelism; query only existing reservation payment subcollections.
  for (let start = 0; start < reservations.length; start += 20) {
    const pages = await Promise.all(reservations.slice(start, start + 20).map(async (r) => {
      const rows = await readAll(db.collection('reservas').doc(r.id).collection('payments'));
      return rows.map((p) => ({ ...p, reservationId: r.id })) as unknown as PaymentRecord[];
    }));
    payments.push(...pages.flat());
  }
  return { reservations: reservations as unknown as BusinessReservation[], counterparties: counterparties as unknown as Counterparty[], packages, ledger: ledger as unknown as LedgerEntry[], payments };
}
async function readCounterparties(db: Firestore, ids: string[], tx?: Transaction) {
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

export async function listReservationProviders(db: Firestore, packageId: string) {
  const config = await db.collection('packageOperations').doc(packageId).get();
  const rules = (config.data() as PackageOperations | undefined)?.providers ?? [];
  const parties = await readCounterparties(db, rules.map((row) => row.providerId));
  return activeProviderRules(rules, parties).map(({ providerId, rule }) => ({ id: providerId, name: parties.get(providerId)!.name, rule }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

export async function snapshotOperations(
  input: ReservationOperationsInput,
  packageOps?: PackageOperations,
  { allowInactive = [], selectProvider = false, preserveProviders, tx, db = adminDb }: {
    allowInactive?: string[];
    selectProvider?: boolean;
    preserveProviders?: Pick<ReservationOperations, 'providers' | 'costsComplete'>;
    tx?: Transaction;
    db?: Firestore | null;
  } = {},
): Promise<ReservationOperations> {
  if (!db) throw new Error('Firebase Admin no está configurado');
  const { providerId, ...operationInput } = input;
  const rules = preserveProviders ? [] : packageOps?.providers ?? [];
  const hotelIds = [input.sellerHotelId, input.pickupType === 'hotel' ? input.pickupHotelId : ''].filter(Boolean);
  const parties = await readCounterparties(db, [...hotelIds, ...rules.map((p) => p.providerId)], tx);
  for (const id of hotelIds) {
    const party = parties.get(id);
    if (!party || party.kind !== 'hotel') throw new Error('El hotel seleccionado ya no está disponible.');
    if (!party.active && !allowInactive.includes(id)) throw new Error(`${party.name} está inactivo`);
  }
  const seller = parties.get(input.sellerHotelId);
  const pickup = input.pickupType === 'hotel' ? parties.get(input.pickupHotelId) : undefined;
  const available = selectProvider ? activeProviderRules(rules, parties) : rules;
  const providerRules = selectProvider && providerId ? available.filter((row) => row.providerId === providerId) : available;
  if (selectProvider && providerId && !providerRules.length) throw new Error('El proveedor seleccionado no está disponible para esta excursión.');
  if (selectProvider && providerRules.length > 1) throw new Error('Seleccioná un proveedor para esta excursión.');
  const override = packageOps?.hotels.find((p) => p.hotelId === seller?.id);
  const hotelRates = seller?.commissions;
  const cash = override?.cash ?? hotelRates?.cash;
  const deposit = override?.deposit !== undefined && override.deposit !== null ? override.deposit : override?.bank ?? hotelRates?.deposit ?? hotelRates?.bank;
  const creditCard = override?.creditCard !== undefined && override.creditCard !== null ? override.creditCard : override?.bank ?? hotelRates?.creditCard ?? hotelRates?.bank ?? hotelRates?.deposit;
  return {
    ...operationInput, version: 1, sellerHotelName: seller?.name ?? '', pickupHotelName: pickup?.name ?? '',
    pickupHotelId: pickup?.id ?? '', pickupAddress: pickup?.address || input.pickupAddress,
    commissions: seller ? {
      ...(cash ? { cash } : {}),
      ...(deposit ? { deposit } : {}),
      ...(creditCard ? { creditCard } : {}),
    } : null,
    providers: preserveProviders?.providers ?? providerRules.map((p) => {
      const party = parties.get(p.providerId);
      if (!party || party.kind !== 'provider') throw new Error('Revisá el proveedor configurado para esta excursión.');
      if (!party.active && !allowInactive.includes(p.providerId)) throw new Error(`${party.name} está inactivo`);
      return { ...p, name: party.name };
    }),
    costsComplete: preserveProviders?.costsComplete ?? (Boolean(providerRules.length) && (packageOps?.costsComplete ?? false)),
  };
}
