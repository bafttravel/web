import type { Reservation } from '@/components/landing-reserva/types';
import type { Order } from '@/types';
import { reservationServiceExecuted } from '../reservas/business-status.ts';

export const commercialSalesStatuses = ['pending', 'reserved', 'completed'] as const;
export const salesStatuses = [...commercialSalesStatuses, 'realized', 'cancelled'] as const;
export const salesViews = ['active', 'realized', 'cancelled', 'all'] as const;
export type SalesView = typeof salesViews[number];
export type SalesCounts = Record<SalesView, number>;
export const salesSortFields = ['package', 'code', 'customer', 'date', 'createdAt', 'amount'] as const;
export type SalesSort = { sort: typeof salesSortFields[number]; direction: 'asc' | 'desc' };
export const defaultSalesSort: SalesSort = { sort: 'createdAt', direction: 'desc' };

export function isRealizedSale(reservation: Reservation) {
  return reservation.status !== 'cancelled' && reservationServiceExecuted(reservation);
}

export function reservationSalesChannel(reservation: Reservation) {
  return reservation.createdByAdmin ? 'admin' : (reservation.paymentMethod ?? 'mercadopago');
}

export function orderSalesStatus(order: Order): typeof commercialSalesStatuses[number] | 'cancelled' {
  if (order.status === 'paid') return 'completed';
  if (order.status === 'failed' || order.status === 'cancelled' || order.status === 'expired') return 'cancelled';
  return 'pending';
}

export function orderStatusLabel(order: Order) {
  switch (order.status) {
    case 'paid': return 'Pago aprobado';
    case 'pending': return 'Pago pendiente';
    case 'failed': return 'Pago fallido';
    case 'cancelled': return 'Cancelada';
    case 'expired': return 'Expirada';
    case 'needs_review': return 'Revisión manual';
    case 'checkout_started': return 'Checkout iniciado';
    default: return 'Creada';
  }
}

export type SalesDaySummary = {
  date: string;
  count: number;
  people: number;
  amounts: { currency: string; amount: number }[];
  hasUnverifiedAmount: boolean;
};

export type SalesReservation = Reservation & { financialTotal: number | null; hasExtras?: boolean };
