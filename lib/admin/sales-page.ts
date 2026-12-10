import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import { reservationServiceExecuted } from '../reservas/business-status';

export function reservationSalesStatus(reservation: Reservation) {
  const status = reservation.businessStatus ?? reservation.status;
  return status !== 'cancelled' && reservationServiceExecuted(reservation) ? 'realized' : status;
}

export function reservationSalesChannel(reservation: Reservation) {
  return reservation.createdByAdmin ? 'admin' : (reservation.paymentMethod ?? 'mercadopago');
}

export function orderSalesStatus(order: Order) {
  if (order.status === 'paid') return 'completed';
  if (order.status === 'failed' || order.status === 'cancelled' || order.status === 'expired') return 'cancelled';
  return 'pending';
}

export type SalesDaySummary = {
  date: string;
  count: number;
  people: number;
  amounts: { currency: string; amount: number }[];
  hasUnverifiedAmount: boolean;
};

export type SalesReservation = Reservation & { financialTotal: number | null; hasExtras?: boolean };
