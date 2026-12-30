import { reservationExtraUnitAmount } from '../reservas/extra-pricing.ts';
import { addonEditSource, serviceIdentity, type AddonCatalog, type AddonRates } from './addon-rates.ts';
import type { GlobalAddonInput } from './global-addons';

type HistorySale = {
  id: string; packageId?: string; experienceId?: string; packageTitle?: string; experienceTitle?: string;
  currency?: string; people?: number; date?: string; operations?: { addonProviders?: AddonRates };
  selectedExtras?: Array<Parameters<typeof reservationExtraUnitAmount>[0] & { code?: string }> | null;
};
export type ManualHistoryItem = {
  reservationId: string; index: number; date: string; packageId: string; packageTitle: string;
  title: string; price: number; currency: string; scope: GlobalAddonInput['scope']; providers: GlobalAddonInput['providers'];
};
export type AddonHistory = { manual: ManualHistoryItem[]; uses: Record<string, number> };

/** Count a service once per reservation, including sales predating a conversion. Never return passenger data. */
export function addonHistory(sales: HistorySale[], configs: ReadonlyMap<string, AddonCatalog>): AddonHistory {
  const manual: ManualHistoryItem[] = [];
  const uses: Record<string, number> = {};
  for (const sale of sales) {
    if (!Array.isArray(sale.selectedExtras)) continue;
    const packageId = sale.packageId || sale.experienceId || '';
    const seen = new Set<string>();
    sale.selectedExtras.forEach((extra, index) => {
      if (!extra || (extra.code !== 'manualExtra' && extra.code !== 'packageAddon' &&
        extra.source !== 'manualService' && extra.source !== 'manualExtra' && !serviceIdentity(extra.source, packageId, configs))) return;
      const rate = sale.operations?.addonProviders?.find(t => t.index === index);
      const source = addonEditSource(extra, configs.get(packageId)?.addonProviders, rate);
      const identity = serviceIdentity(source, packageId, configs);
      if (identity) { seen.add(identity); return; }
      if (source !== 'manualService' || extra.code === 'packageAddon') return;
      const unit = reservationExtraUnitAmount(extra, Number(sale.people) || 1);
      manual.push({ reservationId: sale.id, index, packageId, packageTitle: sale.packageTitle || sale.experienceTitle || packageId,
        date: String(sale.date || ''), title: String(extra.label || 'Adicional sin nombre'), currency: String(sale.currency || 'ARS').toUpperCase(),
        price: Number.isFinite(unit) ? Math.round(unit) / 100 : 0, scope: extra.scope === 'per_person' ? 'per_person' : 'per_booking',
        providers: rate?.providerId && rate.manual ? [{ providerId: rate.providerId, percent: rate.percent }] : [] });
    });
    for (const id of seen) uses[id] = (uses[id] ?? 0) + 1;
  }
  return { manual: manual.sort((a, b) => b.date.localeCompare(a.date)), uses };
}
