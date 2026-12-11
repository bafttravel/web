import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { packageOperationsSchema } from '@/lib/operations/schemas';
import { EMPTY_PACKAGE_OPERATIONS } from '@/lib/operations/types';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';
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
    const { id, package: raw, operations, removeSpecialPrice } = parsed.data;
    const { operations: _private, id: _id, fechaCreacion: _created, ...publicData } = raw;
    void _private; void _id; void _created;
    const ref = id ? guard.db.collection('paquetes').doc(id) : guard.db.collection('paquetes').doc();
    const operationsRef = guard.db.collection('packageOperations').doc(ref.id);
    await guard.db.runTransaction(async (tx) => {
      const [existing, previousOperations] = await tx.getAll(ref, operationsRef);
      if (id && !existing.exists) throw new Error('La excursión no existe');
      const selections = [...operations.hotels.map((p) => ({ id: p.hotelId, kind: 'hotel' })), ...operations.providers.map((p) => ({ id: p.providerId, kind: 'provider' }))];
      const parties = selections.length
        ? await tx.getAll(...selections.map(({ id }) => guard.db.collection('counterparties').doc(id)))
        : [];
      const previousHotels = previousOperations.get('hotels');
      const previousHotelIds = new Set(Array.isArray(previousHotels) ? previousHotels.map((hotel) => hotel?.hotelId) : []);
      for (const [index, party] of parties.entries()) {
        const selected = selections[index];
        const data = party.data();
        if (data?.kind !== selected.kind) throw new Error('Revisá los hoteles y proveedores seleccionados');
        if (selected.kind === 'hotel' && data.active !== true && !previousHotelIds.has(selected.id)) {
          throw new Error(`El hotel ${data.name || selected.id} está inactivo. Quitá sus condiciones antes de guardar.`);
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
      appendAuditEvent(guard.db, tx, actor, {
        module: 'excursions', action: existing.exists ? 'update' : 'create', recordId: ref.id, label: String(publicData.titulo ?? before?.titulo ?? ref.id),
        before: existing.exists ? { ...before, operations: previousOperations.data() } : null, after,
      });
    });
    return NextResponse.json({ id: ref.id });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'No se pudo guardar la excursión' }, { status: 400 }); }
}
