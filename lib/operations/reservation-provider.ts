import type { z } from 'zod';
import type { reservationProviderRateSchema } from './schemas';
import type { CommissionRule, ReservationOperations, ReservationOperationsInput } from './types';
import { addonRatesRevision } from './addon-rates.ts';

export type ReservationProviderRateEdit = z.infer<typeof reservationProviderRateSchema>;
export type ReservationOperationDraft = ReservationOperationsInput & { providerRate?: ReservationProviderRateEdit; providerName?: string };

export function sameProviderRule(saved: CommissionRule | null | undefined, proposed: CommissionRule) {
  return saved?.type === proposed.type && saved.value === proposed.value && saved.currency === proposed.currency;
}

export function providerRuleLabel(rule: (Pick<CommissionRule, 'type' | 'value'> & { currency: string }) | null | undefined) {
  if (!rule || !Number.isFinite(rule.value) || !['percent', 'per_person', 'per_booking'].includes(rule.type)) return 'Sin tarifa válida';
  const value = rule.value.toLocaleString('es-AR', { maximumFractionDigits: 4 });
  if (rule.type === 'percent') return `${value}%`;
  return `${value} ${rule.currency} ${rule.type === 'per_person' ? 'por pasajero' : 'por reserva'}`;
}

export function providerRatesRevision(operations: ReservationOperations | undefined) {
  return JSON.stringify([
    operations?.costsComplete === true,
    addonRatesRevision(operations?.addonProviders),
    ...(operations?.providers ?? []).map(({ providerId, rule, zeroCostConfirmed, rateSource, rateBasis }) =>
      [providerId, rule?.type, rule?.value, rule?.currency, zeroCostConfirmed === true, rateSource ?? null, rateBasis ?? null]),
  ]);
}
