import type { Reservation } from '@/components/landing-reserva/types';

export function reservationOperationLabels(reservation: Pick<Reservation, 'operations'> & {
  customerHotel?: unknown;
  pickupPoint?: unknown;
  pickupPointTime?: unknown;
}) {
  const operations = reservation.operations;
  const legacy = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const customPickup = operations?.pickupType === 'other' && operations.pickupAddress?.trim();
  const hotel = operations?.pickupHotelName?.trim() || (!customPickup ? legacy(reservation.customerHotel) : '');
  const isHotelPickup = Boolean(hotel || operations?.pickupType === 'hotel');
  const address = operations?.pickupAddress?.trim() || (!operations?.pickupHotelId ? legacy(reservation.pickupPoint) : '');
  const pickup = [hotel, address && address !== hotel ? address : ''].filter(Boolean).join(' — ');
  return {
    sellerHotel: operations?.sellerHotelId ? operations.sellerHotelName?.trim() || 'Nombre sin informar' : operations ? 'BAFT · venta directa' : 'Sin informar',
    pickupLabel: isHotelPickup ? 'Hotel de retiro' : 'Punto de encuentro',
    pickup: pickup || 'A confirmar',
    pickupTime: operations?.pickupTime || (!operations?.pickupHotelId && !customPickup ? legacy(reservation.pickupPointTime) : ''),
    providers: operations?.providers?.map((provider) => provider.name?.trim() || 'Proveedor sin nombre').join(', ') || 'Sin asignar',
  };
}
