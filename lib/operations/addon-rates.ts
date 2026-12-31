import type { Counterparty, PackageOperations, ReservationOperations } from './types';
import { globalKey, globalSourceId, manualGlobalAddon, type GlobalAddon, type LinkableAddon } from './global-addons.ts';

export type AddonChoice = { providerId: string; manualPercent?: number; expectedPercent?: number };
export const MAX_RESERVATION_ADDONS = 20;
export type AddonRates = NonNullable<ReservationOperations['addonProviders']>;
export type AddonParty = Pick<Counterparty, 'name' | 'kind' | 'active'>;
export type AddonCatalog = Pick<PackageOperations, 'addonProviders' | 'addonLinks' | 'globalAddon' | 'exclusiveAddonIds' | 'availableAddonIds'> & {
  archivedAddons?: { link?: { addonId: string; globalId: string } }[];
};
export type AddonDirectory = {
  providers: Array<{ id: string; name: string; active: boolean }>;
  excursions: Array<AddonCatalog & { id: string; providerIds?: string[]; providers?: PackageOperations['providers'] }>;
  packages?: Array<{ id: string; title: string; currency: string; count: number; visible?: boolean }>;
  globals?: GlobalAddon[];
  trash?: import('./global-addons').TrashItem[];
  entries?: Array<{ packageId: string; packageTitle: string; currency?: string;
    addon: LinkableAddon }>;
};
export function reservationCatalogEntries(entries: NonNullable<AddonDirectory['entries']>, globals: GlobalAddon[],
  configs: ReadonlyMap<string, AddonCatalog>, packageId?: string, currency?: string) {
  const byId = new Map(globals.map(item => [item.id, item]));
  const linked = new Set<string>();
  const rows = entries.flatMap(entry => {
    const { packageId: source, addon } = entry;
    if (!addon.title || !(addon.price > 0)) return [];
    const current = source === packageId;
    const link = configs.get(source)?.addonLinks?.find(row => row.addonId === addon.id);
    // Hiding a linked service on the public page keeps its local terms in the admin catalog.
    if ((!link && addon.enabled === false) || (!current && (link || addon.exclusive))) return [];
    const global = link && byId.get(link.globalId);
    if (link && (!global?.active || currency && global.currency !== currency.toUpperCase())) return [];
    if (global) linked.add(global.id);
    return [{ ...entry, current, global, key: `${current ? 'pkg' : 'catalog'}:${source}:${addon.id}` }];
  });
  for (const global of globals) {
    if (!global.active || linked.has(global.id) || currency && global.currency !== currency.toUpperCase()) continue;
    rows.push({ packageId: globalSourceId(global.id), packageTitle: 'Catálogo global', addon: global,
      key: globalKey(global.id), global, current: false });
  }
  return rows.sort((a, b) => Number(!!b.global?.favorite) - Number(!!a.global?.favorite) ||
    (b.global?.uses ?? 0) - (a.global?.uses ?? 0) || Number(b.current) - Number(a.current) ||
    Number(!!b.global) - Number(!!a.global) || a.addon.title.localeCompare(b.addon.title, 'es'));
}
type RateContext = {
  parties?: ReadonlyMap<string, AddonParty>;
  previous?: AddonRates;
  choices?: ReadonlyMap<number, AddonChoice | null>;
  validate?: boolean;
};

export function addonOrigin(source?: string | null) {
  const global = /^global:([\w-]{1,128})$/.exec(source ?? '');
  if (global) return { packageId: globalSourceId(global[1]), addonId: global[1] };
  const match = /^(?:pkg|catalog):([\w-]{1,128}):(.+)$/.exec(source ?? '');
  return match ? { packageId: match[1], addonId: match[2] } : null;
}

export function serviceIdentity(source: string | null | undefined, packageId: string | undefined, catalogs: ReadonlyMap<string, AddonCatalog>) {
  const origin = addonOrigin(source);
  const id = origin?.addonId ?? (source?.startsWith('packageAddon:') ? source.slice(13) : '');
  if (!id) return '';
  const owner = origin?.packageId ?? packageId ?? '';
  const config = catalogs.get(owner);
  const link = config?.addonLinks?.find(t => t.addonId === id) ?? config?.archivedAddons?.find(t => t.link?.addonId === id)?.link;
  return link ? globalKey(link.globalId) : source?.startsWith('global:') ? source : `pkg:${owner}:${id}`;
}

/** When starting a new sale, resolve the destination's exceptions even if the original was sold before conversion. */
export function globalOfferForSale(identity: string, packageId: string | undefined,
  catalogs: ReadonlyMap<string, AddonCatalog>, globals: readonly GlobalAddon[]) {
  if (!identity.startsWith('global:')) return;
  const service = globals.find(row => globalKey(row.id) === identity);
  if (!service?.active) return;
  const link = packageId && catalogs.get(packageId)?.addonLinks?.find(row => row.globalId === service.id);
  return {
    catalogKey: link ? `pkg:${packageId}:${link.addonId}` : identity,
    title: service.title, price: link ? link.price ?? service.price : service.price, scope: service.scope,
  };
}

/** Availability only restricts new selections. An archive never invalidates a historical balance. */
export function validateNewServices(extras: readonly { source?: string | null; label?: string | null }[], packageId: string | undefined,
  currency: string, catalogs: ReadonlyMap<string, AddonCatalog>, from = 0) {
  const used = new Set<string>();
  const globals: string[] = [];
  const local = catalogs.get(packageId ?? '');
  extras.forEach((extra, index) => {
    const source = index < from ? addonEditSource(extra, local?.addonProviders) : extra.source;
    const identity = serviceIdentity(source, packageId, catalogs);
    if (!identity) return;
    if (index >= from) {
      const origin = addonOrigin(source);
      const owner = origin?.packageId ?? packageId ?? '';
      const config = catalogs.get(owner);
      const addonId = origin?.addonId ?? source?.slice(13);
      if (addonId && config?.availableAddonIds && !config.availableAddonIds.includes(addonId))
        throw new Error('El adicional ya no está disponible. Actualizá el catálogo.');
      if (origin && owner !== packageId && config?.exclusiveAddonIds?.includes(origin.addonId))
        throw new Error('Este adicional es exclusivo de otra excursión.');
      if (identity.startsWith('global:')) {
        const globalId = identity.slice(7);
        const service = config?.globalAddon ?? config?.addonLinks?.find(t => t.globalId === globalId);
        if (!service?.active || service.currency !== currency.toUpperCase())
          throw new Error('El adicional global está inactivo o tiene otra moneda. Actualizá el catálogo.');
        if (used.has(identity)) throw new Error('Este adicional global ya está en la reserva.');
        if (owner !== packageId && (!config?.globalAddon || local?.addonLinks?.some(t => t.globalId === globalId)))
          throw new Error('El adicional tiene condiciones de otra excursión. Quitalo y volvé a elegirlo del catálogo para usar la tarifa vigente.');
        globals.push(globalId);
      }
    }
    used.add(identity);
  });
  return globals;
}

export function importedPackageIds(extras: readonly { source?: string | null }[], packageId?: string) {
  return [...new Set(extras.flatMap(extra => {
    const id = addonOrigin(extra.source)?.packageId;
    return id && id !== packageId ? [id] : [];
  }))];
}

export function addonChoice(rate?: AddonRates[number]): AddonChoice | null {
  if (!rate?.independent || !rate.providerId) return null;
  return { providerId: rate.providerId, ...(rate.manual ? { manualPercent: rate.percent } : { expectedPercent: rate.percent }) };
}

/** Promote only after the manual choice and its draft revision were validated. */
export function promoteManualService<T extends { source?: string | null }>(input: Parameters<typeof manualGlobalAddon>[0],
  currency: string, id: string, extras: T[], rates: AddonRates, index: number) {
  const service = { ...manualGlobalAddon(input, currency), id, version: 1, uses: 1 };
  const rate = rates.find(t => t.index === index);
  if (!rate?.manual || rate.unavailable || rate.providerId !== service.providers[0].providerId ||
    rate.percent !== service.providers[0].percent || extras[index]?.source !== 'manualService')
    throw new Error('Revisá el proveedor y el porcentaje del adicional manual.');
  extras[index] = { ...extras[index], source: globalKey(id) };
  rate.addonId = id;
  delete rate.manual;
  return service;
}

/** Compare the rates shown in the draft with those resolved inside the transaction. */
export function addonRatesRevision(rates: AddonRates = []) {
  return JSON.stringify(rates.map(t => [t.index, t.addonId, t.providerId, t.percent, !!t.independent, !!t.manual, !!t.unavailable]));
}

export function assertAddonRates(rates: AddonRates, expected?: string) {
  if (expected !== undefined && expected !== addonRatesRevision(rates))
    throw new Error('Cambiaron las tarifas de los adicionales. Actualizá el catálogo y revisá los importes.');
}

export function reindexAddonRates(previous: AddonRates = [], removed?: number) {
  return previous.filter(t => t.index !== removed).map(t => removed !== undefined && t.index > removed ? { ...t, index: t.index - 1 } : t);
}

const normalizeTitle = (title?: string | null) => title?.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');

export function matchingAddonRates(extra: { source?: string | null; label?: string | null }, terms: PackageOperations['addonProviders']) {
  const id = addonOrigin(extra.source)?.addonId ?? (extra.source?.startsWith('packageAddon:') ? extra.source.slice(13) : undefined);
  const title = normalizeTitle(extra.label);
  const matches = (terms ?? []).filter(term => id ? term.addonId === id :
    (!extra.source || extra.source === 'manualExtra') && title &&
    [term.title, ...term.aliases ?? []].some(label => normalizeTitle(label) === title));
  return new Set(matches.map(term => term.addonId)).size === 1 ? matches : [];
}

/** Resolve older lines by their saved title before the operator changes it. */
export function addonEditSource(extra: { source?: string | null; label?: string | null }, terms: PackageOperations['addonProviders'],
  rate?: AddonRates[number]) {
  if (extra.source && extra.source !== 'manualExtra') return extra.source;
  if (rate?.manual) return 'manualService';
  const id = rate?.addonId || matchingAddonRates(extra, terms)[0]?.addonId;
  return id ? `packageAddon:${id}` : 'manualService';
}

/** A reservation only needs directory entries for the services it includes. */
export function addonPartyIds(extras: readonly { source?: string | null; label?: string | null }[], packageId: string | undefined,
  local: AddonCatalog | undefined, imported: ReadonlyMap<string, AddonCatalog>) {
  return extras.flatMap(extra => {
    const origin = addonOrigin(extra.source);
    const config = origin && origin.packageId !== packageId ? imported.get(origin.packageId) : local;
    return matchingAddonRates(extra, config?.addonProviders).filter(t => t.independent).map(t => t.providerId);
  });
}

export function selectedAddonRates(
  extras: readonly { source?: string | null; label?: string | null }[] | null | undefined,
  packageId: string | undefined,
  provider: { providerId: string; name: string; unavailable?: boolean } | undefined,
  local: PackageOperations['addonProviders'],
  imported?: ReadonlyMap<string, AddonCatalog>,
  context: RateContext = {},
): AddonRates {
  return (extras ?? []).flatMap<AddonRates[number]>((extra, index) => {
    const origin = addonOrigin(extra.source);
    const terms = origin && origin.packageId !== packageId ? imported?.get(origin.packageId)?.addonProviders : local;
    const saved = context.previous?.find(rate => rate.index === index);
    const old = saved?.independent ? saved : undefined;
    // Legacy sales may only have the original ID on their saved rate. A later link can reuse the title.
    const source = saved?.addonId && (!extra.source || extra.source === 'manualExtra') ? `packageAddon:${saved.addonId}` : extra.source;
    const matches = old?.manual ? [] : matchingAddonRates({ source, label: extra.label }, terms);
    const explicit = context.choices?.has(index);
    const choice = context.choices?.get(index);
    const manual = (!extra.source || extra.source === 'manualExtra' || extra.source === 'manualService') && !matches.length;
    const manualPercent = choice?.manualPercent ?? (!explicit && old?.manual ? old.percent : undefined);
    const independent = matches.filter(t => t.independent);
    const check = context.validate && explicit;
    if (check && manualPercent !== undefined && !manual) throw new Error('No se puede modificar la tarifa de catálogo desde una venta.');
    if (check && old?.independent && !old.manual && !terms)
      throw new Error('No se encontró la configuración original del servicio. Revisá la excursión de origen.');
    if (independent.length || manualPercent !== undefined || (!explicit && old && !terms)) {
      const fixed = manual && manualPercent !== undefined;
      const active = independent.filter(t => {
        const party = context.parties?.get(t.providerId);
        return party?.kind === 'provider' && party.active;
      });
      // A conversion can turn an explicit excursion tariff into an independent one.
      const converted = saved && independent.find(t => t.addonId === saved.addonId && t.providerId === saved.providerId);
      const providerId = choice?.providerId || (!explicit && (old?.providerId || converted?.providerId)) || (active.length === 1 ? active[0].providerId : '');
      const rate = independent.find(t => t.providerId === providerId);
      const party = context.parties?.get(providerId);
      const unavailable = !providerId || party?.kind !== 'provider' || !party.active || (!fixed && !rate);
      if (check && unavailable) throw new Error(`Elegí un proveedor activo para «${extra.label}».`);
      const percent = fixed ? manualPercent : rate?.percent ?? old?.percent ?? 0;
      if (check && choice?.expectedPercent !== undefined && choice.expectedPercent !== percent)
        throw new Error('Cambió la tarifa del adicional. Actualizá la venta antes de guardar.');
      return [{ index, addonId: rate?.addonId ?? independent[0]?.addonId ?? old?.addonId ?? `manual:${index}`,
        providerId, name: party?.name || old?.name || 'Proveedor por elegir', percent, independent: true,
        ...(fixed && { manual: true }), ...(unavailable && { unavailable: true }), label: extra.label || rate?.title || 'Adicional' }];
    }
    if (check && choice?.providerId) throw new Error('Cambió la modalidad del adicional. Revisá la selección.');
    if (!provider) return [];
    const rates = matches.filter(term => term.providerId === provider.providerId);
    if (rates.length !== 1) return [];
    const { addonId, percent } = rates[0];
    return [{ index, addonId, percent, providerId: provider.providerId, name: provider.name,
      label: extra.label || rates[0].title || 'Adicional', ...(provider.unavailable && { unavailable: true }) }];
  });
}
