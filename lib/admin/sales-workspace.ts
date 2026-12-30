import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import type { VentaFinance } from '../sales/finance';
import { reservationBusinessStatus, reservationStatusLabels } from '../reservas/business-status.ts';
import { formatReservationExtras } from '../reservas/customer-extras.ts';
import { adminCreationTime, argentinaDateKey, dateOnly, matchesDepartureRange } from './dates.ts';
import { reservationOperationLabels } from './reservation-operation-labels.ts';
import { salesChannelLabel } from './sales-channels.ts';
import { salesSearchIndex, salesSearchTerms } from './sales-match.ts';
import { isRealizedSale, orderSalesStatus, orderStatusLabel, reservationSalesChannel, salesStatuses, type SalesCounts, type SalesView } from './sales-page.ts';
import { matchesSalesExtras, normalizeSalesReservationCode, type SalesExtrasFilter } from './sales-search.ts';

export const saleOrigins: Record<string, string> = { admin: 'Manual', mercadopago: 'Mercado Pago', wetravel: 'WeeTravel' };
export const salesColumns = {
  created: 'Fecha de reserva', date: 'Fecha de excursión', code: 'Reserva / pasajeros', excursion: 'Excursión / canal',
  providers: 'Proveedores', hotel: 'Hotel vendedor', vendor: 'Vendedor referido', pickup: 'Operaciones', status: 'Estado',
};
export const salesOrderLabels = { ...salesColumns, customer: 'Titular', people: 'Cantidad de pasajeros' };
export type SalesOrder = keyof typeof salesOrderLabels;
export type SaleStatus = typeof salesStatuses[number];
export type SalesFilters = {
  view: SalesView | null; search: string; hotel: string; excursion: string; provider: string; vendor: string;
  from: string; to: string; createdFrom: string; createdTo: string; channel: string; origin: string; pickup: string;
  extras: SalesExtrasFilter; extraName: string; currency: string; statuses: SaleStatus[];
  order: SalesOrder; direction: 'asc' | 'desc';
};
export const initialSalesFilters: SalesFilters = {
  view: null, search: '', hotel: '', excursion: '', provider: '', vendor: '', from: '', to: '', createdFrom: '', createdTo: '',
  channel: '', origin: '', pickup: '', extras: 'all', extraName: '', currency: '', statuses: [], order: 'created', direction: 'desc',
};

function dates(createdAt: unknown, departure: string | undefined) {
  const created = adminCreationTime(createdAt);
  return {
    created, createdDay: created == null ? '' : argentinaDateKey(new Date(created)),
    date: dateOnly(departure) ? departure : undefined, dateNote: departure === 'sin-fecha' ? 'A coordinar' : 'Sin fecha',
  };
}

function passengers(name?: string | null, details?: Reservation['passengerDetails']) {
  const companions = (details ?? []).filter(Boolean).map(p => ({
    name: [p.firstName, p.lastName].filter(Boolean).join(' ').trim(), phone: p.phone,
    document: p.document, country: p.nationality, diet: p.diet,
  }));
  const customer = name?.trim() || 'Sin informar';
  return { customer, companions, pax: [customer, ...companions.map(p => p.name).filter(Boolean)] };
}

function additionalServices(selected: Reservation['selectedExtras'], people: number) {
  return formatReservationExtras(selected).map(label => label.endsWith('(por pasajero)') ? `${label} × ${people}` : label);
}

export function workspaceReservation(r: Reservation, finance: VentaFinance, total: number | null) {
  const op = r.operations;
  const labels = reservationOperationLabels(r);
  const providers = new Map((op?.providers ?? []).map(p => [p.providerId, p.name || 'Proveedor sin nombre']));
  for (const p of op?.addonProviders ?? []) {
    if (p.providerId && !providers.has(p.providerId)) providers.set(p.providerId, p.name || 'Proveedor sin nombre');
  }
  const status = reservationBusinessStatus(r, finance);
  const realized = isRealizedSale(r);
  const extras = additionalServices(r.selectedExtras, r.people);
  const origin: string = reservationSalesChannel(r);
  const code = String(r.reservationCode || 'Sin código');
  const excursion = r.packageTitle || r.experienceTitle || 'Sin excursión';
  const pickupHotel = labels.pickupLabel === 'Hotel de retiro' ? op?.pickupHotelName?.trim() || labels.pickup.split(' — ')[0] : '';
  return {
    id: r.id, key: `reservation:${r.id}`, kind: 'reservation' as const,
    ...dates(r.createdAt, r.date), ...passengers(r.customerName, r.passengerDetails),
    code, people: r.people, email: r.customerEmail, phone: r.customerPhone, document: r.customerDocument,
    country: r.customerCountry, diet: op?.diet, notes: op?.notes, comments: r.customerComments,
    excursion, excursionKey: r.packageId || r.experienceId || excursion, departure: r.departureTime,
    origin, channelLabel: salesChannelLabel(op?.channel ?? ''), currency: finance.currency.toUpperCase(),
    hotel: labels.sellerHotel, hotelKey: op?.sellerHotelId || (op ? 'direct' : 'unknown'),
    vendor: r.referredBy?.vendorId ? r.referredBy.vendorName || 'Sin nombre' : 'Sin referido',
    vendorKey: r.referredBy?.vendorId || 'none',
    providers: [...providers.values()].join(', ') || labels.providers,
    providerOptions: Array.from(providers, ([value, label]) => ({ value, label })).filter(p => p.value),
    pickupLabel: labels.pickupLabel, pickup: labels.pickup, pickupTime: labels.pickupTime,
    pickupHotel, pickupKey: pickupHotel ? op?.pickupHotelId || pickupHotel : '',
    extras, hasExtras: !!extras.length || (r.extrasTotalAmount ?? 0) > 0 || finance.priceMovements.some(m => m.kind === 'extra'),
    status, statusLabel: reservationStatusLabels[status], realized, total,
    index: salesSearchIndex(r, extras, finance, total),
  };
}

export function workspaceOrder(order: Order) {
  const customer = order.customer;
  const items = order.items ?? [];
  const extras = items.flatMap(item => additionalServices(item.selectedExtras, item.people));
  return {
    id: order.id, key: `order:${order.id}`, kind: 'order' as const, ...dates(order.createdAt, items[0]?.date),
    ...passengers(customer?.name, order.passengerDetails), code: `Orden · ${order.id}`, people: items[0]?.people,
    email: customer?.email, phone: customer?.phone, document: customer?.document, comments: customer?.comments,
    country: '', diet: '', notes: '', excursion: items.map(item => item.packageTitle).join(' · ') || 'Sin excursión',
    itinerary: items.map(item => ({ value: item.packageId || item.packageTitle, label: item.packageTitle, date: item.date, people: item.people })),
    departure: '', origin: 'mercadopago', channelLabel: 'Orden de pago', currency: order.currency?.toUpperCase() || '',
    hotel: '', hotelKey: '', vendor: '', vendorKey: '', providers: '', providerOptions: [],
    pickupLabel: '', pickup: '', pickupTime: '', pickupHotel: '', pickupKey: '',
    extras, hasExtras: !!extras.length || items.some(item => (item.extrasTotalAmount ?? 0) > 0),
    status: orderSalesStatus(order), statusLabel: orderStatusLabel(order), realized: false, total: null,
    index: salesSearchIndex(order, extras),
  };
}

export type SalesRow = ReturnType<typeof workspaceReservation> | ReturnType<typeof workspaceOrder>;
const collator = new Intl.Collator('es-AR', { numeric: true, sensitivity: 'base' });
export function salesOptions(rows: SalesRow[]) {
  function options(items: { value: string; label: string }[]) {
    return [...new Map(items.filter(o => o.value).map(o => [o.value, o])).values()].sort((a, b) => collator.compare(a.label, b.label));
  }
  return {
    hotel: options(rows.map(r => ({ value: r.hotelKey, label: r.hotel }))),
    vendor: options(rows.map(r => ({ value: r.vendorKey, label: r.vendor }))),
    provider: options(rows.flatMap(r => r.providerOptions)),
    excursion: options(rows.flatMap(r => r.kind === 'order' ? r.itinerary : [{ value: r.excursionKey, label: r.excursion }])),
    channel: options(rows.filter(r => r.kind === 'reservation').map(r => ({ value: r.channelLabel, label: r.channelLabel }))),
    pickup: options(rows.map(r => ({ value: r.pickupKey, label: r.pickupHotel }))),
  };
}

export function salesSummary(rows: SalesRow[]) {
  let people = 0, pending = 0, realized = 0, orders = 0, cancelled = 0, unverified = 0;
  const amounts = new Map<string, number>();
  for (const row of rows) {
    if (row.kind === 'order') { orders++; continue; }
    if (row.status === 'cancelled') { cancelled++; continue; }
    people += Number(row.people) || 0;
    if (row.realized) realized++; else pending++;
    const sum = (amounts.get(row.currency) ?? 0) + (row.total ?? 0);
    if (row.total === null || !Number.isSafeInteger(sum)) unverified++;
    else amounts.set(row.currency, sum);
  }
  return { reservations: rows.length - orders, orders, people, pending, realized, cancelled, unverified, amounts };
}

export function filterSales(rows: SalesRow[], filters: SalesFilters) {
  const f = filters;
  const query = f.search.trim();
  const terms = salesSearchTerms(query);
  const exact = query.startsWith('#');
  const code = exact && normalizeSalesReservationCode(query);
  const view = f.view ?? (query || f.from || f.to || f.createdFrom || f.createdTo || f.statuses.length ? 'all' : 'active');
  const counts: SalesCounts = { active: 0, realized: 0, cancelled: 0, all: 0 };
  const statuses = { pending: 0, reserved: 0, completed: 0, cancelled: 0, realized: 0 };
  const result = rows.filter(r => {
    if ((f.hotel && f.hotel !== r.hotelKey) || (f.vendor && f.vendor !== r.vendorKey) ||
        (f.provider && !r.providerOptions.some(p => p.value === f.provider)) ||
        (f.pickup && f.pickup !== r.pickupKey) ||
        (f.origin && f.origin !== r.origin) || (f.channel && f.channel !== r.channelLabel) ||
        (f.currency && f.currency !== r.currency) ||
        !matchesDepartureRange(r.createdDay, f.createdFrom, f.createdTo) ||
        !matchesSalesExtras(f.extras, f.extraName, r.extras, r.hasExtras)) return false;
    if (f.excursion || f.from || f.to) {
      const matches = (key: string, date?: string) =>
        (!f.excursion || key === f.excursion) && matchesDepartureRange(date, f.from, f.to);
      if (r.kind === 'order' ? !r.itinerary.some(item => matches(item.value, item.date)) : !matches(r.excursionKey, r.date)) return false;
    }
    if (exact ? !code || r.kind === 'order' || code !== normalizeSalesReservationCode(r.code)
      : !terms.every(term => r.index.includes(term))) return false;
    const group = r.status === 'cancelled' ? 'cancelled' : r.realized ? 'realized' : 'active';
    if (!f.view || view === 'all' || view === group) {
      statuses[r.status]++;
      if (r.realized) statuses.realized++;
    }
    if (f.statuses.length && !f.statuses.includes(r.status) && !(r.realized && f.statuses.includes('realized'))) return false;
    counts.all++;
    counts[group]++;
    return view === 'all' || view === group;
  });
  const value = (r: SalesRow) => f.order === 'status' ? r.statusLabel : r[f.order];
  result.sort((a, b) => {
    const left = value(a), right = value(b);
    const missing = Number(left == null || left === '') - Number(right == null || right === '');
    if (missing) return missing;
    const comparison = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right));
    return (f.direction === 'asc' ? comparison : -comparison) || (b.created ?? 0) - (a.created ?? 0) || collator.compare(a.key, b.key);
  });
  return { rows: result, view, counts, statuses, summary: salesSummary(result) };
}
