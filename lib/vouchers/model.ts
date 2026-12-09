import { formatReservationExtras } from '../reservas/customer-extras.ts';

/** Customer-facing voucher data only: never include internal IDs or financial costs. */
export type VoucherSource = {
  reservationCode?: unknown; customerName?: unknown; packageTitle?: unknown; experienceTitle?: unknown;
  date?: unknown; people?: unknown; peopleAdults?: unknown; peopleMinors?: unknown;
  serviceStartTime?: unknown; departureTime?: unknown; paymentMethod?: unknown;
  customerHotel?: unknown; pickupPoint?: unknown; pickupPointTime?: unknown;
  createdByName?: unknown; confirmedByName?: unknown;
  createdByAdmin?: unknown; createdByVendorId?: unknown; status?: unknown; displayStatus?: string;
  statusHistory?: Array<{ status?: unknown; actor?: unknown; event?: unknown }>;
  operations?: { pickupHotelName?: unknown; pickupAddress?: unknown; pickupTime?: unknown; notes?: unknown };
  selectedSeats?: unknown; selectedExtras?: unknown;
};
export type VoucherData = {
  code: string; customer: string; service: string; date: string; departureTime: string; pickupTime: string; pickup: string;
  people: string; adults: string; minors: string; confirmedBy: string; bookedBy: string; status: string;
  seats: string[]; extras: string[];
};
const text = (value: unknown) => typeof value === 'string' ? value.replace(/\p{Cc}/gu, ' ').trim() : '';
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const clockTime = (value: unknown) => text(value).match(/^([01]\d|2[0-3]):[0-5]\d$/)?.[0] ?? '';

export function voucherData(source: VoucherSource): VoucherData {
  const op = source.operations;
  const people = count(source.people);
  const adults = count(source.peopleAdults);
  const minors = count(source.peopleMinors);
  // Historical reservations may have only a total. Do not invent an age breakdown.
  const validBreakdown = adults !== null && minors !== null && (people === null || adults + minors === people);
  const iso = text(source.date);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : null;
  const date = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso.split('-').reverse().join('/') : 'A coordinar';
  const pickupTime = clockTime(op?.pickupTime) || clockTime(source.pickupPointTime);
  const legacyDepartureTime = clockTime(source.departureTime);
  // Older online sales could store the pickup time in departureTime.
  const legacyDepartureKnown = source.paymentMethod !== 'mercadopago' && source.paymentMethod !== 'wetravel' && legacyDepartureTime !== pickupTime;
  const departureTime = clockTime(source.serviceStartTime === undefined && legacyDepartureKnown ? legacyDepartureTime : source.serviceStartTime);
  const confirmation = Array.isArray(source.statusHistory)
    ? source.statusHistory.find((entry) => entry && entry.event !== 'service_executed' && (entry.status === 'reserved' || entry.status === 'completed'))
    : undefined;
  const actor = ({ admin: 'Administración', vendor: 'Vendedor', system: 'Sistema' } as Record<string, string>)[text(confirmation?.actor)];
  return {
    code: text(source.reservationCode) || 'Sin código', customer: text(source.customerName) || 'Sin informar',
    service: text(source.packageTitle) || text(source.experienceTitle) || 'Servicio a confirmar', date,
    departureTime, pickupTime,
    pickup: [text(op?.pickupHotelName) || text(source.customerHotel), text(op?.pickupAddress) || text(source.pickupPoint)]
      .filter(Boolean).join(' — ') || 'A confirmar',
    people: people === null ? 'Sin informar' : String(people),
    adults: validBreakdown ? String(adults) : 'Sin informar', minors: validBreakdown ? String(minors) : 'Sin informar',
    confirmedBy: text(source.confirmedByName) || actor || 'Sin informar',
    bookedBy: text(source.createdByName) || (text(source.createdByVendorId) ? 'Vendedor' : source.createdByAdmin === true ? 'Administración' : source.createdByAdmin === false ? 'Web' : 'Sin informar'),
    status: text(source.displayStatus) || ({ pending: 'Pendiente / Pending', reserved: 'Reservada / Reserved', completed: 'Completada / Completed', cancelled: 'CANCELADA / CANCELLED' } as Record<string, string>)[text(source.status)] || '',
    seats: Array.isArray(source.selectedSeats) ? source.selectedSeats.map(text).filter(Boolean) : [],
    extras: formatReservationExtras(source.selectedExtras),
  };
}

export function reservationCustomerName({ customer, people }: Pick<VoucherData, 'customer' | 'people'>): string {
  // Some older reservations include the passenger count in the stored name.
  return people === 'Sin informar' ? customer : customer.replace(/\s+[x×]\s*\d+$/i, '');
}

export function voucherFilename(code: string): string {
  return `voucher-${code.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80) || 'reserva'}.pdf`;
}
