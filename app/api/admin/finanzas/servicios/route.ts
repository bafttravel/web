import { NextResponse } from 'next/server';
import { z } from 'zod';
import { auditActor } from '@/lib/admin/audit-server';
import { applyDueServices, reviewServicePage } from '@/lib/operations/complete-services';
import { guardAdmin } from '@/lib/vendor-admin';

export const runtime = 'nodejs';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store' };
const documentId = z.string().min(1).max(1500).refine(id => !id.includes('/') && id !== '.' && id !== '..');
const batch = z.object({ ids: z.array(documentId).min(1).max(25).refine(ids => new Set(ids).size === ids.length) });

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const cursor = new URL(request.url).searchParams.get('cursor');
  if (cursor !== null && !documentId.safeParse(cursor).success) {
    return NextResponse.json({ error: 'Paginación inválida.' }, { status: 400, headers });
  }
  try {
    const page = await reviewServicePage(guard.db, cursor ? { id: cursor } : null, null);
    return NextResponse.json({ ...page, cursor: page.cursor?.id ?? null }, { headers });
  } catch (error) {
    console.error('[finanzas/servicios] Verificación', error);
    return NextResponse.json({ error: 'No se pudo verificar el historial de servicios.' }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const input = batch.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: 'Lote de reservas inválido.' }, { status: 400, headers });
  const result = await applyDueServices(guard.db, input.data.ids, auditActor(request, guard.user));
  return NextResponse.json(result, { headers });
}
