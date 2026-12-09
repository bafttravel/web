import type { Reservation } from '@/components/landing-reserva/types';
import type { ReservaPaymentEvent } from '@/lib/reservas';

export type VentaFinanceMovementType = 'payment' | 'extra' | 'discount' | 'refund' | 'adjustment';

export type VentaFinanceStatus = 'settled' | 'partial' | 'pending' | 'overpaid';

export type VentaFinancePriceMovement = {
  kind: 'extra' | 'discount' | 'adjustment';
  amount: number;
};

export type VentaFinance = {
  currency: string;
  baseTotal: number;
  adjustments: number;
  billedTotal: number;
  grossPaid: number;
  refunded: number;
  totalPaid: number;
  priceMovements: VentaFinancePriceMovement[];
  accreditedPaymentMethods: string[];
  pendingAmount: number;
  balance: number;
  status: VentaFinanceStatus;
  /** True cuando no hay movimientos pero la reserva prueba pago (webhook MP legacy). */
  paidViaReservaFallback: boolean;
  hasGatewayProof: boolean;
  gatewayStatus: string;
  gatewayPaymentId: string;
};

const PAID_STATUSES = new Set(['paid', 'approved', 'accredited', 'completed', 'manual_confirmed', 'succeeded']);
const PENDING_STATUSES = new Set(['pending', 'in_process', 'in_mediation', 'authorized', 'pending_waiting_payment', 'unknown']);
const REFUND_OK_STATUSES = new Set(['refunded', 'paid', 'approved', 'completed', '']);

export function normalizeFinanceMovementType(payment: Pick<ReservaPaymentEvent, 'movementType' | 'method' | 'status'>): VentaFinanceMovementType {
  const raw = String((payment as { movementType?: unknown }).movementType ?? '').trim().toLowerCase();
  if (raw === 'extra' || raw === 'discount' || raw === 'refund' || raw === 'adjustment') return raw;
  return 'payment';
}

function lowerStatus(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function isPaidStatus(status: string): boolean {
  return PAID_STATUSES.has(status);
}

function isPendingStatus(status: string): boolean {
  return PENDING_STATUSES.has(status);
}

/**
 * Fuente única de verdad financiera para el detalle de venta.
 *
 * - Suma movimientos manuales + automáticos respetando su estado real.
 * - Un pago de Mercado Pago en `pending`/`in_process` NO suma a cobrado (va a pendiente).
 * - Las reservas antiguas sin movimientos sólo usan una constancia de pago de la reserva.
 */
export function computeVentaFinance(
  reserva: Pick<Reservation, 'amountTotal' | 'currency'> & { status: string } &
    Record<string, unknown>,
  payments: Array<Pick<ReservaPaymentEvent, 'amount' | 'movementType' | 'status' | 'method' | 'currency'> & Record<string, unknown>>,
): VentaFinance {
  const currency = String(reserva.currency ?? '').trim();
  const knownCurrency = /^(ARS|USD|BRL|EUR)$/i.test(currency);
  const baseTotal = Math.max(0, Number((reserva as { amountTotal?: unknown }).amountTotal ?? 0) || 0);

  let adjustments = 0;
  let grossPaid = 0;
  let refunded = 0;
  let pendingAmount = 0;
  const accreditedPaymentMethods = new Set<string>();
  const priceMovements: VentaFinancePriceMovement[] = [];

  for (const payment of payments) {
    const amount = Math.max(0, Number((payment as { amount?: unknown }).amount ?? 0) || 0);
    if (amount <= 0) continue;
    const movementType = normalizeFinanceMovementType(payment as ReservaPaymentEvent);
    const status = lowerStatus((payment as { status?: unknown }).status);
    const method = lowerStatus((payment as { method?: unknown }).method);
    if (status === 'voided' || (payment as { correctedBy?: unknown }).correctedBy) continue;
    if (!knownCurrency || String(payment.currency ?? '').trim().toUpperCase() !== currency.toUpperCase()) continue;

    if (movementType === 'payment') {
      if (isPaidStatus(status)) {
        grossPaid += amount;
        if (method) accreditedPaymentMethods.add(method);
      } else if (isPendingStatus(status)) {
        // MP pendiente: no suma a cobrado.
        pendingAmount += amount;
      } else if (status === 'refunded') {
        // Pago revertido: no suma.
        continue;
      } else if (!status || status === 'registrado' || status === 'recorded' || status === 'registered') {
        // Compatibilidad: documentos viejos sin estado explícito.
        if (method === 'mercadopago') pendingAmount += amount;
        else {
          grossPaid += amount;
          if (method) accreditedPaymentMethods.add(method);
        }
      } else {
        // rejected / cancelled / failed / etc: no suma a cobrado ni a pendiente.
        continue;
      }
    } else if (movementType === 'refund') {
      if (REFUND_OK_STATUSES.has(status) || status === 'recorded') refunded += amount;
    } else if (movementType === 'extra' || movementType === 'adjustment') {
      if (!payment.includedInTotal) {
        adjustments += amount;
        priceMovements.push({ kind: movementType, amount });
      }
    } else if (movementType === 'discount') {
      adjustments -= amount;
      priceMovements.push({ kind: 'discount', amount: -amount });
    }
  }

  const billedTotal = Math.max(0, baseTotal + adjustments);

  const mpStatus = lowerStatus((reserva as { mercadoPagoStatus?: unknown }).mercadoPagoStatus);
  const mpPaymentId = String((reserva as { mercadoPagoPaymentId?: unknown }).mercadoPagoPaymentId ?? '').trim();
  const paidAt = (reserva as { paidAt?: unknown }).paidAt;

  const hasGatewayProof = Boolean(mpPaymentId) && ['approved', 'accredited'].includes(mpStatus);
  const wtStatus = lowerStatus(reserva.wetravelStatus);
  const hasReservaPaidSignal = hasGatewayProof || Boolean(paidAt) &&
    !['refunded', 'charged_back', 'cancelled', 'in_mediation'].includes(mpStatus) &&
    !['refunded', 'disputed'].includes(wtStatus);

  let paidViaReservaFallback = false;
  const explicitPaymentTracking = (reserva as { paymentTrackingVersion?: unknown }).paymentTrackingVersion === 1;
  if (!explicitPaymentTracking && payments.length === 0 && baseTotal > 0 && hasReservaPaidSignal && knownCurrency) {
    grossPaid = baseTotal;
    paidViaReservaFallback = true;
    if (hasGatewayProof) accreditedPaymentMethods.add('mercadopago');
    else if (wtStatus === 'paid') accreditedPaymentMethods.add('wetravel');
  }

  const totalPaid = grossPaid - refunded;
  const balance = billedTotal - totalPaid;

  let status: VentaFinanceStatus = 'pending';
  if (balance === 0 && totalPaid > 0) status = 'settled';
  else if (balance < 0) status = 'overpaid';
  else if (balance > 0 && totalPaid > 0) status = 'partial';

  return {
    currency,
    baseTotal,
    adjustments,
    billedTotal,
    grossPaid,
    refunded,
    totalPaid,
    priceMovements,
    accreditedPaymentMethods: [...accreditedPaymentMethods],
    pendingAmount,
    balance,
    status,
    paidViaReservaFallback,
    hasGatewayProof,
    gatewayStatus: mpStatus,
    gatewayPaymentId: mpPaymentId,
  };
}

export function financeStatusLabel(finance: Pick<VentaFinance, 'status' | 'balance'>): string {
  if (finance.status === 'settled') return 'Pagada';
  if (finance.status === 'overpaid') return 'Saldo a favor';
  if (finance.status === 'partial') return 'Pago parcial';
  return 'Saldo pendiente';
}
