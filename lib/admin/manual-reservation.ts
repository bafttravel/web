import { argentinaDateKey, dateOnly } from './dates.ts';
import type { ReservationBusinessStatus } from '../reservas/business-status.ts';

export type InitialPayment = {
  method: 'pending' | 'cash' | 'transfer' | 'card';
  amount?: number;
  occurredOn?: string;
};

export function manualDepartureError(date: string, today = argentinaDateKey()) {
  if (date === 'sin-fecha') return;
  if (!dateOnly(date)) return 'Elegí una fecha de salida válida.';
  if (date < today) return 'Esa salida ya pasó. Elegí una fecha de hoy en adelante.';
}

export function initialReservationStatusError(
  status: ReservationBusinessStatus,
  total: number,
  payment?: InitialPayment,
  complimentary?: boolean,
  today = argentinaDateKey(),
): string | undefined {
  if (!Number.isSafeInteger(total) || total < 0) return 'No se pudo calcular un total válido para la reserva.';
  const hasPayment = !!payment && (payment.method !== 'pending' || !!payment.amount || !!payment.occurredOn);
  if (complimentary) {
    if (status !== 'completed' || total !== 0 || hasPayment) {
      return 'Solo podés registrar una cortesía confirmada con total cero y sin cobros.';
    }
    return;
  }
  if (status === 'pending' || status === 'cancelled') {
    if (hasPayment) return 'El estado elegido no admite un cobro inicial.';
    return;
  }
  if (status === 'completed' && total === 0) return 'Marcá Registrar cortesía para confirmar una reserva con total cero.';
  if (!payment || payment.method === 'pending') return 'Elegí el medio del cobro recibido.';
  const amount = payment.amount ?? 0;
  if (!Number.isSafeInteger(amount) || amount <= 0) return 'Ingresá el importe efectivamente recibido.';
  if (amount > total) return 'El cobro inicial no puede superar el total de la reserva.';
  if (status === 'reserved' && amount === total) return 'La seña debe ser menor al total de la reserva.';
  if (status === 'completed' && amount !== total) return 'Para confirmar la reserva, el cobro inicial debe cubrir el total.';
  if (!payment.occurredOn || !dateOnly(payment.occurredOn) || payment.occurredOn > today) {
    return 'Elegí una fecha de cobro válida, igual o anterior a hoy.';
  }
}
