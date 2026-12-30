import { z } from 'zod';
import { salesChannelValues } from '../admin/sales-channels.ts';
import { addonLinksSchema } from './global-addons.ts';
import { DEFAULT_SERVICE_COMPLETION_DELAY_HOURS, MAX_SERVICE_COMPLETION_DELAY_HOURS } from '../reservas/service-completion.ts';

export const currencySchema = z.enum(['ARS', 'USD', 'BRL', 'EUR']);
export const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v, 'Fecha inválida');
export const MAX_PACKAGE_COMMISSION_HOTELS = 300;
export const commissionRuleSchema = z.object({
  type: z.enum(['percent', 'per_person', 'per_booking']),
  value: z.number().finite().min(0).max(999999999),
  currency: currencySchema,
}).refine((r) => r.type !== 'percent' || r.value <= 100, 'El porcentaje no puede superar 100');
const providerRateFields = {
  rule: commissionRuleSchema,
  currencies: z.array(currencySchema).min(1).max(currencySchema.options.length).optional(),
};
export const providerTermsSchema = z.object({
  providerId: z.string().min(1),
  ...providerRateFields,
  overrides: z.array(z.object(providerRateFields)).max(currencySchema.options.length).optional(),
}).superRefine((terms, ctx) => {
  const used = new Set<string>();
  for (const [index, { rule, currencies }] of [terms, ...(terms.overrides ?? [])].entries()) {
    const path = index ? ['overrides', index - 1] : [];
    if (rule.type !== 'percent' && currencies !== undefined) {
      ctx.addIssue({ code: 'custom', path, message: 'Los importes fijos se definen en una sola moneda.' });
    }
    if (index && rule.type === 'percent' && !currencies) {
      ctx.addIssue({ code: 'custom', path, message: 'Indicá las monedas de la excepción.' });
    }
    for (const code of rule.type === 'percent' ? currencies ?? [] : [rule.currency]) {
      if (used.has(code)) ctx.addIssue({ code: 'custom', path, message: `Hay dos tarifas específicas para ${code}.` });
      used.add(code);
    }
  }
});
export const reservationProviderRateSchema = z.object({
  providerId: z.string().min(1).max(128).refine((id) => !id.includes('/')),
  source: z.literal('current'),
  rule: commissionRuleSchema,
  confirmZero: z.boolean(),
  expected: z.string().max(16000),
  expectedAddonRates: z.string().max(16000).optional(),
}).refine(({ rule, confirmZero }) => rule.value !== 0 || confirmZero, 'Confirmá que BAFT no retiene comisión');
export const packageOperationsSchema = z.object({
  serviceStartTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/).default(''),
  serviceCompletionDelayHours: z.number().int().min(0).max(MAX_SERVICE_COMPLETION_DELAY_HOURS).default(DEFAULT_SERVICE_COMPLETION_DELAY_HOURS),
  sellerHotelIds: z.array(z.string().min(1).max(128).refine((id) => !id.includes('/')))
    .refine((ids) => new Set(ids).size === ids.length, 'No se puede confirmar el mismo hotel más de una vez').optional(),
  hotels: z.array(z.object({ hotelId: z.string().min(1), cash: commissionRuleSchema.nullable(), deposit: commissionRuleSchema.nullable().optional(), creditCard: commissionRuleSchema.nullable().optional(), bank: commissionRuleSchema.nullable().optional() })).max(MAX_PACKAGE_COMMISSION_HOTELS),
  providers: z.array(providerTermsSchema).max(30),
  addonLinks: addonLinksSchema.optional(),
  addonProviders: z.array(z.object({
    addonId: z.string().trim().min(1).max(128),
    independent: z.literal(true).optional(),
    providerId: z.string().min(1).max(128).refine(id => !id.includes('/')),
    percent: z.number().min(0).max(100).refine(n => Math.round(n * 100) / 100 === n, 'Usá hasta dos decimales'),
    title: z.string().max(120).optional(),
    aliases: z.array(z.string().max(120)).optional(),
  })).max(20 * 30).refine(rows => new Set(rows.map(row => JSON.stringify([row.addonId, row.providerId]))).size === rows.length,
    'Cada proveedor admite una sola tarifa por adicional').optional(),
  // Keep the stored field name for compatibility. Zero commission pays the provider the entire base.
  costsComplete: z.boolean().default(false),
}).superRefine((v, ctx) => {
  const modes = new Map<string, boolean>();
  const counts = new Map<string, number>();
  for (const row of v.addonProviders ?? []) {
    if (modes.has(row.addonId) && modes.get(row.addonId) !== !!row.independent) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['addonProviders'], message: 'Elegí una modalidad por adicional' });
    }
    modes.set(row.addonId, !!row.independent);
    counts.set(row.addonId, (counts.get(row.addonId) ?? 0) + 1);
  }
  if (modes.size > 20 || [...counts.values()].some(n => n > 30))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['addonProviders'], message: 'Hasta 20 adicionales y 30 proveedores por adicional' });
  for (const key of ['hotels', 'providers'] as const) {
    const ids = v[key].map((r) => 'hotelId' in r ? r.hotelId : r.providerId);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'No se puede agregar el mismo hotel o proveedor más de una vez' });
  }
}).transform((v) => ({
  ...v,
  hotels: v.hotels.map((hotel) => {
    const { bank, ...rates } = hotel;
    const hasSeparateRates = hotel.deposit !== undefined || hotel.creditCard !== undefined;
    return {
      ...rates,
      deposit: hasSeparateRates ? hotel.deposit ?? null : bank ?? null,
      creditCard: hasSeparateRates ? hotel.creditCard ?? null : bank ?? null,
    };
  }),
}));
export type PackageOperationsFormValue = z.output<typeof packageOperationsSchema>;
const addonPercent = z.number().min(0).max(100).refine(n => Math.round(n * 100) / 100 === n, 'Usá hasta dos decimales');
export const addonChoiceSchema = z.object({
  providerId: z.string().trim().min(1).max(128).refine(id => !id.includes('/') && id !== '.' && id !== '..'),
  manualPercent: addonPercent.optional(),
  expectedPercent: addonPercent.optional(),
}).strict().refine(row => row.manualPercent === undefined || row.expectedPercent === undefined);
export const counterpartySchema = z.object({
  kind: z.enum(['hotel', 'provider']), name: z.string().trim().min(2).max(160),
  paymentAlias: z.string().trim().max(100).optional(),
  taxId: z.string().trim().max(30), active: z.boolean(),
  email: z.union([z.string().email(), z.literal('')]), phone: z.string().trim().max(60),
  contact: z.string().trim().max(120), address: z.string().trim().max(300), notes: z.string().trim().max(2000),
  commissions: z.object({ cash: commissionRuleSchema, deposit: commissionRuleSchema.optional(), creditCard: commissionRuleSchema.optional(), bank: commissionRuleSchema.optional() }),
}).transform((v) => ({
  ...v,
  commissions: (() => {
    const deposit = v.commissions.deposit ?? v.commissions.bank;
    const creditCard = v.commissions.creditCard ?? v.commissions.bank ?? v.commissions.deposit;
    return { cash: v.commissions.cash, ...(deposit ? { deposit } : {}), ...(creditCard ? { creditCard } : {}) };
  })(),
}));
export const reservationOperationsSchema = z.object({
  serviceExecuted: z.boolean().default(false),
  channel: z.enum(salesChannelValues).default('front'),
  sellerHotelId: z.string().max(128), commissionMethod: z.enum(['cash', 'transfer', 'card']).or(z.literal('')).default(''), pickupType: z.enum(['hotel', 'other']), pickupHotelId: z.string().max(128),
  pickupAddress: z.string().trim().max(400), pickupTime: z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), z.literal('')]),
  providerId: z.string().min(1).max(128).refine((id) => !id.includes('/')).optional(),
  notes: z.string().trim().max(2000), diet: z.string().trim().max(1000), automaticEmails: z.boolean().default(true),
}).superRefine((v, ctx) => {
  if (v.pickupType === 'hotel' && !v.pickupHotelId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pickupHotelId'], message: 'Seleccioná un hotel de retiro' });
  if (v.sellerHotelId && !v.commissionMethod) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['commissionMethod'], message: 'Seleccioná el medio de pago de la reserva' });
});
