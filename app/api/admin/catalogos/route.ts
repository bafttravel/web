import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import type { AuditModule } from '@/lib/admin/audit';

export const runtime = 'nodejs';
const modules = {
  banners: 'content', blog: 'content', categorias: 'content', consultas: 'customers',
  excursionTypes: 'excursions', newsletter: 'content', paquetes: 'excursions', secciones: 'content',
} satisfies Record<string, AuditModule>;
const id = z.string().regex(/^[\w-]{1,128}$/);
const data = z.record(z.unknown());
const schema = z.object({
  collection: z.enum(['banners', 'blog', 'categorias', 'consultas', 'excursionTypes', 'newsletter', 'paquetes', 'secciones']),
  changes: z.array(z.discriminatedUnion('action', [
    z.object({ action: z.literal('create'), data }),
    z.object({ action: z.literal('update'), id, data }),
    z.object({ action: z.literal('set'), id, data }),
    z.object({ action: z.literal('delete'), id }),
  ])).min(1).max(200),
});

function decode(value: unknown, depth = 0): unknown {
  if (depth > 16) throw new Error('Estructura demasiado profunda.');
  if (Array.isArray(value)) return value.map((item) => decode(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const fields = Object.entries(value);
  if (fields.length === 1 && fields[0][0] === '__baftTimestamp') {
    const timestamp = z.tuple([z.number().int().min(-62135596800).max(253402300799), z.number().int().min(0).max(999999999)]).parse(fields[0][1]);
    return new Timestamp(...timestamp);
  }
  return Object.fromEntries(fields.map(([key, field]) => {
    if (['__proto__', 'prototype', 'constructor'].includes(key) || /^__.*__$/.test(key) || key.includes('.')) throw new Error('Campo no permitido.');
    return [key, decode(field, depth + 1)];
  }));
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Solicitud de catálogo inválida.' }, { status: 400 });
  const { collection, changes } = parsed.data;
  // Reservations, financial records, credentials and audit documents use their own endpoints.
  if (changes.some(({ action }) => action === 'set' && collection !== 'secciones' ||
    action === 'create' && ['consultas', 'newsletter'].includes(collection))) {
    return NextResponse.json({ error: 'Acción no permitida para este catálogo.' }, { status: 400 });
  }
  const db = guard.db;
  const records = db.collection(collection);
  const refs = changes.map((change) => change.action === 'create' ? records.doc() : records.doc(change.id));
  if (new Set(refs.map((ref) => ref.id)).size !== refs.length) return NextResponse.json({ error: 'El lote tiene registros repetidos.' }, { status: 400 });
  const actor = auditActor(request, guard.user);
  try {
    const decoded = changes.map((change) => change.action === 'delete' ? null : decode(change.data) as Record<string, unknown>);
    if (collection === 'consultas' && changes.some((change, index) => change.action !== 'update' ||
      Object.keys(decoded[index] ?? {}).some((key) => key !== 'leida') || typeof decoded[index]?.leida !== 'boolean')) {
      return NextResponse.json({ error: 'Solo se puede cambiar el estado de lectura de la consulta.' }, { status: 400 });
    }
    if (collection === 'newsletter' && changes.some((change, index) => change.action === 'update' &&
      (Object.keys(decoded[index] ?? {}).some((key) => key !== 'activo') || typeof decoded[index]?.activo !== 'boolean'))) {
      return NextResponse.json({ error: 'Solo se puede cambiar el estado de la suscripción.' }, { status: 400 });
    }
    await db.runTransaction(async (tx) => {
      const previous = await tx.getAll(...refs);
      for (const [index, ref] of refs.entries()) {
        const change = changes[index];
        const before = previous[index].data();
        const incoming = decoded[index];
        if (change.action === 'update' && !before) throw new Error('El registro ya no existe.');
        if (change.action === 'delete' && !before) continue;
        const after = incoming ? (change.action === 'update' ? { ...before, ...incoming } : incoming) : null;
        if (change.action === 'delete') tx.delete(ref);
        else if (change.action === 'update' && incoming) tx.update(ref, incoming);
        else if (incoming) tx.set(ref, incoming);
        appendAuditEvent(db, tx, actor, {
          module: modules[collection], action: change.action === 'delete' ? 'delete' : before ? 'update' : 'create',
          recordId: ref.id, label: String(after?.titulo ?? after?.nombre ?? after?.label ?? before?.titulo ?? before?.nombre ?? before?.label ?? `${collection} · ${ref.id}`),
          before, after,
        });
      }
    });
    return NextResponse.json({ ids: refs.map(({ id }) => id) });
  } catch (error) {
    console.error('[catalogos] No se pudo guardar la operación', error);
    return NextResponse.json({ error: 'No se pudo guardar el cambio del catálogo.' }, { status: 400 });
  }
}
