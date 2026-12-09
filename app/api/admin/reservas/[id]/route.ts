import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { deleteReservationPermanently } from '@/lib/admin/reservation-deletion';
import { canCompleteService, SERVICE_COMPLETION_JOB_ID, serviceCompletionDueAt } from '@/lib/reservas/service-completion';
import { shortReservationStatusUrl } from '@/lib/reservas/status-link';
import { legacyBaseUnitAmountAt, reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import type { PackageOperations } from '@/lib/operations/types';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

function isValidReservationId(id: string): boolean {
  return /^[\w-]{1,128}$/.test(id);
}

export async function GET(request: Request, { params }: RouteContext) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;

  const { id } = await params;
  if (!isValidReservationId(id)) return NextResponse.json({ error: 'Reserva inválida' }, { status: 400 });

  try {
    const snapshot = await guard.db.collection('reservas').doc(id).get();
    const reservation = snapshot.data();
    if (!reservation) return NextResponse.json({ error: 'Reserva inexistente' }, { status: 404 });
    const includePayments = new URL(request.url).searchParams.get('payments') === '1';
    const service = reservation as Parameters<typeof serviceCompletionDueAt>[0];
    const packageId = reservation.packageId || reservation.experienceId;
    const checkSchedule = includePayments && canCompleteService(service);
    const email = typeof reservation.customerEmail === 'string' ? reservation.customerEmail.trim() : '';
    const shareLink = includePayments && email && reservation.status !== 'cancelled'
      ? shortReservationStatusUrl(guard.db, snapshot.id, email, reservation.statusLinkVersion, Date.now()).catch((error) => {
        console.error('[admin/reservas] No se pudo generar el enlace privado', error);
        return null;
      })
      : null;
    const [payments, settings, activation, statusLink, legacyBaseUnitAmount] = await Promise.all([
      includePayments ? reservationPaymentsAt(snapshot) : null,
      checkSchedule && typeof packageId === 'string' && packageId && !packageId.includes('/')
        ? guard.db.collection('packageOperations').doc(packageId).get() : null,
      checkSchedule ? guard.db.collection('systemJobs').doc(SERVICE_COMPLETION_JOB_ID).get() : null,
      shareLink,
      includePayments ? legacyBaseUnitAmountAt(snapshot) : null,
    ]);
    const firstScheduledDate = activation?.get('firstDate');
    const insideSchedule = typeof firstScheduledDate !== 'string' || String(service.date ?? '') >= firstScheduledDate;
    const serviceDueAt = checkSchedule && insideSchedule
      ? serviceCompletionDueAt(service, settings?.data() as PackageOperations | undefined, activation?.get('activeSinceMs') ?? Date.now())
      : null;
    return NextResponse.json(
      { reservation: serializeFirestoreData({ ...reservation, id: snapshot.id, ...(legacyBaseUnitAmount !== null && { legacyBaseUnitAmount }) }),
        ...(payments ? { payments: serializeFirestoreData(payments.docs.map((doc) => ({ ...doc.data(), id: doc.id }))), serviceDueAt, statusLink } : {}) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('[admin/reservas] No se pudo cargar la reserva para duplicar', error);
    return NextResponse.json({ error: 'No se pudo cargar la reserva' }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;

  const { id } = await params;
  if (!isValidReservationId(id)) return NextResponse.json({ error: 'Reserva inválida' }, { status: 400 });

  try {
    const reservationRef = guard.db.collection('reservas').doc(id);
    const reservationSnapshot = await reservationRef.get();
    if (!reservationSnapshot.exists) return NextResponse.json({ ok: true, alreadyDeleted: true });

    const reservation = reservationSnapshot.data() ?? {};
    const requestBody = await request.json().catch(() => null);
    const expectedCode = String(reservation.reservationCode ?? id);
    const confirmationCode = typeof requestBody?.confirmationCode === 'string' ? requestBody.confirmationCode.trim() : '';
    if (confirmationCode !== expectedCode) {
      return NextResponse.json({ error: 'El código de reserva no coincide' }, { status: 400 });
    }
    const authorization = request.headers.get('authorization') ?? '';
    const actor = authorization.startsWith('Bearer ')
      ? await guard.auth.verifyIdToken(authorization.slice(7))
      : null;
    const result = await deleteReservationPermanently(
      guard.db,
      id,
      String(actor?.email ?? actor?.uid ?? 'admin'),
    );

    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error('[admin/reservas] No se pudo borrar la reserva', error);
    return NextResponse.json({ error: 'No se pudo completar el borrado de la reserva' }, { status: 500 });
  }
}
