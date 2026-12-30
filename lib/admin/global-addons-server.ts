import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { appendAuditEvent } from './audit-server.ts';
import type { AuditActor } from './audit';
import { enqueueCommercialSync } from '../operations/commercial-sync-server.ts';
import { applyGlobalLink, conversionRevision, globalAddonSchema, globalSourceId, type GlobalAddon, type LinkableAddon } from '../operations/global-addons.ts';
import type { PackageOperations } from '../operations/types';

const id = z.string().regex(/^[\w-]{1,128}$/);
export const saveGlobalSchema = z.object({
  service: globalAddonSchema,
  id: id.optional(), version: z.number().int().positive().optional(),
  convert: z.object({ packageId: id, addonId: z.string().min(1).max(128), expected: z.string().max(16000) }).optional(),
}).refine(data => !!data.id === !!data.version && !(data.id && data.convert));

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

/** Keep the public price and private rates atomic across linked excursions, including conversions. */
export async function saveGlobalService(db: Firestore, actor: AuditActor, input: z.infer<typeof saveGlobalSchema>) {
  const { convert, service } = input;
  const ref = input.id ? db.collection('globalAddons').doc(input.id) : db.collection('globalAddons').doc();
  const configs = db.collection('packageOperations');
  return db.runTransaction(async tx => {
    const existing = input.id ? (await tx.get(ref)).data() as GlobalAddon | undefined : undefined;
    if (input.id && (!existing || existing.version !== input.version))
      throw new Error('El servicio cambió. Actualizá el catálogo antes de guardar.');
    const next = { ...service, id: ref.id, version: (existing?.version ?? 0) + 1, uses: existing?.uses ?? 0 };
    const ratesChanged = !isDeepStrictEqual(existing?.providers, next.providers);
    const publish = ratesChanged || existing?.title !== next.title || existing?.price !== next.price ||
      existing?.active !== next.active || existing?.scope !== next.scope || existing?.currency !== next.currency;
    const providers = await tx.getAll(...next.providers.map(row => db.collection('counterparties').doc(row.providerId)));
    if ((ratesChanged || next.active && !existing?.active) && providers.some(doc => doc.get('kind') !== 'provider' || !doc.get('active')))
      throw new Error('Elegí proveedores activos para este servicio.');
    const affected = convert ? [await tx.get(configs.doc(convert.packageId))] :
      existing && publish ? (await tx.get(configs.where('globalAddonIds', 'array-contains', ref.id))).docs : [];
    if (affected.length && existing && existing.currency !== next.currency)
      throw new Error('La moneda debe coincidir con las excursiones vinculadas. Creá otro servicio para la nueva moneda.');
    const packages = affected.length ? await tx.getAll(...affected.map(doc => db.collection('paquetes').doc(doc.id)),
      { fieldMask: ['addons', 'moneda', 'titulo'] }) : [];
    const changes = affected.flatMap((doc, index) => {
      const pkg = packages[index];
      if (!pkg.exists && !convert) return [];
      const items = (pkg.get('addons') ?? []) as LinkableAddon[];
      const ops = (doc.data() ?? {}) as PackageOperations;
      const link = convert ? { globalId: ref.id, addonId: convert.addonId, version: next.version } :
        ops.addonLinks?.find(t => t.globalId === ref.id);
      if (!link) throw new Error('Revisá las excursiones vinculadas.');
      if (convert) {
        const item = items.find(row => row.id === convert.addonId);
        if (!item || ops.addonLinks?.some(row => row.addonId === item.id) ||
          conversionRevision(item, ops.addonProviders) !== convert.expected)
          throw new Error('El adicional cambió o ya está vinculado. Volvé a seleccionarlo.');
        if (String(pkg.get('moneda') || 'ARS').toUpperCase() !== next.currency)
          throw new Error('Usá la moneda de la excursión de origen.');
      }
      const { addons, addonProviders, addonLinks } = applyGlobalLink(items, ops, link, next);
      return [{ doc, pkg, addons, fields: { addonProviders, addonLinks, globalAddonIds: addonLinks.map(t => t.globalId),
        exclusiveAddonIds: addons.filter(t => t.exclusive).map(t => t.id) } }];
    });
    const eventId = existing && ratesChanged ? enqueueCommercialSync(db, tx, 'excursion', globalSourceId(ref.id), actor) : undefined;
    if (existing) {
      tx.update(ref, { ...next, updatedAt: FieldValue.serverTimestamp() });
      appendAuditEvent(db, tx, actor, { module: 'extras', action: 'update', recordId: ref.id,
        label: next.title, before: auditService(existing), after: auditService(next) }, eventId);
    } else createGlobalService(db, tx, actor, next);
    for (const { doc, pkg, addons, fields } of changes) {
      tx.update(pkg.ref, { addons, updatedAt: FieldValue.serverTimestamp() });
      tx.set(doc.ref, { ...(!doc.exists && { hotels: [], providers: [], costsComplete: false }),
        ...fields, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      const sync = ratesChanged ? enqueueCommercialSync(db, tx, 'excursion', doc.id, actor) : undefined;
      appendAuditEvent(db, tx, actor, { module: 'excursions', action: 'update', recordId: doc.id,
        label: String(pkg.get('titulo') || doc.id), before: { addons: pkg.get('addons'), operations: doc.data() },
        after: { addons, operations: { ...doc.data(), ...fields } } }, sync);
    }
    return next;
  });
}
