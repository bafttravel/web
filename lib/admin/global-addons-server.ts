import { FieldValue, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { appendAuditEvent } from './audit-server.ts';
import type { AuditActor } from './audit';
import { enqueueCommercialSync } from '../operations/commercial-sync-server.ts';
import { addonName, applyGlobalLink, assignmentRevision, assignmentSchema, availableAddonIds, conversionRevision, globalAddonSchema, globalSourceId,
  localAddonSchema, newLinkedAddon, updateLinkedMedia, type AddonLink, type DeletedGlobal, type GlobalAddon, type LinkableAddon } from '../operations/global-addons.ts';
import { MAX_PACKAGE_ADDONS, normalizePackageAddons } from '../packages/package-addons.ts';
import type { PackageOperations } from '../operations/types';

const id = z.string().regex(/^[\w-]{1,128}$/);
const origin = z.object({ packageId: id, addonId: z.string().min(1).max(128), expected: z.string().max(16000) });
export const saveLocalSchema = z.object({ local: origin, service: localAddonSchema });
export const saveGlobalSchema = z.object({
  service: globalAddonSchema,
  id: id.optional(), version: z.number().int().positive().optional(),
  convert: origin.optional(),
  assignments: z.array(assignmentSchema).refine(rows => new Set(rows.map(t => t.packageId)).size === rows.length).optional(),
}).refine(data => !!data.id === !!data.version && !(data.id && data.convert) &&
  !data.assignments?.some(row => row.packageId === data.convert?.packageId ||
    row.overrides.some(rate => !data.service.providers.some(p => p.providerId === rate.providerId))));

// The audit sanitizer caps each array at 20 entries. A service can have 30 providers.
function auditService(service: GlobalAddon) {
  const { providers, ...fields } = globalAddonSchema.parse(service);
  return { ...fields, version: service.version, providers: providers.slice(0, 20),
    ...(providers.length > 20 && { 'providers.21': providers.slice(20) }) };
}

export function createGlobalService(db: Firestore, tx: Transaction, actor: AuditActor, service: GlobalAddon) {
  const ref = db.collection('globalAddons').doc(service.id);
  tx.create(ref, { ...service, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  appendAuditEvent(db, tx, actor, { module: 'extras', action: 'create', recordId: ref.id, label: service.title, after: auditService(service) });
}

export function registerServiceUses(db: Firestore, tx: Transaction, ids: string[]) {
  for (const id of new Set(ids)) tx.update(db.collection('globalAddons').doc(id), { uses: FieldValue.increment(1) });
}

export function checkedOriginal(items: LinkableAddon[], ops: PackageOperations, source: z.infer<typeof origin>) {
  const raw = items.find(row => row.id === source.addonId);
  const item = normalizePackageAddons(raw ? [raw] : [])[0];
  if (!item || ops.addonLinks?.some(row => row.addonId === item.id) ||
    conversionRevision(item, ops.addonProviders) !== source.expected)
    throw new Error('El adicional cambió o ya está vinculado. Volvé a seleccionarlo.');
  return item;
}

export type PackageChange = {
  doc: DocumentSnapshot; pkg: DocumentSnapshot; addons: LinkableAddon[];
  addonProviders: PackageOperations['addonProviders']; addonLinks: AddonLink[]; sync: boolean;
  archivedAddons?: PackageOperations['archivedAddons'];
};
export function writePackage(db: Firestore, tx: Transaction, actor: AuditActor, change: PackageChange) {
  const { doc, pkg, addons, addonProviders, addonLinks } = change;
  const fields = { addonProviders, addonLinks, globalAddonIds: addonLinks.map(t => t.globalId),
    exclusiveAddonIds: addons.filter(t => t.exclusive).map(t => t.id), availableAddonIds: availableAddonIds(addons, addonLinks),
    ...(change.archivedAddons && { archivedAddons: change.archivedAddons }) };
  tx.update(pkg.ref, { addons, updatedAt: FieldValue.serverTimestamp() });
  tx.set(doc.ref, { ...(!doc.exists && { hotels: [], providers: [], costsComplete: false }),
    ...fields, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const sync = change.sync ? enqueueCommercialSync(db, tx, 'excursion', doc.id, actor) : undefined;
  appendAuditEvent(db, tx, actor, { module: 'excursions', action: 'update', recordId: doc.id,
    label: String(pkg.get('titulo') || doc.id), before: { addons: pkg.get('addons'), operations: doc.data() },
    after: { addons, operations: { ...doc.data(), ...fields } } }, sync);
}

/** Edit one local service without replacing unrelated excursion fields or changing its identity. */
export async function saveLocalService(db: Firestore, actor: AuditActor, { local, service }: z.infer<typeof saveLocalSchema>) {
  return db.runTransaction(async tx => {
    const [pkg, doc] = await tx.getAll(db.collection('paquetes').doc(local.packageId), db.collection('packageOperations').doc(local.packageId));
    if (!pkg.exists || String(pkg.get('moneda') || 'ARS').toUpperCase() !== service.currency)
      throw new Error('La excursión cambió. Actualizá el catálogo.');
    const items = (pkg.get('addons') ?? []) as LinkableAddon[];
    const ops = (doc.data() ?? {}) as PackageOperations;
    const old = checkedOriginal(items, ops, local);
    const previous = (ops.addonProviders ?? []).filter(t => t.addonId === old.id);
    if (!service.independent && service.providers.some(row => !ops.providers?.some(p => p.providerId === row.providerId)))
      throw new Error('Revisá los proveedores de la excursión.');
    const aliases = [...new Set([old.title, ...previous.flatMap(row => row.aliases ?? [])])].filter(name => name && name !== service.title);
    const terms = service.providers.map(row => ({ ...row, title: service.title, addonId: old.id, aliases,
      ...(service.independent && { independent: true as const }) }));
    const sync = !isDeepStrictEqual(previous.map(t => [t.providerId, t.percent, !!t.independent]),
      terms.map(t => [t.providerId, t.percent, !!t.independent]));
    if (service.providers.length && (sync || !old.enabled && service.active)) {
      const parties = await tx.getAll(...service.providers.map(row => db.collection('counterparties').doc(row.providerId)));
      if (parties.some(p => p.get('kind') !== 'provider' || !p.get('active'))) throw new Error('Elegí proveedores activos.');
    }
    const addons = items.map(item => item.id !== old.id ? item : { ...item, title: service.title, price: service.price,
      scope: service.scope, exclusive: service.exclusive, enabled: service.active, description: service.description ?? old.description,
      image: service.image ?? old.image, imageKey: service.imageKey === undefined ? old.imageKey ?? null : service.imageKey });
    writePackage(db, tx, actor, { doc, pkg, addons, addonLinks: ops.addonLinks ?? [], sync,
      addonProviders: [...(ops.addonProviders ?? []).filter(t => t.addonId !== old.id), ...terms] });
  });
}

/** Keep the public price and private rates atomic across linked excursions, including conversions. */
export async function saveGlobalService(db: Firestore, actor: AuditActor, input: z.infer<typeof saveGlobalSchema>) {
  const { convert, service } = input;
  const ref = input.id ? db.collection('globalAddons').doc(input.id) : db.collection('globalAddons').doc();
  const configs = db.collection('packageOperations');
  return db.runTransaction(async tx => {
    const existing = input.id ? (await tx.get(ref)).data() as DeletedGlobal | undefined : undefined;
    if (input.id && (!existing || existing.deletion || existing.version !== input.version))
      throw new Error('El servicio cambió. Actualizá el catálogo antes de guardar.');
    const next = { ...(existing && globalAddonSchema.parse(existing)), ...service, id: ref.id,
      version: (existing?.version ?? 0) + 1, uses: existing?.uses ?? 0 };
    const ratesChanged = !isDeepStrictEqual(existing?.providers, next.providers);
    const publish = ratesChanged || existing?.title !== next.title || existing?.price !== next.price ||
      existing?.description !== next.description || existing?.image !== next.image ||
      existing?.active !== next.active || existing?.scope !== next.scope || existing?.currency !== next.currency;
    const assignments = new Map(input.assignments?.map(row => [row.packageId, row]));
    const providers = await tx.getAll(...next.providers.map(row => db.collection('counterparties').doc(row.providerId)));
    if ((ratesChanged || next.active && !existing?.active || assignments.size) && providers.some(doc => doc.get('kind') !== 'provider' || !doc.get('active')))
      throw new Error('Elegí proveedores activos para este servicio.');
    const linked = existing && publish ? (await tx.get(configs.where('globalAddonIds', 'array-contains', ref.id))).docs : [];
    if (linked.length && existing && existing.currency !== next.currency)
      throw new Error('La moneda debe coincidir con las excursiones vinculadas. Creá otro servicio para la nueva moneda.');
    const targets = new Set(assignments.keys());
    if (convert) targets.add(convert.packageId);
    for (const doc of linked) targets.delete(doc.id);
    const affected = [...linked, ...(targets.size ? await tx.getAll(...Array.from(targets, id => configs.doc(id))) : [])];
    const packages = affected.length ? await tx.getAll(...affected.map(doc => db.collection('paquetes').doc(doc.id)),
      { fieldMask: ['addons', 'moneda', 'titulo'] }) : [];
    const changes = affected.flatMap((doc, index) => {
      const pkg = packages[index];
      const requested = assignments.get(doc.id);
      const source = convert?.packageId === doc.id ? convert : undefined;
      if (!pkg.exists && !source && !requested) return [];
      if (!pkg.exists || String(pkg.get('moneda') || 'ARS').toUpperCase() !== next.currency)
        throw new Error(`Revisá la moneda de la excursión «${pkg.get('titulo') || doc.id}». Debe ser ${next.currency}.`);
      let items = (pkg.get('addons') ?? []) as LinkableAddon[];
      const ops = (doc.data() ?? {}) as PackageOperations;
      const previous = ops.addonLinks?.find(t => t.globalId === ref.id);
      // A fresh link must never overwrite the private rates of a previously detached one.
      const newId = ops.archivedAddons?.some(t => t.item.id === `addon-${ref.id}`) ? `addon-${crypto.randomUUID()}` : `addon-${ref.id}`;
      let link = previous;
      const old = previous && items.find(t => t.id === previous.addonId);
      if (source) {
        const item = checkedOriginal(items, ops, source);
        link = { globalId: ref.id, addonId: source.addonId, version: next.version };
        items = items.map(row => row.id !== item.id ? row : { ...row,
          ...(next.description !== undefined && { description: next.description }),
          ...(next.image !== undefined && { image: next.image, imageKey: next.imageKey ?? null }) });
      } else if (requested) {
        if (requested.expected !== (previous && assignmentRevision(previous, old?.enabled !== false)))
          throw new Error('Cambiaron las condiciones de una excursión. Actualizá el catálogo y revisá los vínculos.');
        if (requested.adopt) {
          const item = checkedOriginal(items, ops, { ...requested.adopt, packageId: doc.id });
          const matches = normalizePackageAddons(items).filter(t => addonName(t.title) === addonName(next.title));
          if (matches.length !== 1 || matches[0].id !== item.id)
            throw new Error('Revisá el nombre del adicional local antes de vincularlo al global.');
          if (ops.addonProviders?.some(t => t.addonId === item.id && !next.providers.some(p => p.providerId === t.providerId)))
            throw new Error(`Agregá al global los proveedores del servicio de «${pkg.get('titulo') || doc.id}» antes de vincularlo.`);
          items = items.map(row => row.id !== item.id ? row : { ...row, title: item.title,
            description: item.description || next.description || '', image: item.image || next.image || '',
            imageKey: item.image ? item.imageKey ?? null : next.imageKey ?? null });
        } else if (!previous) {
          if (items.length >= MAX_PACKAGE_ADDONS) throw new Error(`«${pkg.get('titulo') || doc.id}» ya tiene 20 adicionales.`);
          if (items.some(item => item.id === newId) ||
            normalizePackageAddons(items).some(item => addonName(item.title) === addonName(next.title)))
            throw new Error(`«${pkg.get('titulo') || doc.id}» ya tiene un adicional con ese nombre. Revisalo antes de vincular.`);
          items = [...items, newLinkedAddon(newId, next)];
        }
        const addonId = previous?.addonId ?? requested.adopt?.addonId ?? newId;
        link = { globalId: ref.id, addonId, version: next.version, overrides: requested.overrides,
          ...(requested.price !== undefined && { price: requested.price }) };
        items = items.map(t => t.id === addonId ? { ...t, enabled: requested.enabled } : t);
      }
      if (!link) throw new Error('Revisá las excursiones vinculadas.');
      if (existing && previous) items = items.map(t => t.id === previous.addonId ? updateLinkedMedia(t, existing, next) : t);
      const { addons, addonProviders, addonLinks } = applyGlobalLink(items, ops, link, next);
      const sync = !!source || !!requested?.adopt || !!previous && (ratesChanged || !isDeepStrictEqual(previous.overrides ?? [], link.overrides ?? []));
      return [{ doc, pkg, addons, addonProviders, addonLinks, sync }];
    });
    const eventId = existing && ratesChanged ? enqueueCommercialSync(db, tx, 'excursion', globalSourceId(ref.id), actor) : undefined;
    if (existing) {
      tx.update(ref, { ...next, updatedAt: FieldValue.serverTimestamp() });
      appendAuditEvent(db, tx, actor, { module: 'extras', action: 'update', recordId: ref.id,
        label: next.title, before: auditService(existing), after: auditService(next) }, eventId);
    } else createGlobalService(db, tx, actor, next);
    for (const change of changes) writePackage(db, tx, actor, change);
    return next;
  });
}
