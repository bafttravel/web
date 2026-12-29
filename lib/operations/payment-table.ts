import { dateOnly } from '../admin/dates.ts';
import type { PaymentView } from '../admin/payments';
import { salesChannelLabel } from '../admin/sales-channels.ts';
import { canOffsetHotelAccount, hotelAccountStatusLabels } from './hotel-accounts.ts';
import type { paymentScope } from './payment-list';
import { providerPaymentStatusLabels } from './provider-payments.ts';

const labels = {
  created: 'Fecha de reserva', date: 'Fecha de excursión', provider: 'Proveedor', hotel: 'Hotel',
  amounts: 'Montos', amount: 'Monto', status: 'Estado', reservation: 'Reserva / pasajeros',
  excursion: 'Excursión / canal', sale: 'Venta neta', providers: 'Proveedores', vendor: 'Vendedor', result: 'Resultado BAFT',
};
type Key = keyof typeof labels;
const reservationColumns = ['created', 'date', 'reservation', 'excursion'] as const;
export const paymentColumns: Record<PaymentView, Key[]> = {
  proveedores: [...reservationColumns, 'provider', 'amounts', 'status'],
  'cuentas-hoteles': [...reservationColumns, 'hotel', 'amount', 'status'],
  liquidaciones: [...reservationColumns, 'sale', 'providers', 'hotel', 'vendor', 'result'],
};
export const paymentColumnLabel = (key: Key) => labels[key];
export type PaymentOrder = 'default' | `${Key}:${'asc' | 'desc'}`;
type Scope = ReturnType<typeof paymentScope>;
type Book = ReturnType<Scope['visible']> & { scope: Scope; code: string; format: (amount: number) => string };
type Value = string | number | undefined | null;
type Fields = Partial<Record<Key, Value>>;
const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

function ordered<T extends { fields: Fields }>(rows: T[], order: PaymentOrder) {
  const [key, direction] = order === 'default' ? ['created', 'desc'] : order.split(':');
  const sign = direction === 'asc' ? 1 : -1;
  return rows.sort((a, b) => {
    const left = a.fields[key as keyof Fields];
    const right = b.fields[key as keyof Fields];
    // Unknown dates and incomplete amounts stay last in either direction.
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    return sign * (typeof left === 'number' && typeof right === 'number'
      ? left - right : collator.compare(String(left), String(right)));
  });
}

type ReservationRow = { reservationId: string; reservationCode: string; date: string; excursion: string };
export type PaymentReservationFields = {
  created?: number; date?: string; to?: string; dateNote: string;
  reservation: string; pax: string[]; people?: number; count: number;
  excursion?: string; channelLabel: string; excursionNote?: string;
  extraNames?: string[];
};

function reservationFields(row: ReservationRow, scope: Scope): PaymentReservationFields {
  const info = scope.reservationInfo.get(row.reservationId);
  const date = dateOnly(row.date) ? row.date : undefined;
  return {
    created: info?.created, date,
    dateNote: date ? '' : row.date === 'sin-fecha' ? 'A coordinar' : 'Sin fecha',
    reservation: row.reservationCode, pax: info?.pax ?? [], people: info?.people,
    excursion: row.excursion.trim() || undefined, channelLabel: salesChannelLabel(info?.channel ?? ''),
    count: 1, extraNames: info?.extraNames,
  };
}

function summarize(rows: PaymentReservationFields[]): PaymentReservationFields {
  if (rows.length === 1) return rows[0];
  const dates = rows.flatMap(row => row.date ? [row.date] : []).sort();
  const excursions = new Set(rows.flatMap(row => row.excursion ? [row.excursion] : []));
  const missingExcursions = rows.filter(row => !row.excursion).length;
  const channels = new Set(rows.map(row => row.channelLabel));
  const created = rows.reduce<number | undefined>((latest, row) =>
    latest == null || (row.created != null && row.created > latest) ? row.created : latest, undefined);
  const people = rows.reduce<number | undefined>((sum, row) =>
    sum == null || row.people == null ? undefined : sum + row.people, 0);
  const undated = rows.length - dates.length;
  return {
    created, date: dates[0], to: dates.at(-1),
    dateNote: !dates.length ? (rows.every(row => row.dateNote === 'A coordinar') ? 'A coordinar' : 'Sin fecha')
      : undated ? `${undated} sin fecha` : '',
    reservation: `${rows.length} reservas`, pax: [], people,
    excursion: excursions.size > 1 ? `${excursions.size} excursiones` : [...excursions][0],
    excursionNote: missingExcursions && excursions.size ? `${missingExcursions} sin excursión` : undefined,
    channelLabel: channels.size > 1 ? `${channels.size} canales` : [...channels][0],
    count: rows.length, extraNames: [...new Set(rows.flatMap(row => row.extraNames ?? []))],
  };
}

// Merge only display rows. Each action and formatter retains its original currency scope.
export function paymentTable(books: Book[], order: PaymentOrder, grouped: boolean) {
  const lists = books.map(book => {
    const providers = book.rows.map(row => ({ ...row, book, fields: {
      ...reservationFields(row, book.scope), provider: row.name,
      amounts: row.netSale, status: providerPaymentStatusLabels[row.status],
    } }));
    const byId = new Map(providers.map(row => [row.id, row]));
    const groups = (book.groups ?? []).map(group => {
      const items = ordered(group.items.map(row => byId.get(row.id)!), order);
      return { ...group, book, items, fields: {
        ...summarize(items.map(row => row.fields)),
        provider: group.name, amounts: group.netSale,
        status: [...group.statuses.keys()].map(status => providerPaymentStatusLabels[status]).join(' · '),
      } };
    });
    const offsetHotels = new Set(book.scope.hotels.filter(canOffsetHotelAccount).map(account => account.id));
    const hotels = book.hotelRows.map(account => ({
      ...account, book, offsetAllowed: offsetHotels.has(account.id), fields: {
        ...summarize([...account.reservations, ...account.missingCurrency].map(row => reservationFields(row, book.scope))),
        hotel: account.name, amount: account.netSale, status: hotelAccountStatusLabels[account.status],
      },
    }));
    const liquidations = book.liquidations.map(row => ({ ...row, book, fields: {
      ...reservationFields(row, book.scope), sale: row.total, providers: row.providers.map(p => p.name).join(' · ') || undefined,
      hotel: row.hotel?.name, vendor: row.vendor?.name, result: row.commission,
    } }));
    return { providers, groups, hotels, liquidations };
  });
  const groups = grouped ? ordered(lists.flatMap(list => list.groups), order) : undefined;
  return {
    groups, providers: groups ? groups.flatMap(group => group.items) : ordered(lists.flatMap(list => list.providers), order),
    hotels: ordered(lists.flatMap(list => list.hotels), order),
    liquidations: ordered(lists.flatMap(list => list.liquidations), order),
  };
}
export type PaymentTable = ReturnType<typeof paymentTable>;
