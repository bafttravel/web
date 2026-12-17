import { adminCreationTime, dateOnly } from '../admin/dates.ts';
import type { PaymentView } from '../admin/payments';
import { canOffsetHotelAccount, hotelAccountStatusLabels } from './hotel-accounts.ts';
import type { paymentScope } from './payment-list';
import { providerPaymentStatusLabels } from './provider-payments.ts';

const labels = {
  provider: 'Proveedor', hotel: 'Hotel', date: 'Fecha de excursión', excursion: 'Excursión / reserva',
  amounts: 'Montos', amount: 'Monto', status: 'Estado', reservation: 'Reserva / pasajeros',
  channel: 'Excursión / canal', sale: 'Venta neta', providers: 'Proveedores', vendor: 'Vendedor', result: 'Resultado BAFT',
};
type Key = keyof typeof labels;
export const paymentColumns: Record<PaymentView, Key[]> = {
  proveedores: ['provider', 'date', 'excursion', 'amounts', 'status'],
  'cuentas-hoteles': ['hotel', 'date', 'excursion', 'amount', 'status'],
  liquidaciones: ['date', 'reservation', 'channel', 'sale', 'providers', 'hotel', 'vendor', 'result'],
};
export const paymentColumnLabel = (key: Key) => labels[key];
export type PaymentOrder = 'default' | `${Key}:${'asc' | 'desc'}`;
type Scope = ReturnType<typeof paymentScope>;
type Book = ReturnType<Scope['visible']> & { scope: Scope; code: string; format: (amount: number) => string };
type Value = string | number | undefined | null;
type Fields = Partial<Record<Key, Value>> & { created?: number };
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

const dateKey = (date: string) => dateOnly(date) ? date : undefined;
function range(rows: { date: string; excursion: string; created?: number }[]) {
  const dates = rows.map(row => row.date).filter(dateKey).sort();
  const names = [...new Set(rows.map(row => row.excursion).filter(Boolean))];
  const created = rows.reduce<number | undefined>((latest, row) =>
    latest == null || (row.created != null && row.created > latest) ? row.created : latest, undefined);
  return { date: dates[0], excursion: names.length > 1 ? `${names.length} excursiones` : names[0], created };
}

// Merge only display rows. Each action and formatter retains its original currency scope.
export function paymentTable(books: Book[], order: PaymentOrder, grouped: boolean) {
  const lists = books.map(book => {
    const created = new Map(book.scope.data.reservations.map(row => [row.id, row.created]));
    for (const row of book.scope.data.hotelCurrencyReview) created.set(row.reservationId, row.created);
    const providers = book.rows.map(row => ({ ...row, book, fields: {
      provider: row.name, date: dateKey(row.date), excursion: row.excursion || undefined,
      amounts: row.netSale, status: providerPaymentStatusLabels[row.status],
      created: row.status === 'historical' ? adminCreationTime(row.movements[0]?.payment.createdAt) : created.get(row.reservationId),
    } }));
    const byId = new Map(providers.map(row => [row.id, row]));
    const groups = (book.groups ?? []).map(group => {
      const items = ordered(group.items.map(row => byId.get(row.id)!), order);
      return { ...group, book, items, fields: {
        ...range(items.map(row => ({ created: row.fields.created, excursion: row.excursion, date: row.date }))),
        provider: group.name, amounts: group.netSale,
        status: [...group.statuses.keys()].map(status => providerPaymentStatusLabels[status]).join(' · '),
      } };
    });
    const offsetHotels = new Set(book.scope.hotels.filter(canOffsetHotelAccount).map(account => account.id));
    const hotels = book.hotelRows.map(account => ({
      ...account, book, offsetAllowed: offsetHotels.has(account.id), fields: {
        ...range([...account.reservations, ...account.missingCurrency].map(row => ({
          date: row.date, excursion: row.excursion, created: created.get(row.reservationId),
        }))),
        hotel: account.name, amount: account.netSale, status: hotelAccountStatusLabels[account.status],
      },
    }));
    const liquidations = book.liquidations.map(row => ({ ...row, book, fields: {
      created: created.get(row.reservationId), date: dateKey(row.date), reservation: row.reservationCode,
      channel: row.excursion, sale: row.total, providers: row.providers.map(p => p.name).join(' · ') || undefined,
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
