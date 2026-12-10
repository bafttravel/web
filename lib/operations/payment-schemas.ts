import { z } from 'zod';
import { currencySchema } from './schemas.ts';
import { MAX_PROVIDER_BATCH_SIZE } from './provider-payments.ts';
import { MAX_HOTEL_BATCH_SIZE } from './hotel-accounts.ts';

const id = z.string().regex(/^[\w-]{1,128}$/);
const amount = z.number().int().positive().max(999999999999);
const receiptUrl = z.union([z.string().url().refine((v) => v.startsWith('https://')), z.literal('')]).default('');
export const financeEntrySchema = z.object({
  requestId: z.string().uuid(), kind: z.enum(['hotel_payment', 'hotel_receipt', 'provider_payment', 'offset', 'reversal']),
  counterpartyId: z.union([id, z.literal('')]).default(''), reservationId: z.union([id, z.literal('')]).default(''),
  amount, currency: currencySchema,
  method: z.enum(['cash', 'transfer', 'card', 'credit_balance']), note: z.string().trim().max(1000).default(''),
  occurredAt: z.string().datetime(), receiptUrl,
  reversalOf: z.union([id, z.literal('')]).default(''), pairedReservationId: z.union([id, z.literal('')]).default(''),
}).refine((entry) => entry.kind !== 'reversal' || entry.note.length >= 3, { path: ['note'], message: 'Indicá el motivo de la anulación (al menos 3 caracteres)' });

export const providerPaymentBatchSchema = z.object({
  requestId: z.string().uuid(), currency: currencySchema, occurredAt: z.string().datetime(),
  method: z.enum(['cash', 'transfer', 'card']), note: z.string().trim().max(1000).default(''),
  items: z.array(z.object({
    counterpartyId: id, reservationId: id, amount,
  })).min(2).max(MAX_PROVIDER_BATCH_SIZE),
}).refine(({ items }) => new Set(items.map(({ reservationId, counterpartyId }) => `${reservationId}:${counterpartyId}`)).size === items.length, {
  path: ['items'], message: 'No se puede repetir el mismo proveedor y reserva en un lote',
});

export const hotelPaymentBatchSchema = z.object({
  requestId: z.string().uuid(), kind: z.enum(['hotel_payment', 'hotel_receipt']), counterpartyId: id,
  currency: currencySchema, occurredAt: z.string().datetime(), method: z.enum(['cash', 'transfer', 'card']),
  note: z.string().trim().max(1000).default(''), receiptUrl,
  items: z.array(z.object({ reservationId: id, amount, expectedBalance: amount })
    .refine((item) => item.amount <= item.expectedBalance)).min(1).max(MAX_HOTEL_BATCH_SIZE),
}).refine((batch) => batch.kind !== 'hotel_receipt' || batch.method === 'cash', {
  path: ['method'], message: 'La entrega del hotel a BAFT se registra en efectivo',
}).refine(({ items }) => new Set(items.map(({ reservationId }) => reservationId)).size === items.length, {
  path: ['items'], message: 'No se puede repetir una reserva en el mismo lote',
});

export const reservationPaymentSchema = z.object({
  requestId: z.string().uuid(), reservationId: id, amount: z.number().int().positive().max(999999999999), currency: currencySchema,
  method: z.enum(['cash', 'transfer', 'card']), movementType: z.enum(['payment', 'refund']),
  note: z.string().trim().max(500).default(''), occurredAt: z.string().datetime(),
});
