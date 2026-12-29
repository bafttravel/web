import { z } from 'zod';
import { currencySchema, dateOnlySchema } from './schemas.ts';
import { MAX_PROVIDER_BATCH_SIZE } from './provider-payments.ts';
import { MAX_HOTEL_BATCH_SIZE } from './hotel-accounts.ts';
import { moneyMethods, paymentPartsTotal } from './payment-allocation.ts';

const id = z.string().regex(/^[\w-]{1,128}$/);
const amount = z.number().int().positive().max(999999999999);
const receiptUrl = z.union([z.string().url().refine((v) => v.startsWith('https://')), z.literal('')]).default('');
const moneyMethod = z.enum(moneyMethods);
const paymentParts = z.array(z.object({ method: moneyMethod, amount })).min(1).max(moneyMethods.length)
  .refine((parts) => new Set(parts.map(({ method }) => method)).size === parts.length && parts.reduce((sum, part) => sum + part.amount, 0) <= 999999999999);
const commissionParts = z.array(z.object({
  method: moneyMethod, share: z.number().int().positive().max(paymentPartsTotal), rule: z.null(),
})).min(1).max(moneyMethods.length).refine((parts) => parts.reduce((sum, part) => sum + part.share, 0) === paymentPartsTotal &&
  new Set(parts.map(({ method }) => method)).size === parts.length, 'Los medios deben ser distintos y sumar el 100 %.');

const movementEdit = {
  movementId: id, parts: paymentParts, occurredOn: dateOnlySchema, reference: z.string().trim().max(160),
  note: z.string().trim().max(1000), receiptUrl,
};

export const financialCorrectionSchema = z.object({
  reservationId: id,
  requestId: z.string().uuid(),
  reason: z.string().trim().max(160),
  expected: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  edit: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('ledger'), ...movementEdit }),
    z.object({ kind: z.literal('passenger'), ...movementEdit }),
    z.object({ kind: z.literal('commission'), parts: commissionParts }),
  ]),
}).refine(({ expected, reason }) => !expected || reason.length >= 3, 'Indicá el motivo de la corrección.');
export type FinancialCorrection = z.infer<typeof financialCorrectionSchema>;
export const financeEntrySchema = z.object({
  requestId: z.string().uuid(), kind: z.enum(['hotel_payment', 'hotel_receipt', 'provider_payment', 'offset', 'reversal']),
  counterpartyId: z.union([id, z.literal('')]).default(''), reservationId: z.union([id, z.literal('')]).default(''),
  amount, currency: currencySchema,
  expectedBalance: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  method: z.enum(['cash', 'transfer', 'card', 'credit_balance']), note: z.string().trim().max(1000).default(''),
  occurredAt: z.string().datetime(), receiptUrl,
  reversalOf: z.union([id, z.literal('')]).default(''), pairedReservationId: z.union([id, z.literal('')]).default(''),
}).refine((entry) => entry.kind !== 'reversal' || entry.note.length >= 3, { path: ['note'], message: 'Indicá el motivo de la anulación (al menos 3 caracteres)' });

const settlementItem = z.object({ reservationId: id, amount, expectedBalance: amount, parts: paymentParts.optional() });
function validSettlementItem(item: { amount: number; expectedBalance?: number; parts?: Array<{ amount: number }> }) {
  return (item.expectedBalance === undefined || item.amount <= item.expectedBalance) &&
    (!item.parts || item.parts.reduce((total, part) => total + part.amount, 0) === item.amount);
}

const outgoingPayment = z.object({
  requestId: z.string().uuid(), currency: currencySchema, occurredAt: z.string().datetime(),
  method: moneyMethod, note: z.string().trim().max(1000).default(''), receiptUrl: receiptUrl.optional(),
});

export const vendorPaymentBatchSchema = outgoingPayment.extend({
  items: z.array(settlementItem.extend({ counterpartyId: id }).refine(validSettlementItem)).min(1).max(200),
}).refine(({ items }) => new Set(items.map(item => item.reservationId)).size === items.length);

export const providerPaymentBatchSchema = outgoingPayment.extend({
  items: z.array(z.object({ counterpartyId: id, ...settlementItem.shape, expectedBalance: amount.optional() })
    .refine(validSettlementItem)).min(1).max(MAX_PROVIDER_BATCH_SIZE),
}).refine(({ items }) => items.length > 1 || items[0]?.expectedBalance !== undefined)
  .refine(({ items }) => new Set(items.map(({ reservationId, counterpartyId }) => JSON.stringify([reservationId, counterpartyId]))).size === items.length, {
  path: ['items'], message: 'No se puede repetir el mismo proveedor de una reserva en el lote',
});

export const hotelPaymentBatchSchema = z.object({
  requestId: z.string().uuid(), kind: z.enum(['hotel_payment', 'hotel_receipt']), counterpartyId: id,
  currency: currencySchema, occurredAt: z.string().datetime(), method: moneyMethod,
  note: z.string().trim().max(1000).default(''), receiptUrl,
  items: z.array(settlementItem.refine(validSettlementItem)).min(1).max(MAX_HOTEL_BATCH_SIZE),
}).refine((batch) => batch.kind !== 'hotel_receipt' || batch.items.every(({ parts }) =>
  parts ? parts.every(({ method }) => method !== 'card') : batch.method !== 'card'), {
  path: ['method'], message: 'La entrega del hotel a BAFT admite efectivo o transferencia',
}).refine(({ items }) => new Set(items.map(({ reservationId }) => reservationId)).size === items.length, {
  path: ['items'], message: 'No se puede repetir una reserva en el mismo lote',
});

export const reservationPaymentSchema = z.object({
  requestId: z.string().uuid(), reservationId: id, amount: z.number().int().positive().max(999999999999), currency: currencySchema,
  method: z.enum(['cash', 'transfer', 'card']), movementType: z.enum(['payment', 'refund']),
  note: z.string().trim().max(500).default(''), occurredAt: z.string().datetime(),
});
