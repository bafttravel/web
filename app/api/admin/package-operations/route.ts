import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { packageOperationsSchema } from '@/lib/operations/schemas';
import { EMPTY_PACKAGE_OPERATIONS } from '@/lib/operations/types';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { enqueueCommercialSync } from '@/lib/operations/commercial-sync-server';
import { processCommercialChanges } from '@/lib/operations/commercial-sync-after';
import { applyGlobalLink, availableAddonIds, type ArchivedAddon, type DeletedGlobal, type LinkableAddon } from '@/lib/operations/global-addons';
import { deletionInfo } from '@/lib/admin/addon-lifecycle';
import type { PackageOperations } from '@/lib/operations/types';

export const runtime = 'nodejs';
export const maxDuration = 60;
export async function GET(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[\w-]{1,128}$/.test(id)) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
  try {
    const snap = await guard.db.collection('packageOperations').doc(id).get();
    if (!snap.exists) return NextResponse.json({ operations: EMPTY_PACKAGE_OPERATIONS, revision: null }, { headers: { 'Cache-Control': 'private, no-store' } });
    const data = snap.data() as PackageOperations;
    const archived = new Set(data.archivedAddons?.map(t => t.item.id));
    const parsed = packageOperationsSchema.safeParse({ ...data, addonProviders: data.addonProviders?.filter(t => !archived.has(t.addonId)) });
    return NextResponse.json({ operations: parsed.success ? parsed.data : EMPTY_PACKAGE_OPERATIONS, revision: snap.updateTime?.valueOf() }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  catch { return NextResponse.json({ error: 'No se pudieron cargar las condiciones comerciales' }, { status: 500 }); }
}
const schema = z.object({ id: z.string().regex(/^[\w-]{1,128}$/).optional(), revision: z.string().nullable().optional(), package: z.record(z.unknown()), operations: packageOperationsSchema, removeSpecialPrice: z.boolean().default(false) });
/** Keep public product and private rates in a single atomic commit. */
export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá las condiciones comerciales de la excursión' }, { status: 400 });
  try {
    const { id, package: raw, operations: submittedOperations, removeSpecialPrice } = parsed.data;
    const { operations: _private, id: _id, fechaCreacion: _created, ...publicData } = raw;
    void _private; void _id; void _created;
    const ref = id ? guard.db.collection('paquetes').doc(id) : guard.db.collection('paquetes').doc();
    const operationsRef = guard.db.collection('packageOperations').doc(ref.id);
    await guard.db.runTransaction(async (tx) => {
      const [existing, previousOperations] = await tx.getAll(ref, operationsRef);
      if (id && !existing.exists) throw new Error('La excursión no existe');
      if (id && parsed.data.revision !== undefined && parsed.data.revision !== (previousOperations.updateTime?.valueOf() ?? null))
        throw new Error('Cambiaron los adicionales o las condiciones comerciales en otra pantalla. Actualizá la excursión antes de guardar.');
      const previousSellerIds = previousOperations.get('sellerHotelIds') as string[] | undefined;
      const sellerHotelIds = submittedOperations.sellerHotelIds ?? (id ? previousSellerIds : []);
      const operations = { ...submittedOperations, ...(sellerHotelIds ? { sellerHotelIds } : {}) };
      let addons: LinkableAddon[] = Array.isArray(publicData.addons) ? publicData.addons : existing.get('addons') ?? [];
      const previousAddons: LinkableAddon[] = existing.get('addons') ?? [];
      const archivedAddons: ArchivedAddon[] = [...previousOperations.get('archivedAddons') ?? []];
      if (addons.some(item => archivedAddons.some(t => t.item.id === item.id)))
        throw new Error('Un adicional fue retirado en otra pantalla. Actualizá la excursión.');
      const previousTerms = previousOperations.get('addonProviders') as typeof operations.addonProviders;
      const previousLinks = (previousOperations.get('addonLinks') ?? []) as NonNullable<typeof operations.addonLinks>;
      const links = (operations.addonLinks ?? []).filter(link => addons.some(item => item.id === link.addonId));
      operations.addonLinks = links;
      if (previousLinks.some(saved => !links.some(link => link.addonId === saved.addonId && link.globalId === saved.globalId)))
        throw new Error('Para desvincular un global guardado, abrí Adicionales y elegí Desvincular excursiones.');
      if (addons.length > 20 || new Set(addons.map(t => t.id)).size !== addons.length)
        throw new Error('Revisá los adicionales duplicados y el máximo de 20 por excursión.');
      operations.addonProviders = (operations.addonProviders ?? previousTerms ?? []).flatMap(({ addonId, providerId, percent, independent }) => {
        const item = addons.find((addon: { id: string }) => addon.id === addonId);
        if (!item) return [];
        const previous = previousTerms?.find(term => term.addonId === addonId);
        const oldTitle = previousAddons.find(addon => addon.id === addonId)?.title;
        const aliases = [...new Set([...(previous?.aliases ?? []), ...(oldTitle ? [oldTitle] : [])])].filter(title => title !== item.title);
        return [{ addonId, providerId, percent, title: item.title, aliases, ...(independent && { independent }) }];
      });
      if (links.length) {
        const globals = await tx.getAll(...links.map(link => guard.db.collection('globalAddons').doc(link.globalId)));
        for (const doc of globals) {
          const link = links.find(row => row.globalId === doc.id)!;
          const previous = previousLinks.find(row => row.globalId === doc.id);
          const service = doc.data() as DeletedGlobal | undefined;
          if (!service || service.deletion || (!previous && !service.active) || (link.version !== previous?.version && link.version !== service.version))
            throw new Error('Cambió el catálogo global. Actualizá la excursión y revisá las tarifas.');
          if (String(publicData.moneda ?? existing.get('moneda') ?? 'ARS').toUpperCase() !== service.currency)
            throw new Error(`La moneda de «${service.title}» es ${service.currency}. Revisá la moneda de la excursión.`);
          const next = applyGlobalLink(addons, operations, link, service);
          addons = next.addons;
          operations.addonLinks = next.addonLinks;
          operations.addonProviders = next.addonProviders;
        }
        publicData.addons = addons;
      }
      const previousHotels = previousOperations.get('hotels');
      const pastOverrides = new Set(Array.isArray(previousHotels) ? previousHotels.map((hotel) => hotel?.hotelId) : []);
      const pastSellers = new Set(previousSellerIds);
      const sellers = new Set(sellerHotelIds);
      const overrides = new Set(operations.hotels.map(({ hotelId }) => hotelId));
      const providers = new Set(operations.providers.map(({ providerId }) => providerId));
      const unlinked = operations.addonProviders.filter(term => !term.independent && !providers.has(term.providerId));
      if (unlinked.length) {
        throw new Error(`Vinculá el proveedor en Operación y costos o reasigná estos adicionales: ${unlinked.map(term => term.title).join(', ')}.`);
      }
      const addonProviders = new Set(operations.addonProviders.map(term => term.providerId));
      const partyIds = [...new Set([...sellers, ...overrides, ...providers, ...addonProviders])];
      const parties = partyIds.length
        ? await tx.getAll(...partyIds.map((partyId) => guard.db.collection('counterparties').doc(partyId)))
        : [];
      for (const party of parties) {
        const data = party.data();
        if (addonProviders.has(party.id) && (data?.kind !== 'provider' || !data.active)) throw new Error('Revisá los proveedores de los adicionales.');
        if (providers.has(party.id) && data?.kind !== 'provider') throw new Error('Revisá los proveedores seleccionados.');
        if (!sellers.has(party.id) && !overrides.has(party.id)) continue;
        const newSeller = sellers.has(party.id) && !pastSellers.has(party.id);
        const newOverride = overrides.has(party.id) && !pastOverrides.has(party.id);
        // Keep saved references to hotels that left the directory; only active hotels can be added.
        if ((data && data.kind !== 'hotel') || (data?.active !== true && (newSeller || newOverride))) {
          throw new Error(`El hotel ${data?.name ?? party.id} no está disponible. Revisá la selección.`);
        }
      }
      const actor = auditActor(request, guard.user);
      previousAddons.forEach((item, position) => {
        if (!item.id || addons.some(t => t.id === item.id)) return;
        archivedAddons.push({ item, position, currency: String(existing.get('moneda') || 'ARS').toUpperCase(),
          deletion: deletionInfo(actor, item.enabled !== false) });
        appendAuditEvent(guard.db, tx, actor, { module: 'extras', action: 'delete', recordId: `pkg:${ref.id}:${item.id}`,
          label: item.title || item.id, before: { activo: item.enabled !== false }, after: { estado: 'Papelera' } });
      });
      // The form edits current terms only. Never discard historical rates on an unrelated excursion save.
      const archivedIds = new Set(archivedAddons.map(t => t.item.id));
      operations.addonProviders.push(...(previousTerms ?? []).filter(t => archivedIds.has(t.addonId)));
      tx.set(ref, { ...publicData, updatedAt: FieldValue.serverTimestamp(), ...(!id ? { fechaCreacion: FieldValue.serverTimestamp() } : {}), ...(removeSpecialPrice ? { precioDescuentoPrimerosCupos: FieldValue.delete(), tarifaEspecialFechaLimite: FieldValue.delete() } : {}) }, { merge: true });
      tx.set(operationsRef, { ...operations, archivedAddons, availableAddonIds: availableAddonIds(addons, links), globalAddonIds: links.map(row => row.globalId),
        exclusiveAddonIds: addons.filter(t => t.exclusive).map(t => t.id), updatedAt: FieldValue.serverTimestamp() });
      const before = existing.data();
      const after: Record<string, unknown> = { ...before, ...publicData, operations };
      if (removeSpecialPrice) {
        delete after.precioDescuentoPrimerosCupos;
        delete after.tarifaEspecialFechaLimite;
      }
      const eventId = enqueueCommercialSync(guard.db, tx, 'excursion', ref.id, actor);
      appendAuditEvent(guard.db, tx, actor, {
        module: 'excursions', action: existing.exists ? 'update' : 'create', recordId: ref.id, label: String(publicData.titulo ?? before?.titulo ?? ref.id),
        before: existing.exists ? { ...before, operations: previousOperations.data() } : null, after,
      }, eventId);
    });
    processCommercialChanges(guard.db);
    return NextResponse.json({ id: ref.id });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'No se pudo guardar la excursión' }, { status: 400 }); }
}
