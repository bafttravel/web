import { NextResponse } from 'next/server';
import { archiveReservation, ReservationArchiveConflict } from '@/lib/admin/reservation-deletion';
import { auditActor } from '@/lib/admin/audit-server';
import { guardAdmin } from '@/lib/vendor-admin';

export const runtime = 'nodejs';

const MAX_BULK_CHUNK = 25;
const MAX_BULK_TOTAL = 300;

function isValidReservationId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;

  const body = await request.json().catch(() => null);
  const ids = body?.ids;
  const totalCount = body?.totalCount;
  const confirmationCode = typeof body?.confirmationCode === 'string' ? body.confirmationCode.trim() : '';

  if (
    !Array.isArray(ids)
    || ids.length < 1
    || ids.length > MAX_BULK_CHUNK
    || !ids.every(isValidReservationId)
    || new Set(ids).size !== ids.length
    || !Number.isInteger(totalCount)
    || totalCount < ids.length
    || totalCount > MAX_BULK_TOTAL
    || confirmationCode !== `ELIMINAR ${totalCount}`
  ) {
    return NextResponse.json({ error: 'Solicitud de borrado masivo inválida o confirmación incorrecta' }, { status: 400 });
  }

  try {
    const actor = auditActor(request, guard.user);
    const results: Array<{ id: string; alreadyDeleted?: boolean; error?: string }> = [];

    // Keep each request bounded; the client sends larger selections in chunks.
    for (const id of ids) {
      try {
        results.push({ id, ...(await archiveReservation(guard.db, id, actor)) });
      } catch (error) {
        console.error('[admin/reservas] No se pudo borrar una reserva del lote', { reservationId: id, error });
        results.push({ id, error: error instanceof ReservationArchiveConflict ? error.message : 'No se pudo eliminar esta reserva' });
      }
    }

    return NextResponse.json({ ok: true, results });
  } catch (error) {
    console.error('[admin/reservas] No se pudo completar el borrado masivo', error);
    return NextResponse.json({ error: 'No se pudo completar el borrado masivo' }, { status: 500 });
  }
}
