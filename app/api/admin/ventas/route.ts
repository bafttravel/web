import { FieldPath, Timestamp, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import { requireAdminToken } from '@/lib/adminAuth';
import { matchesSalesExtras, normalizeSalesReservationCode, salesExtrasFilters, salesReservationCodeQuery, salesReservationCodeValues } from '@/lib/admin/sales-search';
import { orderSalesStatus, reservationSalesChannel, reservationSalesStatus, type SalesDaySummary, type SalesReservation } from '@/lib/admin/sales-page';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { adminDb } from '@/lib/firebaseAdmin';
import { currentSales } from '@/lib/operations/server';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBusinessStatus } from '@/lib/reservas/business-status';
import { reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { argentinaDateKey, dateOnly, matchesDepartureRange } from '@/lib/admin/dates';
import { formatReservationExtras } from '@/lib/reservas/customer-extras';

export const runtime = 'nodejs';

const cursorDate = z.union([z.tuple([z.number().int().min(-62135596800).max(253402300799), z.number().int().min(0).max(999999999)]), z.string(), z.number(), z.null()]);
const cursorPosition = z.tuple([cursorDate, z.string().min(1).max(1500).regex(/^[^/]+$/)]);
const cursorSchema = z.object({ reservas: cursorPosition.optional(), orders: cursorPosition.optional() });
type Cursor = z.infer<typeof cursorSchema>;
type Collection = keyof Cursor;
type Position = z.infer<typeof cursorPosition>;
type Entry = { collection: Collection; doc: QueryDocumentSnapshot; position: Position };
const batchSize = 24;
const scanLimit = 144;
const statuses = ['pending', 'reserved', 'completed', 'cancelled', 'realized'];

function entry(collection: Collection, doc: QueryDocumentSnapshot): Entry {
  const date = doc.get('createdAt');
  const sortDate = date instanceof Timestamp ? [date.seconds, date.nanoseconds] as [number, number] :
    typeof date === 'number' || typeof date === 'string' ? date : null;
  return { collection, doc, position: [sortDate, doc.id] };
}

function dateType(date: Position[0]) {
  if (typeof date === 'string') return 3;
  if (Array.isArray(date)) return 2;
  return typeof date === 'number' ? 1 : 0;
}

function newestPosition(a: Position, b: Position) {
  const [left, leftId] = a;
  const [right, rightId] = b;
  const dateOrder = dateType(right) - dateType(left);
  if (dateOrder) return dateOrder;
  if (Array.isArray(left) && Array.isArray(right)) {
    return right[0] - left[0] || right[1] - left[1] || Buffer.compare(Buffer.from(rightId), Buffer.from(leftId));
  }
  if (typeof left === 'string' && typeof right === 'string' && left !== right) return Buffer.compare(Buffer.from(right), Buffer.from(left));
  return (typeof left === 'number' && typeof right === 'number' ? right - left : 0) || Buffer.compare(Buffer.from(rightId), Buffer.from(leftId));
}

function newest(a: Entry, b: Entry) {
  return newestPosition(a.position, b.position) || (a.collection === b.collection ? 0 : a.collection === 'reservas' ? -1 : 1);
}

async function readBatch(db: Firestore, collection: Collection, cursor: Cursor) {
  const query = db.collection(collection).orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc').limit(batchSize);
  const position = cursor[collection];
  const date = position?.[0];
  const snapshot = await (position ? query.startAfter(Array.isArray(date) ? new Timestamp(...date) : date, position[1]) : query).get();
  return snapshot.docs.map((doc) => entry(collection, doc));
}

function matchesText(search: string, fields: unknown[]) {
  return !search || fields.filter(Boolean).join(' ').toLowerCase().includes(search);
}

async function saleFinance(doc: QueryDocumentSnapshot) {
  const data = doc.data() as Parameters<typeof computeVentaFinance>[0];
  const payments = await reservationPaymentsAt(doc);
  return computeVentaFinance(data, payments.docs.map((payment) => payment.data()) as Parameters<typeof computeVentaFinance>[1]);
}

function verifiedTotal(stored: unknown, finance: Awaited<ReturnType<typeof saleFinance>>) {
  return /^(ARS|BRL|USD|EUR)$/i.test(finance.currency) && typeof stored === 'number' && Number.isSafeInteger(stored) &&
    stored >= 0 && Number.isSafeInteger(finance.billedTotal) ? finance.billedTotal : null;
}

async function daySummary(db: Firestore): Promise<SalesDaySummary> {
  const date = argentinaDateKey();
  const { docs } = await db.collection('reservas').where('date', '==', date).get();
  const active = docs.filter((doc) => doc.get('status') !== 'cancelled');
  const amounts = new Map<string, number>();
  let hasUnverifiedAmount = false;
  for (let i = 0; i < active.length; i += batchSize) {
    const values = await Promise.all(active.slice(i, i + batchSize).map(async (doc) => {
      const finance = await saleFinance(doc);
      return { currency: finance.currency.toUpperCase(), total: verifiedTotal(doc.get('amountTotal'), finance) };
    }));
    for (const { currency, total } of values) {
      const amount = (amounts.get(currency) ?? 0) + (total ?? 0);
      if (total !== null && Number.isSafeInteger(amount)) {
        amounts.set(currency, amount);
      } else {
        hasUnverifiedAmount = true;
      }
    }
  }
  return { date, count: active.length, people: active.reduce((sum, doc) => sum + (Number(doc.get('people')) || 0), 0),
    amounts: Array.from(amounts, ([currency, amount]) => ({ currency, amount })), hasUnverifiedAmount };
}

export async function GET(request: Request) {
  try {
    await requireAdminToken(request);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Autenticación inválida' }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  const search = (params.get('q') ?? '').trim().toLowerCase().slice(0, 200);
  const rawCode = params.get('code');
  const code = rawCode === null ? salesReservationCodeQuery(search) : normalizeSalesReservationCode(rawCode);
  if (rawCode !== null && !code) return NextResponse.json({ error: 'Código de reserva inválido' }, { status: 400 });
  let cursor: Cursor;
  try {
    const raw = params.get('cursor');
    if (raw && raw.length > 14000) throw new Error('Cursor demasiado largo');
    cursor = raw ? cursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))) : {};
  } catch {
    return NextResponse.json({ error: 'Página inválida' }, { status: 400 });
  }
  const size = Number(params.get('limit') ?? 10);
  if (![10, 25, 50, 100].includes(size)) return NextResponse.json({ error: 'Tamaño de página inválido' }, { status: 400 });
  const selected = params.has('statuses') ? (params.get('statuses') ?? '').split(',').filter(Boolean) : null;
  if (selected?.some((status) => !statuses.includes(status))) return NextResponse.json({ error: 'Estado inválido' }, { status: 400 });
  const packageId = params.get('package') || 'all';
  const date = params.get('date') || '';
  const from = params.get('desde') || '';
  const to = params.get('hasta') || '';
  if ((from && !dateOnly(from)) || (to && !dateOnly(to)) || (from && to && from > to)) {
    return NextResponse.json({ error: 'Rango de fechas de excursión inválido' }, { status: 400 });
  }
  const channel = params.get('channel') || 'all';
  const extras = z.enum(salesExtrasFilters).safeParse(params.get('extras') || 'all');
  if (!extras.success) return NextResponse.json({ error: 'Filtro de adicionales inválido' }, { status: 400 });
  const extrasFilter = extras.data;
  const extraName = (params.get('extraName') ?? '').trim().slice(0, 120);
  const matches = (row: { packageId?: string; date?: string; channel?: string }) =>
    (packageId === 'all' || row.packageId === packageId) && (channel === 'all' || row.channel === channel) &&
    (!date || row.date === date) && matchesDepartureRange(row.date, from, to);

  try {
    if (!adminDb) throw new Error('Firebase Admin no está configurado');
    const db = adminDb;
    const headers = { 'Cache-Control': 'private, no-store' };
    if (params.get('summary') === '1') return NextResponse.json(await daySummary(db), { headers });
    const exact = code ? await db.collection('reservas').where('reservationCode', 'in', salesReservationCodeValues(code)).get() : null;
    const exactOnly = rawCode !== null || Boolean(exact?.size) || search.startsWith('#');
    const effectiveStatuses = selected ?? statuses.filter((status) => exactOnly || status !== 'cancelled');
    const allowedStatus = (status: string) => !effectiveStatuses.length || effectiveStatuses.includes(status);
    const reservas: SalesReservation[] = [];
    const orders: Order[] = [];
    const sequence: Array<['reservation' | 'order', string]> = [];
    const exactDocs = exact?.docs.map((doc) => entry('reservas', doc)).sort(newest) ?? [];
    const buffers: Record<Collection, Entry[]> = {
      reservas: exactOnly ? exactDocs.filter((row) => !cursor.reservas || newestPosition(row.position, cursor.reservas) > 0) : [],
      orders: [],
    };
    const exhausted = { reservas: exactOnly, orders: exactOnly || !['all', 'mercadopago'].includes(channel) };
    const emptyStream = (collection: Collection) => buffers[collection].length === 0 && !exhausted[collection];
    async function filterEntry({ collection, doc }: Entry) {
      if (collection === 'orders') {
        const order = { ...doc.data(), id: doc.id } as Order;
        const item = order.items?.[0];
        const labels = (order.items ?? []).flatMap((entry) => formatReservationExtras(entry.selectedExtras));
        const hasExtras = labels.length > 0 || Boolean(order.items?.some((entry) => (entry.extrasTotalAmount ?? 0) > 0));
        if (order.reservationIds?.length || !allowedStatus(orderSalesStatus(order)) ||
            !matchesSalesExtras(extrasFilter, extraName, labels, hasExtras) ||
            !matches({ packageId: item?.packageId, date: item?.date, channel: 'mercadopago' }) ||
            !matchesText(search, [order.id, order.customer?.name, order.customer?.email, order.payment?.paymentId,
              order.payment?.externalReference, item?.packageTitle, item?.holdId, ...labels])) return null;
        return { kind: 'order', order } as const;
      }
      const reservation = { ...doc.data(), id: doc.id } as Reservation;
      const extraLabels = formatReservationExtras(reservation.selectedExtras);
      if (extraName && !matchesSalesExtras('all', extraName, extraLabels, extraLabels.length > 0)) return null;
      if (!matches({ packageId: reservation.packageId || reservation.experienceId, date: reservation.date, channel: reservationSalesChannel(reservation) }) ||
          (!exactOnly && !matchesText(search, [reservation.reservationCode, reservation.id, reservation.customerName,
            reservation.customerEmail, reservation.experienceTitle, reservation.mercadoPagoPaymentId, reservation.referredBy?.vendorName, ...extraLabels])) ||
          (reservation.status === 'cancelled' && !allowedStatus('cancelled'))) return null;
      const finance = await saleFinance(doc);
      const hasExtras = extraLabels.length > 0 || (reservation.extrasTotalAmount ?? 0) > 0 ||
        finance.priceMovements.some((movement) => movement.kind === 'extra');
      if (!matchesSalesExtras(extrasFilter, '', extraLabels, hasExtras)) return null;
      reservation.businessStatus = reservationBusinessStatus(reservation, finance);
      const financialTotal = verifiedTotal(reservation.amountTotal, finance);
      return allowedStatus(reservationSalesStatus(reservation)) ? { kind: 'reservation', reservation: { ...reservation, financialTotal, hasExtras } } as const : null;
    }

    let inspected = 0;
    while (sequence.length < size && inspected < scanLimit) {
      await Promise.all((['reservas', 'orders'] as const).map(async (collection) => {
        if (exhausted[collection] || buffers[collection].length) return;
        buffers[collection] = await readBatch(db, collection, cursor);
        exhausted[collection] = buffers[collection].length < batchSize;
      }));
      const candidates: Entry[] = [];
      const count = Math.min(12, size - sequence.length, scanLimit - inspected);
      while (candidates.length < count && !emptyStream('reservas') && !emptyStream('orders')) {
        const upcoming = [buffers.reservas[0], buffers.orders[0]].filter(Boolean).sort(newest)[0];
        if (!upcoming) break;
        candidates.push(upcoming);
        buffers[upcoming.collection].shift();
        cursor[upcoming.collection] = upcoming.position;
      }
      if (!candidates.length) break;
      inspected += candidates.length;
      for (const sale of await Promise.all(candidates.map(filterEntry))) {
        if (sale?.kind === 'reservation') {
          reservas.push(sale.reservation);
          sequence.push(['reservation', sale.reservation.id]);
        } else if (sale?.kind === 'order') {
          orders.push(sale.order);
          sequence.push(['order', sale.order.id]);
        }
      }
    }
    const hasMore = !exhausted.reservas || !exhausted.orders || buffers.reservas.length > 0 || buffers.orders.length > 0;
    return NextResponse.json(serializeFirestoreData({
      ok: true, reservas: await currentSales(db, reservas), orders, sequence,
      nextCursor: hasMore ? Buffer.from(JSON.stringify(cursor)).toString('base64url') : null,
    }), { headers });
  } catch (error) {
    console.error('[Ventas] No se pudo cargar la página', error);
    return NextResponse.json({ error: 'No se pudieron cargar las ventas' }, { status: 500 });
  }
}
