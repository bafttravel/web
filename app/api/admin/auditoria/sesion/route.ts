import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { auditActor, recordAuditEvent } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const body = await request.json().catch(() => null);
  if (body?.action !== 'login' && body?.action !== 'logout') return NextResponse.json({ error: 'Acción inválida.' }, { status: 400 });
  const actor = auditActor(request, guard.user);
  try {
    const label = body.action === 'login' ? 'Inicio de sesión en el panel' : 'Cierre de sesión en el panel';
    await recordAuditEvent(guard.db, actor, {
      module: 'users', action: 'session', recordId: actor.uid ?? actor.email ?? 'admin', label,
      after: { session: body.action === 'login' ? 'Iniciada' : 'Cerrada' },
    });
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[auditoria] No se pudo registrar la sesión', error);
    return NextResponse.json({ error: 'No se pudo registrar la sesión.' }, { status: 500 });
  }
}
