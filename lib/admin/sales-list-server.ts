import { FieldPath, type Firestore, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import { reservationBusinessStatus } from '../reservas/business-status.ts';
import { formatReservationExtras } from '../reservas/customer-extras.ts';
import { computeVentaFinance, type VentaFinance } from '../sales/finance.ts';
import { reservationPaymentsAt } from '../sales/reservation-payments-server.ts';
import { adminCreationTime, dateOnly, matchesDepartureRange } from './dates.ts';
import { commercialSalesStatuses, defaultSalesSort, isRealizedSale, orderSalesStatus, reservationSalesChannel, salesSortFields, salesStatuses, salesViews, type SalesCounts, type SalesReservation, type SalesSort, type SalesView } from './sales-page.ts';
import { createSalesSearch } from './sales-match.ts';
import { workspaceOrder, workspaceReservation, type SalesRow } from './sales-workspace.ts';
import { matchesSalesExtras, normalizeSalesReservationCode, salesExtrasFilters, salesReservationCodeQuery, salesReservationCodeValues } from './sales-search.ts';

const sortSchema = z.object({ sort: z.enum(salesSortFields), direction: z.enum(['asc', 'desc']) });
const cursorSchema = sortSchema.extend({
  collection: z.enum(['reservas', 'orders']),
  id: z.string().min(1).max(1500).regex(/^[^/]+$/),
  createdAt: z.number().nullable(),
  value: z.union([z.string(), z.number()]).nullable(),
});
type Cursor = z.infer<typeof cursorSchema>;
type Entry = Cursor & { doc: QueryDocumentSnapshot; finance?: VentaFinance; view: Exclude<SalesView, 'all'> };
const batchSize = 24;
const collator = new Intl.Collator('es-AR', { numeric: true, sensitivity: 'base' });

function entry(collection: Cursor['collection'], doc: QueryDocumentSnapshot, sort: SalesSort): Entry {
  const createdAt = adminCreationTime(doc.get('createdAt')) ?? null;
  return { ...sort, collection, doc, id: doc.id, createdAt, value: createdAt, view: 'active' };
}

function sortValue(item: Entry, row: Reservation | Order, total: number | null) {
  const order = 'items' in row;
  switch (item.sort) {
    case 'createdAt': return item.createdAt;
    case 'customer': return (order ? row.customer?.name : row.customerName)?.trim() || null;
    case 'package': return (order ? row.items?.[0]?.packageTitle : row.packageTitle || row.experienceTitle)?.trim() || null;
    case 'code': return order ? null : String(row.reservationCode ?? '').trim() || null;
    case 'amount': return Number.isSafeInteger(total) ? total : null;
    case 'date': {
      const date = order ? row.items?.[0]?.date : row.date;
      return dateOnly(date) ? date : null;
    }
  }
}

// Missing data stays last in either direction. The cursor uses the same tie-breakers as the list.
function compareSales(a: Cursor, b: Cursor) {
  if ((a.value === null) !== (b.value === null)) return a.value === null ? 1 : -1;
  const order = typeof a.value === 'number' && typeof b.value === 'number' ? a.value - b.value
    : collator.compare(String(a.value), String(b.value));
  return (a.direction === 'asc' ? order : -order) ||
    (b.createdAt ?? Number.MIN_SAFE_INTEGER) - (a.createdAt ?? Number.MIN_SAFE_INTEGER) ||
    Buffer.compare(Buffer.from(b.id), Buffer.from(a.id)) ||
    (a.collection === b.collection ? 0 : a.collection === 'reservas' ? -1 : 1);
}

function financeFromPayments(doc: QueryDocumentSnapshot, payments: QueryDocumentSnapshot[]) {
  const data = doc.data() as Parameters<typeof computeVentaFinance>[0];
  return computeVentaFinance(data, payments.map((payment) => payment.data()) as Parameters<typeof computeVentaFinance>[1]);
}

export async function saleFinance(doc: QueryDocumentSnapshot) {
  return financeFromPayments(doc, (await reservationPaymentsAt(doc)).docs);
}

// For consecutive reservation IDs, fetch the batch's movements at the same read time.
// The last reservation's children sort after the upper bound, so read them separately.
async function batchPayments(db: Firestore, docs: QueryDocumentSnapshot[]) {
  const first = docs[0];
  const last = docs[docs.length - 1];
  const query = db.collectionGroup('payments').orderBy(FieldPath.documentId())
    .startAfter(first.ref).endBefore(last.ref)
    .select('amount', 'currency', 'status', 'method', 'movementType', 'includedInTotal', 'correctedBy');
  const [payments, tail] = await Promise.all([
    db.runTransaction(tx => tx.get(query), { readOnly: true, readTime: first.readTime }),
    reservationPaymentsAt(last),
  ]);
  const groups = new Map<string, QueryDocumentSnapshot[]>([[last.id, tail.docs]]);
  for (const payment of payments.docs) {
    const parent = payment.ref.parent.parent;
    if (parent?.parent.path !== 'reservas') continue;
    const rows = groups.get(parent.id) ?? [];
    rows.push(payment);
    groups.set(parent.id, rows);
  }
  return groups;
}

export function verifiedTotal(stored: unknown, finance: VentaFinance) {
  return /^(ARS|BRL|USD|EUR)$/i.test(finance.currency) && typeof stored === 'number' && Number.isSafeInteger(stored) &&
    stored >= 0 && Number.isSafeInteger(finance.billedTotal) ? finance.billedTotal : null;
}

function departureQuery(db: Firestore, date: string, from: string, to: string) {
  let query: Query = db.collection('reservas');
  if (date || (from && from === to)) return query.where('date', '==', date || from);
  if (from) query = query.where('date', '>=', from);
  if (to) query = query.where('date', '<=', to);
  return query;
}

async function* batches(query: Query) {
  const limit = 240;
  let page = await query.limit(limit).get();
  while (!page.empty) {
    yield page.docs;
    if (page.size < limit) break;
    page = await query.startAfter(page.docs[page.size - 1]).limit(limit).get();
  }
}

function hasExtras(reservation: Reservation, finance?: VentaFinance, labels = formatReservationExtras(reservation.selectedExtras)) {
  return (reservation.extrasTotalAmount ?? 0) > 0 || labels.length > 0 ||
    !!finance?.priceMovements.some((movement) => movement.kind === 'extra');
}

/** Bound both the response size and Firestore work independently of the size of the history.
 * An absent cursor starts a collection; an empty cursor means it has already finished. */
export async function readSalesWorkspace(db: Firestore, current: (rows: Reservation[]) => Promise<Reservation[]>, params = new URLSearchParams()) {
  const limit = 240;
  async function read(collection: 'reservas' | 'orders') {
    const after = params.get(collection);
    if (after === '') return [];
    const query = db.collection(collection).orderBy(FieldPath.documentId());
    return (await (after ? query.startAfter(after) : query).limit(limit).get()).docs;
  }
  const [docs, orders] = await Promise.all([read('reservas'), read('orders')]);
  const rows: SalesRow[] = [];
  if (docs.length) {
    const [reservations, payments] = await Promise.all([
      current(docs.map(doc => ({ ...doc.data(), id: doc.id } as Reservation))),
      docs.length > 1 ? batchPayments(db, docs) : null,
    ]);
    for (const [i, doc] of docs.entries()) {
      const finance = payments ? financeFromPayments(doc, payments.get(doc.id) ?? []) : await saleFinance(doc);
      rows.push(workspaceReservation(reservations[i], finance, verifiedTotal(doc.get('amountTotal'), finance)));
    }
  }
  for (const doc of orders) {
    const order = { ...doc.data(), id: doc.id } as Order;
    if (!order.reservationIds?.length) rows.push(workspaceOrder(order));
  }
  const reservas = docs.length === limit ? docs[limit - 1].id : '';
  const orderCursor = orders.length === limit ? orders[limit - 1].id : '';
  return { rows, next: reservas || orderCursor ? { reservas, orders: orderCursor } : null };
}

export async function readSalesPage(db: Firestore, params: URLSearchParams) {
  const search = (params.get('q') ?? '').trim().toLowerCase().slice(0, 200);
  const rawCode = params.get('code');
  const exactOnly = rawCode !== null || search.startsWith('#');
  const code = rawCode !== null ? normalizeSalesReservationCode(rawCode) : exactOnly ? salesReservationCodeQuery(search) : null;
  if (rawCode !== null && !code) return { error: 'Código de reserva inválido' };
  const matcher = exactOnly ? null : createSalesSearch(search);
  const sorting = sortSchema.safeParse({
    sort: params.get('sort') ?? defaultSalesSort.sort,
    direction: params.get('direction') ?? defaultSalesSort.direction,
  });
  if (!sorting.success) return { error: 'Orden de ventas inválido' };
  const sort = sorting.data;
  let cursor: Cursor | undefined;
  try {
    const raw = params.get('cursor');
    if (raw && raw.length > 14000) throw new Error('Cursor demasiado largo');
    if (raw) cursor = cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (cursor && (cursor.sort !== sort.sort || cursor.direction !== sort.direction)) return { error: 'El orden de la página cambió' };
  } catch {
    return { error: 'Página inválida' };
  }
  const size = Number(params.get('limit') ?? 10);
  if (![10, 25, 50, 100].includes(size)) return { error: 'Tamaño de página inválido' };
  const selected = z.array(z.enum(salesStatuses)).safeParse((params.get('statuses') ?? '').split(',').filter(Boolean));
  if (!selected.success) return { error: 'Estado inválido' };
  const packageId = params.get('package') || 'all';
  const date = params.get('date') || '';
  const from = params.get('desde') || '';
  const to = params.get('hasta') || '';
  if ((from && !dateOnly(from)) || (to && !dateOnly(to)) || (from && to && from > to)) {
    return { error: 'Rango de fechas de excursión inválido' };
  }
  const channel = params.get('channel') || 'all';
  const extras = z.enum(salesExtrasFilters).safeParse(params.get('extras') || 'all');
  if (!extras.success) return { error: 'Filtro de adicionales inválido' };
  const extrasFilter = extras.data;
  const extraName = (params.get('extraName') ?? '').trim().slice(0, 120);
  const matches = (row: { packageId?: string; date?: string; channel?: string }) =>
    (packageId === 'all' || row.packageId === packageId) && (channel === 'all' || row.channel === channel) &&
    (!date || row.date === date) && matchesDepartureRange(row.date, from, to);
  const history = exactOnly || search || from || to || date || selected.data.length;
  const view = z.enum(salesViews).safeParse(params.get('view') ?? (history ? 'all' : 'active'));
  if (!view.success) return { error: 'Vista de ventas inválida' };
  const allowed = new Set(selected.data.length ? selected.data : salesStatuses);
  const commercial = commercialSalesStatuses.filter(status => allowed.has(status));

  function matchesEntry(item: Entry) {
    const { collection, doc } = item;
    if (collection === 'orders') {
      const order = doc.data() as Order;
      const first = order.items?.[0];
      if (order.reservationIds?.length || !allowed.has(orderSalesStatus(order)) ||
          !matches({ packageId: first?.packageId, date: first?.date, channel: 'mercadopago' })) return false;
      if (orderSalesStatus(order) === 'cancelled') item.view = 'cancelled';
      const labels = (order.items ?? []).flatMap((line) => formatReservationExtras(line.selectedExtras));
      const extrasPresent = labels.length > 0 || !!order.items?.some((line) => (line.extrasTotalAmount ?? 0) > 0);
      item.value = sortValue(item, order, order.amountTotal);
      return matchesSalesExtras(extrasFilter, extraName, labels, extrasPresent) &&
        (!matcher || matcher.order(doc.id, order, labels));
    }
    const reservation = doc.data() as Reservation;
    if (!matches({ packageId: reservation.packageId || reservation.experienceId, date: reservation.date, channel: reservationSalesChannel(reservation) })) return false;
    const labels = formatReservationExtras(reservation.selectedExtras);
    if (extraName && !matchesSalesExtras('all', extraName, labels, labels.length > 0)) return false;
    const match = matcher?.reservation(doc.id, reservation, labels);
    if (match === false) return false;

    const cancelled = reservation.status === 'cancelled';
    if (cancelled && !allowed.has('cancelled')) return false;
    item.view = cancelled ? 'cancelled' : isRealizedSale(reservation) ? 'realized' : 'active';
    const checkStatus = !cancelled && commercial.length !== commercialSalesStatuses.length &&
      !(allowed.has('realized') && item.view === 'realized');
    if (checkStatus && !commercial.length) return false;
    const storedExtras = hasExtras(reservation, undefined, labels);
    if (storedExtras && extrasFilter === 'without') return false;
    const checkExtras = extrasFilter !== 'all' && !storedExtras;
    if (!checkStatus && !checkExtras && typeof match !== 'function' && item.sort !== 'amount') {
      item.value = sortValue(item, reservation, null);
      return true;
    }
    return (finance: VentaFinance) => {
      if (checkStatus && !allowed.has(reservationBusinessStatus(reservation, finance))) return false;
      if (checkExtras && !matchesSalesExtras(extrasFilter, '', labels, hasExtras(reservation, finance, labels))) return false;
      const total = verifiedTotal(reservation.amountTotal, finance);
      if (typeof match === 'function' && !match(finance, total)) return false;
      item.value = sortValue(item, reservation, total);
      return true;
    };
  }

  // Count every match, retaining just the requested page and one lookahead row.
  const counts: SalesCounts = { active: 0, realized: 0, cancelled: 0, all: 0 };
  const page: Entry[] = [];
  async function collect(collection: Cursor['collection'], docs: QueryDocumentSnapshot[]) {
    const candidates = docs.map(doc => {
      const item = entry(collection, doc, sort);
      return { item, match: matchesEntry(item) };
    });
    const deferred = candidates.filter(candidate => typeof candidate.match === 'function');
    const contiguous = collection === 'reservas' && !exactOnly && !date && !from && !to;
    const payments = contiguous && deferred.length > batchSize ? await batchPayments(db, docs) : null;
    for (let i = 0; i < deferred.length; i += batchSize) {
      await Promise.all(deferred.slice(i, i + batchSize).map(async ({ item }) => {
        item.finance = payments ? financeFromPayments(item.doc, payments.get(item.id) ?? []) : await saleFinance(item.doc);
      }));
    }
    for (const { item, match } of candidates) {
      if (typeof match === 'function' ? !match(item.finance!) : !match) continue;
      counts[item.view]++;
      counts.all++;
      if (view.data !== 'all' && view.data !== item.view) continue;
      if (!cursor || compareSales(item, cursor) > 0) page.push(item);
    }
    page.sort(compareSales);
    if (page.length > size + 1) page.length = size + 1;
  }
  if (exactOnly) {
    const exact = code ? await db.collection('reservas').where('reservationCode', 'in', salesReservationCodeValues(code)).get() : null;
    await collect('reservas', exact?.docs ?? []);
  } else {
    for await (const docs of batches(departureQuery(db, date, from, to))) await collect('reservas', docs);
    if (channel === 'all' || channel === 'mercadopago') {
      for await (const docs of batches(db.collection('orders'))) await collect('orders', docs);
    }
  }

  const hasMore = page.length > size;
  if (hasMore) page.pop();
  const last = page.at(-1);
  const nextCursor = hasMore && last ? Buffer.from(JSON.stringify(cursorSchema.parse(last))).toString('base64url') : null;
  const reservas: SalesReservation[] = [];
  const orders: Order[] = [];
  const sequence: Array<['reservation' | 'order', string]> = [];
  for (let i = 0; i < page.length; i += batchSize) {
    const items = await Promise.all(page.slice(i, i + batchSize).map(async ({ collection, doc, finance }) => {
      if (collection === 'orders') return { kind: 'order', order: { ...doc.data(), id: doc.id } as Order } as const;
      const reservation = doc.data() as Reservation;
      const amounts = finance ?? await saleFinance(doc);
      return { kind: 'reservation', reservation: {
        ...reservation, id: doc.id, businessStatus: reservationBusinessStatus(reservation, amounts),
        financialTotal: verifiedTotal(reservation.amountTotal, amounts), hasExtras: hasExtras(reservation, amounts),
      } } as const;
    }));
    for (const item of items) {
      if (item.kind === 'order') {
        orders.push(item.order);
        sequence.push(['order', item.order.id]);
      } else {
        reservas.push(item.reservation);
        sequence.push(['reservation', item.reservation.id]);
      }
    }
  }
  return { reservas, orders, sequence, counts, total: counts[view.data], nextCursor };
}
