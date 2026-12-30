import { reservationExtraLineAmount } from '../reservas/extra-pricing.ts';
import type { BusinessReservation } from './calculations';
import type { ReservationOperations } from './types';

export type ProviderService = {
  label: string; addon: boolean; base: number; net: number; cost: number | null; percent: number | null;
  includedExtras?: string[];
};

// Distribute whole cents by largest remainder; ties follow the original order.
export function distributeSale(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(sum) ||
    weights.some(n => !Number.isSafeInteger(n) || n < 0) || (!sum && total)) return null;
  if (!sum) return weights.map(() => 0);
  const divisor = BigInt(sum);
  const parts = weights.map((weight, index) => {
    const product = BigInt(total) * BigInt(weight);
    return { index, amount: Number(product / divisor), remainder: product % divisor };
  });
  const spare = total - parts.reduce((s, p) => s + p.amount, 0);
  const order = [...parts].sort((a, b) => Number(b.remainder - a.remainder));
  for (let i = 0; i < spare; i++) order[i].amount++;
  return parts.map(part => part.amount);
}

export function addonAllocation(row: BusinessReservation, total: number | null, unbilledExtras: number) {
  const terms = row.operations?.addonProviders;
  const extras = row.selectedExtras ?? [];
  if (!terms?.length || total === null) return null;
  const prices = extras.map(extra => Math.round(reservationExtraLineAmount(extra, row.people)));
  const sum = prices.reduce((a, b) => a + b, 0);
  const base = row.amountTotal - sum;
  if (row.extrasTotalAmount != null && row.extrasTotalAmount !== sum) return null;
  const net = distributeSale(total, [base, ...prices, unbilledExtras]);
  if (!net || new Set(terms.map(t => t.index)).size !== terms.length ||
    terms.some(t => !Number.isInteger(t.index) || !extras[t.index])) return null;
  const lines = terms.map(term => {
    const value = net[term.index + 1];
    const points = Math.round(term.percent * 100);
    const valid = !term.unavailable && extras[term.index] && points >= 0 && points <= 10000 && points / 100 === term.percent;
    const cost = valid ? Math.floor(value / 10000) * points + Math.round((value % 10000) * points / 10000) : null;
    const service: ProviderService = { label: term.label, addon: true, base: prices[term.index], net: value, cost, percent: valid ? term.percent : null };
    return { term, service };
  });
  const includedExtras = extras.flatMap((item, index) => terms.some(term => term.index === index)
    ? [] : [item.label?.trim() || 'Adicional sin nombre']);
  const mainNet = total - lines.reduce((s, line) => s + line.service.net, 0);
  return { lines, mainNet, mainBase: row.amountTotal + unbilledExtras - lines.reduce((s, line) => s + line.service.base, 0),
    unassigned: mainNet - net[0], net, includedExtras };
}

type Provider = ReservationOperations['providers'][number] & {
  amount: number | null; commission: number | null; services: ProviderService[];
};

// The ledger identifies a balance by reservation and provider. Keep each rate
// visible but debit prior payments only once when a provider has several roles.
export function providerAccounts(row: BusinessReservation, main: { amount: number | null; commission: number | null },
  allocation: ReturnType<typeof addonAllocation>) {
  const providers: Provider[] = (row.operations?.providers ?? []).map(p => ({
    ...p, amount: main.amount, commission: main.commission,
    services: allocation ? [{ label: 'Excursión principal', addon: false, base: allocation.mainBase, net: allocation.mainNet,
      includedExtras: allocation.includedExtras,
      cost: main.amount, percent: p.rule?.type === 'percent' ? Math.round((100 - p.rule.value) * 10000) / 10000 : null }] : [],
  }));
  for (const { term, service } of allocation?.lines ?? []) {
    let provider = providers.find(p => p.providerId === term.providerId);
    if (!provider) {
      provider = { providerId: term.providerId, name: term.name, rule: null, amount: 0, commission: 0, services: [] };
      providers.push(provider);
    }
    provider.services.push(service);
    provider.amount = provider.amount === null || service.cost === null ? null : provider.amount + service.cost;
    provider.commission = provider.commission === null || service.cost === null ? null : provider.commission + service.net - service.cost;
  }
  return providers;
}
