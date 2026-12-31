import { FieldValue, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { appendAuditEvent } from './audit-server.ts';
import type { AuditActor } from './audit';
import { checkedOriginal, saveLocalSchema, writePackage, type PackageChange } from './global-addons-server.ts';
import { addonName, assignmentRevision, globalKey, type AddonDeletion, type ArchivedAddon, type DeletedGlobal,
  type LinkableAddon, type TrashItem } from '../operations/global-addons.ts';
import { addonOrigin } from '../operations/addon-rates.ts';
import { MAX_PACKAGE_ADDONS, normalizePackageAddons } from '../packages/package-addons.ts';
import type { PackageOperations } from '../operations/types';

const id = z.string().regex(/^[\w-]{1,128}$/);
const globalTarget = z.object({
  id, version: z.number().int().positive(),
  links: z.array(z.object({ packageId: id, expected: z.string().max(16000) })).max(150)
    .refine(rows => new Set(rows.map(row => row.packageId)).size === rows.length),
}).strict();
const target = z.union([globalTarget, z.object({ local: saveLocalSchema.shape.local }).strict()]);
const targetKey = (row: z.infer<typeof target>) => 'local' in row ? `pkg:${row.local.packageId}:${row.local.addonId}` : globalKey(row.id);
export const lifecycleSchema = z.union([
  z.object({ action: z.enum(['trash', 'activate', 'deactivate']), targets: z.array(target).min(1).max(150)
    .refine(rows => new Set(rows.map(targetKey)).size === rows.length) }).strict(),
  z.object({ action: z.literal('unlink'), targets: z.tuple([globalTarget]), packageIds: z.array(id).min(1).max(150)
    .refine(ids => new Set(ids).size === ids.length) }).strict(),
  z.object({ action: z.enum(['restore', 'purge']), token: z.string().uuid(),
    target: z.union([z.object({ id }).strict(), z.object({ packageId: id, addonId: z.string().min(1).max(128) }).strict()]) }).strict(),
]);
type Request = z.infer<typeof lifecycleSchema>;
type Change = PackageChange & { archivedAddons: ArchivedAddon[]; addonProviders: NonNullable<PackageOperations['addonProviders']> };
const stale = () => new Error('El adicional o sus vínculos cambiaron. Actualizá el catálogo y volvé a intentarlo.');
const currencyOf = (pkg: DocumentSnapshot) => String(pkg.get('moneda') || 'ARS').toUpperCase();

export function deletionInfo(actor: AuditActor, active: boolean): AddonDeletion {
  return { token: crypto.randomUUID(), active, deletedAt: new Date().toISOString(), deletedBy: actor.email || actor.uid || 'Administración' };
}

export function trashItems(globals: DeletedGlobal[], operations: Array<{ id: string; archivedAddons?: ArchivedAddon[] }>,
  titles: ReadonlyMap<string, string>): TrashItem[] {
  const rows: TrashItem[] = [];
  for (const service of globals) {
    if (!service.deletion) continue;
    const { packageIds, ...info } = service.deletion;
    rows.push({ ...info, key: globalKey(service.id), globalId: service.id, title: service.title,
      price: service.price, currency: service.currency, uses: service.uses ?? 0, excursions: packageIds.map(id => titles.get(id) ?? id) });
  }
  for (const { id, archivedAddons } of operations) for (const { item, currency, link, deletion } of archivedAddons ?? []) {
    if (link || !deletion) continue;
    const addon = normalizePackageAddons([item])[0];
    rows.push({ ...deletion, key: `pkg:${id}:${item.id}`, packageId: id, addonId: item.id,
      title: addon.title, price: addon.price, currency, excursions: [titles.get(id) ?? id] });
  }
  return rows.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

async function readChanges(db: Firestore, tx: Transaction, ids: Set<string>) {
  const changes = new Map<string, Change>();
  if (!ids.size) return changes;
  const [configs, packages] = await Promise.all([
    tx.getAll(...Array.from(ids, id => db.collection('packageOperations').doc(id))),
    tx.getAll(...Array.from(ids, id => db.collection('paquetes').doc(id)), { fieldMask: ['addons', 'moneda', 'titulo'] }),
  ]);
  configs.forEach((doc, index) => {
    const pkg = packages[index];
    if (!pkg.exists) throw new Error(`No se encontró la excursión ${doc.id}. Revisá sus vínculos.`);
    const ops = doc.data() as PackageOperations | undefined;
    changes.set(doc.id, { doc, pkg, sync: false, addons: [...(pkg.get('addons') ?? [])],
      addonLinks: [...ops?.addonLinks ?? []], addonProviders: [...ops?.addonProviders ?? []], archivedAddons: [...ops?.archivedAddons ?? []] });
  });
  return changes;
}

function archive(change: Change, addonId: string, deletion?: AddonDeletion) {
  const item = change.addons.find(t => t.id === addonId);
  const link = change.addonLinks.find(t => t.addonId === addonId);
  if (!item || change.archivedAddons.some(t => t.item.id === addonId)) throw stale();
  const position = (change.pkg.get('addons') as LinkableAddon[]).findIndex(t => t.id === addonId);
  change.archivedAddons.push({ item, position, currency: currencyOf(change.pkg), ...(link && { link }), ...(deletion && { deletion }) });
  change.addons = change.addons.filter(t => t.id !== addonId);
  change.addonLinks = change.addonLinks.filter(t => t.addonId !== addonId);
}

function restore(change: Change, saved: ArchivedAddon, service?: DeletedGlobal) {
  const { item, position, link, currency } = saved;
  const title = change.pkg.get('titulo') || change.pkg.id;
  if (currencyOf(change.pkg) !== currency) throw new Error(`Cambió la moneda de «${title}». Revisala antes de restaurar.`);
  if (change.addons.length >= MAX_PACKAGE_ADDONS) throw new Error(`«${title}» ya tiene 20 adicionales.`);
  if (change.addons.some(t => t.id === item.id) || link && change.addonLinks.some(t => t.globalId === link.globalId)) throw stale();
  if (link && service) change.addonLinks.push({ ...link, version: service.version, active: service.active });
  change.addons.splice(position, 0, item);
  change.archivedAddons = change.archivedAddons.filter(t => t !== saved);
}

type Reference = { packageId?: string; experienceId?: string;
  selectedExtras?: Array<{ source?: string; label?: string }>; operations?: { addonProviders?: Array<{ addonId: string; manual?: boolean }> } };

/** Check the persisted sources, not just the usage counter: local sales can predate a global conversion. */
async function assertUnused(db: Firestore, tx: Transaction, changes: Map<string, Change>, token: string, globalId?: string) {
  const origins = new Map<string, { ids: Set<string>; names: Set<string> }>();
  for (const [id, change] of changes) {
    const entries = change.archivedAddons.filter(t => globalId ? t.link?.globalId === globalId : t.deletion?.token === token);
    const ids = new Set(entries.map(t => t.item.id));
    const terms = change.addonProviders.filter(t => ids.has(t.addonId));
    const names = [...entries.map(t => normalizePackageAddons([t.item])[0].title),
      ...terms.flatMap(t => [t.title, ...t.aliases ?? []])];
    origins.set(id, { ids, names: new Set(names.map(name => addonName(name || '')).filter(Boolean)) });
  }
  function references(row?: Reference) {
    if (!row) return false;
    const pkg = row.packageId || row.experienceId || '';
    const local = origins.get(pkg);
    if (row.operations?.addonProviders?.some(t => !t.manual && (local?.ids.has(t.addonId) || globalId && t.addonId === globalId))) return true;
    return Array.isArray(row.selectedExtras) && row.selectedExtras.some(extra => {
      if (!extra || extra.source === 'manualService') return false;
      if (globalId && extra.source === globalKey(globalId)) return true;
      const origin = addonOrigin(extra.source);
      if (origin) return origins.get(origin.packageId)?.ids.has(origin.addonId);
      if (extra.source?.startsWith('packageAddon:')) return local?.ids.has(extra.source.slice(13));
      return (!extra.source || extra.source === 'manualExtra') && local?.names.has(addonName(extra.label || ''));
    });
  }
  const fields = ['packageId', 'experienceId', 'selectedExtras', 'operations.addonProviders'];
  for (const collection of ['reservas', 'reservationDeletionArchives', 'checkoutIntents', 'orders']) {
    const mask = collection === 'reservationDeletionArchives' ? fields.flatMap(t => [`financialSnapshot.${t}`, `reservation.${t}`]) :
      collection === 'reservas' ? fields : [...fields, 'items'];
    const result = await tx.get(db.collection(collection).select(...mask));
    if (result.docs.some(doc => {
      const data = doc.data();
      return references(data) || references(data.financialSnapshot) || references(data.reservation) || Array.isArray(data.items) && data.items.some(references);
    })) throw new Error('Hay reservas o compras asociadas. El adicional debe conservarse en la papelera.');
  }
}

async function checkProviders(db: Firestore, tx: Transaction, ids: Set<string>) {
  if (!ids.size) return;
  const parties = await tx.getAll(...Array.from(ids, id => db.collection('counterparties').doc(id)));
  if (parties.some(doc => doc.get('kind') !== 'provider' || !doc.get('active')))
    throw new Error('Hay proveedores inactivos. Revisalos antes de activar estos adicionales.');
}

function checkLocalTerms(change: Change, addonId: string, providers: Set<string>) {
  const main = (change.doc.get('providers') ?? []) as PackageOperations['providers'];
  for (const term of change.addonProviders.filter(t => t.addonId === addonId)) {
    if (!term.independent && !main.some(t => t.providerId === term.providerId))
      throw new Error('Volvé a vincular el proveedor del adicional en la excursión.');
    providers.add(term.providerId);
  }
}

async function fromTrash(db: Firestore, tx: Transaction, actor: AuditActor, input: Extract<Request, { token: string }>) {
  const { token, target } = input;
  const purge = input.action === 'purge';
  const global = 'id' in target ? await tx.get(db.collection('globalAddons').doc(target.id)) : undefined;
  const service = global?.data() as DeletedGlobal | undefined;
  if (global && (!service?.deletion || service.deletion.token !== token)) throw stale();
  const next = service?.deletion && { ...service, active: service.deletion.active, version: service.version + 1 };
  const expected = new Set('packageId' in target ? [target.packageId] : service?.deletion?.packageIds);
  const ids = new Set(expected);
  if (purge && global) {
    if (service?.uses) throw new Error('El adicional tiene usos registrados. Debe conservarse en la papelera.');
    const configs = await tx.get(db.collection('packageOperations').select('archivedAddons', 'addonLinks'));
    for (const doc of configs.docs) {
      const ops = doc.data() as PackageOperations;
      if (ops.addonLinks?.some(t => t.globalId === global.id)) throw stale();
      if (ops.archivedAddons?.some(t => t.link?.globalId === global.id)) ids.add(doc.id);
    }
  }
  if (ids.size * 3 + 2 > 480) throw new Error('Hay demasiadas excursiones para completar la operación de forma segura.');
  const changes = await readChanges(db, tx, ids);
  const providers = new Set<string>();
  if (!purge && next?.active) next.providers.forEach(t => providers.add(t.providerId));
  let title = service?.title ?? '';
  const savedByPackage = new Map<string, ArchivedAddon>();
  for (const [id, change] of changes) {
    const saved = change.archivedAddons.find(t => t.deletion?.token === token &&
      ('id' in target ? t.link?.globalId === target.id : !t.link && t.item.id === target.addonId));
    if (!saved && expected.has(id)) throw stale();
    if (saved) savedByPackage.set(id, saved);
    if (saved && !global) title = normalizePackageAddons([saved.item])[0].title;
  }
  if (purge) await assertUnused(db, tx, changes, token, global?.id);
  for (const [id, change] of changes) {
    const saved = savedByPackage.get(id);
    if (purge) {
      const removed = new Set(change.archivedAddons.filter(t => global ? t.link?.globalId === global.id : t === saved).map(t => t.item.id));
      change.archivedAddons = change.archivedAddons.filter(t => !removed.has(t.item.id));
      change.addonProviders = change.addonProviders.filter(t => !removed.has(t.addonId));
    } else if (saved) {
      if (!global && saved.deletion?.active) checkLocalTerms(change, saved.item.id, providers);
      restore(change, saved, next);
    }
  }
  await checkProviders(db, tx, providers);
  if (global && next) {
    if (purge) tx.delete(global.ref);
    else tx.update(global.ref, { active: next.active, version: next.version, deletion: null, updatedAt: FieldValue.serverTimestamp() });
  }
  for (const change of changes.values()) writePackage(db, tx, actor, change);
  appendAuditEvent(db, tx, actor, { module: 'extras', action: purge ? 'delete' : 'restore', label: title,
    recordId: 'id' in target ? target.id : `pkg:${target.packageId}:${target.addonId}`,
    before: { estado: 'Papelera' }, after: { estado: purge ? 'Eliminado definitivamente' : 'Restaurado', excursiones: [...ids] } });
}

/** One transaction per selection, with a single merged update per excursion even for mixed batches. */
export async function changeAddons(db: Firestore, actor: AuditActor, input: Request) {
  return db.runTransaction(async tx => {
    if ('token' in input) return fromTrash(db, tx, actor, input);
    const { action, targets } = input;
    const globalIds = targets.flatMap(t => 'id' in t ? [t.id] : []);
    const globals = globalIds.length ? await tx.getAll(...globalIds.map(id => db.collection('globalAddons').doc(id))) : [];
    const ids = new Set(targets.flatMap(t => 'local' in t ? [t.local.packageId] :
      input.action === 'unlink' ? input.packageIds : t.links.map(link => link.packageId)));
    if (ids.size * 3 + globals.length + targets.length > 480) throw new Error('La selección es demasiado grande. Aplicá la acción en grupos más chicos.');
    const changes = await readChanges(db, tx, ids);
    const providers = new Set<string>();
    const writes: Array<() => void> = [];
    const active = action === 'activate';
    const trash = action === 'trash';
    const unlink = action === 'unlink';
    for (const target of targets) {
      let title: string;
      let previous: boolean;
      let affected: string[];
      if ('local' in target) {
        const { local } = target;
        const change = changes.get(local.packageId)!;
        const item = checkedOriginal(change.addons, (change.doc.data() ?? {}) as PackageOperations, local);
        previous = item.enabled !== false;
        title = item.title;
        affected = [local.packageId];
        if (trash) archive(change, item.id, deletionInfo(actor, previous));
        else {
          if (active && !previous) checkLocalTerms(change, item.id, providers);
          change.addons = change.addons.map(t => t.id === item.id ? { ...t, enabled: active } : t);
        }
      } else {
        const doc = globals.find(t => t.id === target.id)!;
        const service = doc.data() as DeletedGlobal | undefined;
        if (!service || service.deletion || service.version !== target.version) throw stale();
        previous = service.active;
        title = service.title;
        affected = input.action === 'unlink' ? input.packageIds : target.links.map(t => t.packageId);
        if (!unlink) {
          const current = await tx.get(db.collection('packageOperations').where('globalAddonIds', 'array-contains', doc.id));
          if (current.docs.length !== affected.length || current.docs.some(t => !affected.includes(t.id))) throw stale();
        }
        if (active && !previous) service.providers.forEach(t => providers.add(t.providerId));
        const deletion = trash ? deletionInfo(actor, previous) : undefined;
        const version = service.version + 1;
        for (const id of affected) {
          const change = changes.get(id)!;
          const link = change.addonLinks.find(t => t.globalId === doc.id);
          const item = link && change.addons.find(t => t.id === link.addonId);
          if (!link || !item || assignmentRevision(link, item.enabled !== false) !== target.links.find(t => t.packageId === id)?.expected) throw stale();
          if (trash || unlink) archive(change, item.id, deletion);
          else {
            change.addons = change.addons.map(t => t === item ? { ...t, globalInactive: !active } : t);
            change.addonLinks = change.addonLinks.map(t => t === link ? { ...t, active, version } : t);
          }
        }
        writes.push(() => tx.update(doc.ref, { version, ...(!unlink && { active }),
          ...(deletion && { deletion: { ...deletion, packageIds: affected } }), updatedAt: FieldValue.serverTimestamp() }));
      }
      writes.push(() => appendAuditEvent(db, tx, actor, { module: 'extras', action: trash ? 'delete' : 'update',
        recordId: 'id' in target ? target.id : targetKey(target), label: title,
        before: { activo: previous }, after: { activo: unlink ? previous : active, excursiones: affected,
          ...(trash && { estado: 'Papelera' }), ...(unlink && { estado: 'Desvinculado' }) } }));
    }
    await checkProviders(db, tx, providers);
    for (const write of writes) write();
    for (const change of changes.values()) writePackage(db, tx, actor, change);
  });
}
