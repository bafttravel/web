export const pendingCheckoutStatuses = ['redirected', 'pending'];
export const completedCheckoutStatuses = ['completed', 'paid'];

export type Gateway = 'mercadopago' | 'wetravel';
export type CheckoutEvidence = {
  externalReference?: unknown;
  amountTotal?: unknown;
  currency?: unknown;
  status?: unknown;
  mercadoPagoStatus?: unknown;
  mercadoPagoPaymentId?: unknown;
  wetravelPaymentId?: unknown;
  wetravelPaymentLinkId?: unknown;
  wetravelBookingId?: unknown;
  reservationId?: unknown;
  orderId?: unknown;
};

export type GatewayPayment = {
  id: string;
  reference: string;
  amount: number | null;
  currency: string;
  status: string;
  refunded?: number;
};

export const reconciliationReasons = {
  reference: 'La referencia del pago no coincide con el checkout.',
  amount: 'El importe del pago falta o no coincide con el checkout.',
  currency: 'La moneda del pago falta o no coincide con el checkout.',
  multiple: 'Hay más de un pago aprobado o demasiados intentos para verificar automáticamente.',
  reversal: 'La pasarela informa una devolución, disputa o contracargo.',
  missingEvidence: 'La pasarela no devolvió una transacción verificable.',
  notApplied: 'El pago fue verificado, pero no se pudo aplicar a la venta.',
  differentPayment: 'El checkout tiene otro pago registrado.',
  alreadyPaid: 'La pasarela ya no informa como aprobado un pago acreditado.',
} as const;

export type ReconciliationReason = keyof typeof reconciliationReasons;

export type PaymentReview = {
  id: string;
  revision: string;
  provider: Gateway;
  reason: ReconciliationReason;
  payment: GatewayPayment | null;
  expectedAmount: number | null;
  expectedCurrency: string;
  reservationId: string | null;
  orderId: string | null;
  updatedAt: string;
};

export function compareGatewayPayment(checkout: CheckoutEvidence, payment: GatewayPayment): ReconciliationReason | null {
  if (!payment.id) return 'missingEvidence';
  if (!checkout.externalReference || payment.reference !== checkout.externalReference) return 'reference';
  if (!Number.isSafeInteger(payment.amount) || payment.amount! <= 0 || payment.amount !== checkout.amountTotal) return 'amount';
  const currency = String(checkout.currency ?? '').toUpperCase();
  if (!/^(ARS|USD|BRL|EUR)$/.test(currency) || payment.currency !== currency) return 'currency';
  return null;
}

export function mercadoPagoEvidence(payment: {
  id?: unknown; external_reference?: unknown; transaction_amount?: unknown;
  currency_id?: unknown; status?: unknown; transaction_amount_refunded?: unknown;
}): GatewayPayment {
  return {
    id: String(payment.id ?? ''),
    reference: String(payment.external_reference ?? ''),
    amount: typeof payment.transaction_amount === 'number' ? Math.round(payment.transaction_amount * 100) : null,
    currency: String(payment.currency_id ?? '').toUpperCase(),
    status: String(payment.status ?? ''),
    refunded: typeof payment.transaction_amount_refunded === 'number' ? Math.round(payment.transaction_amount_refunded * 100) : 0,
  };
}

export function decideMercadoPagoReconciliation(checkout: CheckoutEvidence, payments: GatewayPayment[], truncated: boolean) {
  const active = pendingCheckoutStatuses.includes(String(checkout.status));
  const approved = payments.filter((payment) => payment.status === 'approved');
  const reversed = payments.find((payment) => (payment.refunded ?? 0) > 0 ||
    ['refunded', 'charged_back', 'in_mediation'].includes(payment.status));
  const knownId = String(checkout.mercadoPagoPaymentId ?? '');
  const known = payments.find((payment) => payment.id === knownId);
  const candidate = approved[0] ?? reversed ?? known ?? null;
  if (truncated || approved.length > 1) return { action: 'review', reason: 'multiple', payment: candidate } as const;
  if (reversed) return { action: 'review', reason: 'reversal', payment: reversed } as const;
  if (!active && knownId && (!known || known.status !== 'approved')) return { action: 'review', reason: 'alreadyPaid', payment: known ?? null } as const;
  if (!candidate || candidate.status !== 'approved') return { action: 'skip' } as const;
  const issue = compareGatewayPayment(checkout, candidate);
  if (issue) return { action: 'review', reason: issue, payment: candidate } as const;
  if (knownId && candidate.id !== knownId) return { action: 'review', reason: 'differentPayment', payment: candidate } as const;
  return active ? { action: 'apply', payment: candidate } as const : { action: 'skip' } as const;
}

export function canApplyCheckoutObservation(status: unknown, observation: 'paid' | 'failed') {
  return pendingCheckoutStatuses.includes(String(status)) ||
    observation === 'paid' && ['created', 'failed'].includes(String(status));
}

/** V2 Orders reports cleared gateway collections separately from cash, pending and the advertised price. */
export function decideWeTravelReconciliation(checkout: CheckoutEvidence, orders: Record<string, unknown>[], multiple: boolean) {
  if (multiple || orders.length > 1) return { action: 'review', reason: 'multiple', payment: null } as const;
  const order = orders[0];
  if (!order) return { action: 'skip' } as const;
  const paid = typeof order.paid_amount === 'number' ? order.paid_amount : null;
  const refunded = typeof order.refunded_amount === 'number' ? order.refunded_amount : 0;
  const disputed = typeof order.disputed_amount === 'number' ? order.disputed_amount : 0;
  const payment: GatewayPayment = {
    id: String(order.id ?? ''), reference: String(checkout.externalReference ?? ''),
    amount: paid, currency: String(order.currency ?? '').toUpperCase(),
    status: disputed > 0 ? 'disputed' : refunded > 0 ? 'refunded' : 'paid', refunded,
  };
  if (String(order.trip_uuid ?? '') !== checkout.wetravelPaymentLinkId) return { action: 'review', reason: 'reference', payment } as const;
  if (disputed > 0 || refunded > 0) return { action: 'review', reason: 'reversal', payment } as const;
  if (paid === 0 && pendingCheckoutStatuses.includes(String(checkout.status))) return { action: 'skip' } as const;
  const issue = compareGatewayPayment(checkout, payment);
  if (issue) return { action: 'review', reason: issue, payment } as const;
  if (checkout.wetravelBookingId && String(checkout.wetravelBookingId) !== payment.id) return { action: 'review', reason: 'differentPayment', payment } as const;
  if (order.total_due_amount !== 0 || order.total_amount !== paid ||
      !(typeof order.active_participants_count === 'number' && order.active_participants_count > 0) ||
      (typeof order.cash_amount === 'number' && order.cash_amount > 0)) {
    return { action: 'review', reason: 'amount', payment } as const;
  }
  return pendingCheckoutStatuses.includes(String(checkout.status)) ? { action: 'apply', payment } as const : { action: 'skip' } as const;
}
