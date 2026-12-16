import { Timestamp, type Firestore, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import { reservationBusinessStatus } from '../reservas/business-status.ts';
import { formatReservationExtras } from '../reservas/customer-extras.ts';
import { computeVentaFinance, type VentaFinance } from '../sales/finance.ts';
import { reservationPaymentsAt } from '../sales/reservation-payments-server.ts';
import { dateOnly, matchesDepartureRange } from './dates.ts';
import { activeSalesStatuses, commercialSalesStatuses, isRealizedSale, orderSalesStatus, reservationSalesChannel, salesStatuses, type SalesReservation } from './sales-page.ts';
import { matchesSalesExtras, normalizeSalesReservationCode, salesExtrasFilters, salesReservationCodeQuery, salesReservationCodeValues } from './sales-search.ts';

const cursorDate = z.union([z.tuple([z.number().int().min(-62135596800).max(253402300799), z.number().int().min(0).max(999999999)]), z.string(), z.number(), z.null()]);
const cursorSchema = z.object({
  collection: z.enum(['reservas', 'orders']),
  position: z.tuple([cursorDate, z.string().min(1).max(1500).regex(/^[^/]+$/)]),
});
type Cursor = z.infer<typeof cursorSchema>;
type Entry = Cursor & { doc: QueryDocumentSnapshot; finance?: VentaFinance };
const batchSize = 24;

function entry(collection: Cursor['collection'], doc: QueryDocumentSnapshot): Entry {
  const date = doc.get('createdAt');
  const sortDate = date instanceof Timestamp ? [date.seconds, date.nanoseconds] as [number, number] :
    typeof date === 'number' || typeof date === 'string' ? date : null;
  return { collection, doc, position: [sortDate, doc.id] };
}

function dateType(date: Cursor['position'][0]) {
  if (typeof date === 'string') return 3;
  if (Array.isArray(date)) return 2;
  return typeof date === 'number' ? 1 : 0;
}

// A single stable position across both collections, even for simultaneous purchases.
function newest(a: Cursor, b: Cursor) {
  const [left, leftId] = a.position;
  const [right, rightId] = b.position;
  const typeOrder = dateType(right) - dateType(left);
  if (typeOrder) return typeOrder;
  const dateOrder = Array.isArray(left) && Array.isArray(right) ? right[0] - left[0] || right[1] - left[1]
    : typeof left === 'string' && typeof right === 'string' ? Buffer.compare(Buffer.from(right), Buffer.from(left))
    : typeof left === 'number' && typeof right === 'number' ? right - left : 0;
  return dateOrder || Buffer.compare(Buffer.from(rightId), Buffer.from(leftId)) ||
    (a.collection === b.collection ? 0 : a.collection === 'reservas' ? -1 : 1);
}

export async function saleFinance(doc: QueryDocumentSnapshot) {
  const data = doc.data() as Parameters<typeof computeVentaFinance>[0];
  const payments = await reservationPaymentsAt(doc);
  return computeVentaFinance(data, payments.docs.map((payment) => payment.data()) as Parameters<typeof computeVentaFinance>[1]);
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

export async function readSalesPage(db: Firestore, params: URLSearchParams) {
  const search = (params.get('q') ?? '').trim().toLowerCase().slice(0, 200);
  const rawCode = params.get('code');
  const code = rawCode === null ? salesReservationCodeQuery(search) : normalizeSalesReservationCode(rawCode);
  if (rawCode !== null && !code) return { error: 'Código de reserva inválido' };
  let cursor: Cursor | undefined;
  try {
    const raw = params.get('cursor');
    if (raw && raw.length > 14000) throw new Error('Cursor demasiado largo');
    if (raw) cursor = cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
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
  const matchesText = (fields: unknown[]) => !search || fields.filter(Boolean).join(' ').toLowerCase().includes(search);
  const exact = code ? await db.collection('reservas').where('reservationCode', 'in', salesReservationCodeValues(code)).get() : null;
  const exactOnly = rawCode !== null || Boolean(exact?.size) || search.startsWith('#');
  const allowed = new Set(selected.data.length ? selected.data : exactOnly ? salesStatuses : activeSalesStatuses);
  const commercial = commercialSalesStatuses.filter(status => allowed.has(status));

  async function matchesEntry(item: Entry) {
    const { collection, doc } = item;
    if (collection === 'orders') {
      const order = doc.data() as Order;
      const first = order.items?.[0];
      if (order.reservationIds?.length || !allowed.has(orderSalesStatus(order)) ||
          !matches({ packageId: first?.packageId, date: first?.date, channel: 'mercadopago' })) return false;
      const labels = (order.items ?? []).flatMap((line) => formatReservationExtras(line.selectedExtras));
      const extrasPresent = labels.length > 0 || !!order.items?.some((line) => (line.extrasTotalAmount ?? 0) > 0);
      return matchesSalesExtras(extrasFilter, extraName, labels, extrasPresent) &&
        matchesText([doc.id, order.customer?.name, order.customer?.email, order.payment?.paymentId,
          order.payment?.externalReference, first?.packageTitle, first?.holdId, ...labels]);
    }
    const reservation = doc.data() as Reservation;
    if (!matches({ packageId: reservation.packageId || reservation.experienceId, date: reservation.date, channel: reservationSalesChannel(reservation) })) return false;
    const labels = formatReservationExtras(reservation.selectedExtras);
    if (!exactOnly && !matchesText([reservation.reservationCode, doc.id, reservation.customerName, reservation.customerEmail,
      reservation.packageTitle, reservation.experienceTitle, reservation.mercadoPagoPaymentId, reservation.referredBy?.vendorName, ...labels])) return false;
    if (extraName && !matchesSalesExtras('all', extraName, labels, labels.length > 0)) return false;

    // Read movements only when they determine a match or the row is on the requested page.
    if (reservation.status === 'cancelled') {
      if (!allowed.has('cancelled')) return false;
    } else if (commercial.length !== commercialSalesStatuses.length && !(allowed.has('realized') && isRealizedSale(reservation))) {
      if (!commercial.length) return false;
      item.finance = await saleFinance(doc);
      if (!allowed.has(reservationBusinessStatus(reservation, item.finance))) return false;
    }
    if (extrasFilter === 'all') return true;
    if (!hasExtras(reservation, item.finance, labels)) item.finance ??= await saleFinance(doc);
    return matchesSalesExtras(extrasFilter, '', labels, hasExtras(reservation, item.finance, labels));
  }

  // Count every match, retaining just the requested page and one lookahead row.
  let total = 0;
  const page: Entry[] = [];
  async function collect(collection: Cursor['collection'], docs: QueryDocumentSnapshot[]) {
    for (let i = 0; i < docs.length; i += batchSize) {
      const items = docs.slice(i, i + batchSize).map(doc => entry(collection, doc));
      const included = await Promise.all(items.map(matchesEntry));
      items.forEach((item, index) => {
        if (!included[index]) return;
        total++;
        if (!cursor || newest(item, cursor) > 0) page.push(item);
      });
      page.sort(newest);
      if (page.length > size + 1) page.length = size + 1;
    }
  }
  if (exactOnly) {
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
  const nextCursor = hasMore && last ? Buffer.from(JSON.stringify({ collection: last.collection, position: last.position })).toString('base64url') : null;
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
  return { reservas, orders, sequence, total, nextCursor };
}
