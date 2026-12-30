import type { AddonDirectory } from '@/lib/operations/addon-rates';
import { assignmentRevision, conversionRevision, globalAddonSchema, type AddonAssignment, type GlobalAddon, type GlobalAddonInput } from '@/lib/operations/global-addons';
import { providerRuleForCurrency } from '@/lib/operations/provider-terms';
import { providerSplit } from '@/lib/operations/calculations';
import { formatSaleAmount } from '@/lib/utils/currency';
import type { DirectoryState } from './ReservationAddonServices';

export type LocalEntry = NonNullable<AddonDirectory['entries']>[number];
export type Destination = NonNullable<AddonDirectory['packages']>[number];
export type EditorStart = {
  service: GlobalAddonInput;
  original?: GlobalAddon;
  local?: LocalEntry;
  convert?: LocalEntry;
  manual?: boolean;
  showLinks?: boolean;
  toggleActive?: boolean;
};
export const emptyService: GlobalAddonInput = {
  title: '', price: 0, currency: 'ARS', scope: 'per_booking', active: true, favorite: false, providers: [],
};
export const scopeLabel = (scope: GlobalAddonInput['scope']) => scope === 'per_booking' ? 'Por reserva' : 'Por pasajero';
export const salePrice = (price: number, currency: string) => formatSaleAmount(Math.round(price * 100), currency);
export function amounts(price: number, percent: number, currency: string) {
  const gross = Math.round(price * 100);
  const cost = Math.round(gross * Math.round(percent * 100) / 10000);
  return { cost: formatSaleAmount(cost, currency), profit: formatSaleAmount(gross - cost, currency) };
}

export function localService(entry: LocalEntry, directory: DirectoryState): GlobalAddonInput {
  const { packageId, addon, currency } = entry;
  const terms = directory.excursions.get(packageId)?.addonProviders?.filter(t => t.addonId === addon.id) ?? [];
  return { ...emptyService, title: addon.title, price: addon.price, description: addon.description,
    image: addon.image, imageKey: addon.imageKey, scope: addon.scope ?? 'per_person', active: addon.enabled !== false,
    currency: globalAddonSchema.shape.currency.safeParse(currency).data ?? 'ARS',
    providers: terms.map(({ providerId, percent }) => ({ providerId, percent })) };
}

export function localOrigin(entry: LocalEntry, directory: DirectoryState) {
  return { packageId: entry.packageId, addonId: entry.addon.id,
    expected: conversionRevision(entry.addon, directory.excursions.get(entry.packageId)?.addonProviders) };
}

export function getDestinations(directory: DirectoryState) {
  const packages = new Map(directory.packages.map(pkg => [pkg.id, pkg]));
  for (const entry of directory.entries) {
    if (!packages.has(entry.packageId)) packages.set(entry.packageId, {
      id: entry.packageId, title: entry.packageTitle, currency: entry.currency || 'ARS', count: 0,
    });
  }
  return [...packages.values()].sort((a, b) => a.title.localeCompare(b.title, 'es'));
}

export function savedAssignments(directory: DirectoryState, original?: GlobalAddon) {
  const saved = new Map<string, AddonAssignment>();
  if (original) for (const { packageId, addon } of directory.entries) {
    const link = directory.excursions.get(packageId)?.addonLinks?.find(t => t.addonId === addon.id && t.globalId === original.id);
    if (link) saved.set(packageId, { packageId, expected: assignmentRevision(link, addon.enabled !== false),
      enabled: addon.enabled !== false, price: link.price, overrides: link.overrides ?? [] });
  }
  return saved;
}

export function commercialRows(service: GlobalAddonInput, directory: DirectoryState, local?: LocalEntry) {
  const config = local && directory.excursions.get(local.packageId);
  const independent = !local || config?.addonProviders?.some(t => t.addonId === local.addon.id && t.independent);
  const ids = new Set([...service.providers.map(t => t.providerId), ...(!independent ? config?.providerIds ?? [] : [])]);
  return [...ids].map(id => {
    const party = directory.parties.get(id);
    const term = service.providers.find(t => t.providerId === id);
    const rule = !term && config ? providerRuleForCurrency(config.providers?.find(t => t.providerId === id), service.currency) : null;
    const percent = term?.percent ?? (rule?.type === 'percent' ? Math.round((100 - rule.value) * 100) / 100 : undefined);
    const split = rule?.type === 'percent' ? providerSplit(rule, Math.round(service.price * 100), 1, service.currency) : null;
    const usualAmounts = split && !split.issue ? { cost: formatSaleAmount(split.amount, service.currency),
      profit: formatSaleAmount(split.commission, service.currency) } : null;
    return { id, name: party?.name || 'Proveedor sin nombre', active: !!party?.active, percent, usual: !term, usualAmounts };
  });
}
