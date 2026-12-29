import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { packageOperationsSchema } from '@/lib/operations/schemas';
import { EMPTY_PACKAGE_OPERATIONS } from '@/lib/operations/types';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { enqueueCommercialSync } from '@/lib/operations/commercial-sync-server';
import { processCommercialChanges } from '@/lib/operations/commercial-sync-after';

export const runtime = 'nodejs';
export const maxDuration = 60;
export async function GET(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[\w-]{1,128}$/.test(id)) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
  try {
    const snap = await guard.db.collection('packageOperations').doc(id).get();
    if (!snap.exists) return NextResponse.json({ operations: EMPTY_PACKAGE_OPERATIONS }, { headers: { 'Cache-Control': 'private, no-store' } });
    const parsed = packageOperationsSchema.safeParse(snap.data());
    return NextResponse.json({ operations: parsed.success ? parsed.data : EMPTY_PACKAGE_OPERATIONS }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  catch { return NextResponse.json({ error: 'No se pudieron cargar las condiciones comerciales' }, { status: 500 }); }
}
const schema = z.object({ id: z.string().regex(/^[\w-]{1,128}$/).optional(), package: z.record(z.unknown()), operations: packageOperationsSchema, removeSpecialPrice: z.boolean().default(false) });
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
      const previousSellerIds = previousOperations.get('sellerHotelIds') as string[] | undefined;
      const sellerHotelIds = submittedOperations.sellerHotelIds ?? (id ? previousSellerIds : []);
      const operations = { ...submittedOperations, ...(sellerHotelIds ? { sellerHotelIds } : {}) };
      const addons = Array.isArray(publicData.addons) ? publicData.addons : existing.get('addons') ?? [];
      const previousAddons: Array<{ id: string; title: string }> = existing.get('addons') ?? [];
      const previousTerms = previousOperations.get('addonProviders') as typeof operations.addonProviders;
      operations.addonProviders = (operations.addonProviders ?? previousTerms ?? []).flatMap(({ addonId, providerId, percent }) => {
        const item = addons.find((addon: { id: string }) => addon.id === addonId);
        if (!item) return [];
        const previous = previousTerms?.find(term => term.addonId === addonId);
        const oldTitle = previousAddons.find(addon => addon.id === addonId)?.title;
        const aliases = [...new Set([...(previous?.aliases ?? []), ...(oldTitle ? [oldTitle] : [])])].filter(title => title !== item.title);
        return [{ addonId, providerId, percent, title: item.title, aliases }];
      });
      const previousHotels = previousOperations.get('hotels');
      const pastOverrides = new Set(Array.isArray(previousHotels) ? previousHotels.map((hotel) => hotel?.hotelId) : []);
      const pastSellers = new Set(previousSellerIds);
      const sellers = new Set(sellerHotelIds);
      const overrides = new Set(operations.hotels.map(({ hotelId }) => hotelId));
      const providers = new Set(operations.providers.map(({ providerId }) => providerId));
      const unlinked = operations.addonProviders.filter(term => !providers.has(term.providerId));
      if (unlinked.length) {
        throw new Error(`Vinculá el proveedor en Operación y costos o reasigná estos adicionales: ${unlinked.map(term => term.title).join(', ')}.`);
      }
      const addonProviders = new Set(operations.addonProviders.map(term => term.providerId));
      const partyIds = [...new Set([...sellers, ...overrides, ...providers])];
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
      tx.set(ref, { ...publicData, updatedAt: FieldValue.serverTimestamp(), ...(!id ? { fechaCreacion: FieldValue.serverTimestamp() } : {}), ...(removeSpecialPrice ? { precioDescuentoPrimerosCupos: FieldValue.delete(), tarifaEspecialFechaLimite: FieldValue.delete() } : {}) }, { merge: true });
      tx.set(operationsRef, { ...operations, updatedAt: FieldValue.serverTimestamp() });
      const before = existing.data();
      const after: Record<string, unknown> = { ...before, ...publicData, operations };
      if (removeSpecialPrice) {
        delete after.precioDescuentoPrimerosCupos;
        delete after.tarifaEspecialFechaLimite;
      }
      const actor = auditActor(request, guard.user);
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
