import { z } from 'zod';
import type { PackageOperations } from './types';

const id = z.string().regex(/^[\w-]{1,128}$/);
const amount = z.number().positive().max(999999999).refine(n => Math.round(n * 100) / 100 === n);
const rates = z.array(z.object({
  providerId: z.string().min(1).max(128).refine(value => !value.includes('/')),
  percent: z.number().min(0).max(100).refine(n => Math.round(n * 100) / 100 === n),
})).max(30).refine(rows => new Set(rows.map(row => row.providerId)).size === rows.length);

export const globalAddonSchema = z.object({
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().max(400).optional(),
  image: z.union([z.literal(''), z.string().max(2048).url().startsWith('https://'), z.string().max(2048).regex(/^\/[^/]/)]).optional(),
  imageKey: z.string().max(1024).nullable().optional(),
  price: amount,
  currency: z.enum(['ARS', 'BRL', 'USD', 'EUR']),
  scope: z.enum(['per_booking', 'per_person']),
  active: z.boolean(),
  favorite: z.boolean(),
  providers: rates.refine(rows => rows.length > 0),
});
export const localAddonSchema = globalAddonSchema.extend({ providers: rates, independent: z.boolean(), exclusive: z.boolean() })
  .refine(data => !data.independent || data.providers.length > 0);
export const assignmentSchema = z.object({
  packageId: id, enabled: z.boolean(), price: amount.optional(), overrides: rates, expected: z.string().max(16000).optional(),
  adopt: z.object({ addonId: z.string().min(1).max(128), expected: z.string().max(16000) }).optional(),
}).refine(row => !row.adopt || row.expected === undefined);
export type AddonAssignment = z.infer<typeof assignmentSchema>;
export const addonLinksSchema = z.array(z.object({
  addonId: z.string().min(1).max(128),
  globalId: id,
  version: z.number().int().positive(),
  price: amount.optional(),
  overrides: rates.optional(),
  active: z.boolean().optional(),
  currency: globalAddonSchema.shape.currency.optional(),
})).max(20).refine(rows => new Set(rows.map(t => t.addonId)).size === rows.length &&
  new Set(rows.map(t => t.globalId)).size === rows.length);
export type AddonLink = z.infer<typeof addonLinksSchema>[number];
export type GlobalAddonInput = z.infer<typeof globalAddonSchema>;
export type GlobalAddon = GlobalAddonInput & { id: string; version: number; uses?: number };
export type LinkableAddon = {
  id: string; title: string; price: number; scope?: GlobalAddon['scope']; enabled?: boolean;
  globalInactive?: boolean; globalCurrency?: GlobalAddon['currency']; exclusive?: boolean;
  description?: string; image?: string; imageKey?: string | null;
};

export type AddonDeletion = {
  token: string; deletedAt: string; deletedBy: string; active: boolean;
};
/** Only private operations store removed items. Their provider terms remain available to historical sales. */
export type ArchivedAddon = {
  item: LinkableAddon; position: number; currency: string; link?: AddonLink;
  deletion?: AddonDeletion; // Unlinked excursions have no pending deletion to restore.
};
export type DeletedGlobal = GlobalAddon & { deletion?: AddonDeletion & { packageIds: string[] } };
export type TrashItem = AddonDeletion & {
  key: string; title: string; price: number; currency: string; excursions: string[];
  globalId?: string; packageId?: string; addonId?: string; uses?: number;
};
export function availableAddonIds(items: LinkableAddon[], links: AddonLink[]) {
  return items.filter(item => item.enabled !== false || links.some(link => link.addonId === item.id)).map(item => item.id);
}

// Reserved namespace in the commercial source index. No public excursion is created.
export const globalSourceId = (id: string) => `@global-${id}`;
export const globalIdFromSource = (source: string) => /^@global-([\w-]{1,128})$/.exec(source)?.[1];
export const globalKey = (id: string) => `global:${id}`;

type Terms = NonNullable<PackageOperations['addonProviders']>;
export const addonName = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
export function conversionRevision(item: LinkableAddon, terms: Terms = []) {
  return JSON.stringify([item.title, item.price, item.scope ?? 'per_person',
    item.enabled !== false, !!item.exclusive, item.description ?? '', item.image ?? '', item.imageKey ?? null,
    terms.filter(t => t.addonId === item.id).map(t => [t.providerId, t.percent, !!t.independent])]);
}
export function assignmentRevision(link: AddonLink, enabled: boolean) {
  return JSON.stringify([link.addonId, link.version, enabled, link.price,
    (link.overrides ?? []).map(t => [t.providerId, t.percent])]);
}

export function newLinkedAddon(id: string, service: GlobalAddon): LinkableAddon {
  return { id, enabled: true, title: service.title, price: service.price, description: service.description ?? '',
    image: service.image ?? '', imageKey: service.imageKey ?? null };
}

// Excursions can supply their own photo or description. Only propagate inherited values.
export function updateLinkedMedia(item: LinkableAddon, before: GlobalAddon, after: GlobalAddon) {
  return {
    ...item,
    ...((item.description ?? '') === (before.description ?? '') && before.description !== after.description &&
      { description: after.description ?? '' }),
    ...((item.image ?? '') === (before.image ?? '') && before.image !== after.image &&
      { image: after.image ?? '', imageKey: after.imageKey ?? null }),
  };
}
export function globalTerms(service: GlobalAddon, addonId = service.id, overrides: AddonLink['overrides'] = [],
  previous: Terms = [], oldTitle?: string): Terms {
  const aliases = new Set(previous.filter(t => t.addonId === addonId).flatMap(t => [...t.aliases ?? [], t.title ?? '']));
  if (oldTitle) aliases.add(oldTitle);
  aliases.delete(service.title);
  aliases.delete('');
  return service.providers.map(({ providerId, percent }) => ({
    addonId, providerId, title: service.title, aliases: [...aliases], independent: true,
    percent: overrides.find(t => t.providerId === providerId)?.percent ?? percent,
  }));
}

export function globalCatalog(service: GlobalAddon): PackageOperations {
  return { providers: [], hotels: [], costsComplete: false, globalAddon: service, addonProviders: globalTerms(service) };
}

/** Both the excursion editor and global changes publish exactly the same public fields and private terms. */
export function applyGlobalLink<T extends LinkableAddon>(items: T[], operations: Pick<PackageOperations, 'addonLinks' | 'addonProviders'>,
  link: AddonLink, service: GlobalAddon) {
  const old = items.find(item => item.id === link.addonId);
  if (!old || link.globalId !== service.id) throw new Error('Revisá el vínculo del adicional global.');
  const overrides = link.overrides?.filter(t => service.providers.some(p => p.providerId === t.providerId)) ?? [];
  const nextLink = { ...link, overrides, version: service.version, active: service.active, currency: service.currency };
  const previous = operations.addonProviders ?? [];
  const terms = globalTerms(service, old.id, overrides, previous, old.title);
  return {
    addons: items.map(item => item !== old ? item : { ...item, title: service.title, price: link.price ?? service.price,
      scope: service.scope, globalInactive: !service.active, globalCurrency: service.currency, exclusive: false }),
    addonLinks: [...(operations.addonLinks ?? []).filter(t => t.addonId !== old.id), nextLink],
    addonProviders: [...previous.filter(t => t.addonId !== old.id), ...terms],
  };
}

export function manualGlobalAddon(input: { title: string; price: number; scope?: GlobalAddon['scope'];
  choice?: { providerId: string; manualPercent?: number } | null; catalogKey?: string }, currency: string) {
  const result = globalAddonSchema.safeParse({
    title: input.title, price: input.price, currency: currency.toUpperCase(), scope: input.scope ?? 'per_booking',
    active: true, favorite: false, providers: [{ providerId: input.choice?.providerId, percent: input.choice?.manualPercent }],
  });
  if (input.catalogKey || !result.success) throw new Error('Para guardar en el catálogo, indicá un nombre de hasta 80 caracteres, precio, proveedor y porcentaje.');
  return result.data;
}
