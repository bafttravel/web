import { NextResponse } from 'next/server';
import { guardVendor } from '@/lib/vendor-guard';
import { isManualReservation } from '@/lib/vendor-reservations';
import { uploadReservationAttachment } from '@/lib/reservas/attachment-upload-server';
import { auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Necesitás iniciar sesión.' }, { status: 401 });
  }
  const guard = await guardVendor(request);
  if (guard instanceof NextResponse) return guard;
  const { id } = await params;
  return uploadReservationAttachment(request, guard.db, id, {
    role: 'vendor',
    actor: auditActor(request, guard, 'vendor'),
    canAttach: (reservation) => reservation.referredBy?.vendorId === guard.vendorId &&
      isManualReservation(reservation) && ['pending', 'reserved'].includes(reservation.status),
  });
}
