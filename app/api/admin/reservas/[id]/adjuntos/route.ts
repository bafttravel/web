import { NextResponse } from 'next/server';
import { uploadReservationAttachment } from '@/lib/reservas/attachment-upload-server';
import { guardAdmin } from '@/lib/vendor-admin';
import { auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Autenticación inválida' }, { status: 401 });
  }
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  return uploadReservationAttachment(request, guard.db, id, { role: 'admin', actor: auditActor(request, guard.user) });
}
