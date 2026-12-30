import { NextResponse } from 'next/server';
import { globalIdFromSource } from '@/lib/operations/global-addons';
import { guardAdmin } from '@/lib/vendor-admin';
import { archiveReservation, ReservationArchiveConflict } from '@/lib/admin/reservation-deletion';
import { auditActor } from '@/lib/admin/audit-server';
import { serviceCompletionDueAt } from '@/lib/reservas/service-completion';
import { canReviewService, serviceForCompletion } from '@/lib/operations/complete-services';
import { shortReservationStatusUrl } from '@/lib/reservas/status-link';
import { legacyBaseUnitAmountAt, reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { readCommercialPage } from '@/lib/operations/server';
import { importedPackageIds } from '@/lib/operations/addon-rates';
import type { BusinessReservation } from '@/lib/operations/calculations';
import { effectiveLedger } from '@/lib/operations/finance';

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
    const candidate = reservation as Parameters<typeof canReviewService>[0];
    const packageId = reservation.packageId || reservation.experienceId;
    const checkSchedule = includePayments && canReviewService(candidate);
    const email = typeof reservation.customerEmail === 'string' ? reservation.customerEmail.trim() : '';
    const shareLink = includePayments && email && reservation.status !== 'cancelled'
      ? shortReservationStatusUrl(guard.db, snapshot.id, email, reservation.statusLinkVersion, Date.now()).catch((error) => {
        console.error('[admin/reservas] No se pudo generar el enlace privado', error);
        return null;
      })
      : null;
    const stored = { ...reservation, id: snapshot.id } as BusinessReservation;
    const sources = importedPackageIds(stored.selectedExtras ?? [], packageId).filter(id => !globalIdFromSource(id));
    const [payments, titles, statusLink, legacyBaseUnitAmount, [{ current: priced, ledger, catalog }]] = await Promise.all([
      includePayments ? reservationPaymentsAt(snapshot) : null,
      includePayments && sources.length ? guard.db.getAll(...sources.map(id => guard.db.collection('paquetes').doc(id)), { fieldMask: ['titulo'] }) : [],
      shareLink,
      includePayments ? legacyBaseUnitAmountAt(snapshot) : null,
      guard.db.runTransaction(tx => readCommercialPage(guard.db, tx, [stored]), { readOnly: true }),
    ]);
    const service = checkSchedule ? serviceForCompletion(candidate, payments) : null;
    const serviceDueAt = service
      ? serviceCompletionDueAt(service, catalog.excursion)
      : null;
    const serviceInfo = {
      titles: Object.fromEntries([...titles.map(doc => [doc.id, doc.get('titulo') || doc.id]),
        ...[...catalog.excursions.keys()].filter(id => globalIdFromSource(id)).map(id => [id, 'Catálogo global'])]),
      providers: [...catalog.parties.values()].filter(p => p.kind === 'provider').map(({ id, name, active }) => ({ id, name, active })),
      excursions: Array.from(catalog.excursions, ([id, config]) => ({ id, addonProviders: config.addonProviders ?? [] })),
      ledger: effectiveLedger(ledger).filter(row => row.kind === 'provider_payment')
        .map(({ id, kind, counterpartyId, currency, amount, reservationId }) => ({ id, kind, counterpartyId, currency, amount, reservationId })),
    };
    return NextResponse.json(
      { reservation: serializeFirestoreData({ ...priced, ...(legacyBaseUnitAmount !== null && { legacyBaseUnitAmount }) }),
        ...(payments ? { payments: serializeFirestoreData(payments.docs.map((doc) => ({ ...doc.data(), id: doc.id }))), serviceDueAt, serviceInfo, statusLink } : {}) },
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
    const requestBody = await request.json().catch(() => null);
    const confirmationCode = typeof requestBody?.confirmationCode === 'string' ? requestBody.confirmationCode.trim() : '';
    const result = await archiveReservation(guard.db, id, auditActor(request, guard.user), confirmationCode);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof ReservationArchiveConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[admin/reservas] No se pudo borrar la reserva', error);
    return NextResponse.json({ error: 'No se pudo completar el borrado de la reserva' }, { status: 500 });
  }
}
