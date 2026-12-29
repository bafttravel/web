import type { PackageOperations, ReservationOperations } from './types';

export function addonOrigin(source?: string | null) {
  const match = /^(?:pkg|catalog):([\w-]{1,128}):(.+)$/.exec(source ?? '');
  return match ? { packageId: match[1], addonId: match[2] } : null;
}

const normalizeTitle = (title?: string | null) => title?.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');

export function selectedAddonRates(
  extras: readonly { source?: string | null; label?: string | null }[] | null | undefined,
  packageId: string | undefined,
  provider: { providerId: string; name: string; unavailable?: boolean },
  local: PackageOperations['addonProviders'],
  imported?: ReadonlyMap<string, PackageOperations>,
): NonNullable<ReservationOperations['addonProviders']> {
  return (extras ?? []).flatMap((extra, index) => {
    const origin = addonOrigin(extra.source);
    const terms = origin && origin.packageId !== packageId ? imported?.get(origin.packageId)?.addonProviders : local;
    const id = origin?.addonId ?? (extra.source?.startsWith('packageAddon:') ? extra.source.slice(13) : undefined);
    const title = normalizeTitle(extra.label);
    const matches = (terms ?? []).filter(term => id ? term.addonId === id :
      (!extra.source || extra.source === 'manualExtra') && title &&
        [term.title, ...term.aliases ?? []].some(label => normalizeTitle(label) === title));
    // Resolve the service before the provider: an ambiguous old title must never pick a rate.
    if (new Set(matches.map(term => term.addonId)).size !== 1) return [];
    const rates = matches.filter(term => term.providerId === provider.providerId);
    if (rates.length !== 1) return [];
    const { addonId, percent } = rates[0];
    return [{ index, addonId, percent, providerId: provider.providerId, name: provider.name,
      label: extra.label || rates[0].title || 'Adicional', ...(provider.unavailable && { unavailable: true }) }];
  });
}
