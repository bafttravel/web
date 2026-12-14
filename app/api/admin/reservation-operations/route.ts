import { NextResponse } from 'next/server';
import { z } from 'zod';
import { FieldValue } from 'firebase-admin/firestore';
import { guardAdmin } from '@/lib/vendor-admin';
import { reservationOperationsSchema, reservationProviderRateSchema } from '@/lib/operations/schemas';
import { loadReservationCatalog, snapshotOperations } from '@/lib/operations/server';
import { EMPTY_RESERVATION_OPERATIONS } from '@/lib/operations/types';
import type { LedgerEntry, PackageOperations, PaymentRecord, ReservationOperations } from '@/lib/operations/types';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';
import { ruleAmount, type BusinessReservation } from '@/lib/operations/calculations';
import { effectiveLedger, validateReservationProviderRate } from '@/lib/operations/finance';
import { moneyLabel } from '@/lib/operations/currency';
import { providerRatesRevision, providerRuleLabel, sameProviderRule } from '@/lib/operations/reservation-provider';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';
const idSchema = z.string().min(1).max(128).refine((id) => !id.includes('/'));
const schema = z.object({
  reservationId: idSchema,
  operations: reservationOperationsSchema.optional(),
  providerId: idSchema.optional(),
  providerRate: reservationProviderRateSchema.optional(),
}).refine(({ operations, providerId, providerRate }) =>
  Boolean(operations || providerRate) && (!providerId || !operations?.providerId || operations.providerId === providerId));

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const packageId = idSchema.safeParse(new URL(request.url).searchParams.get('packageId'));
  if (!packageId.success) return NextResponse.json({ error: 'Excursión inválida.' }, { status: 400 });
  try {
    const catalog = await loadReservationCatalog(guard.db, packageId.data);
    return NextResponse.json(catalog, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'No se pudieron cargar los hoteles y proveedores de la excursión.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá los datos de operación' }, { status: 400 });
  try {
    const { reservationId, operations: input, providerId = input?.providerId, providerRate } = parsed.data;
    const ref = guard.db.collection('reservas').doc(reservationId);
    const operations = await guard.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (!current) throw new Error('La reserva ya no existe.');
      const packageId = String(current.packageId || current.experienceId || '');
      const previous = current.operations as ReservationOperations | undefined;
      const previousProviders = previous?.providers ?? [];
      const providerChanged = Boolean(providerId && (previousProviders.length !== 1 || previousProviders[0]?.providerId !== providerId));
      if (providerRate && providerRate.expected !== providerRatesRevision(previous)) {
        throw new Error('El proveedor o su tarifa cambiaron. Actualizá la venta y volvé a intentar.');
      }
      if (providerRate && current.status === 'cancelled') throw new Error('No se puede editar la tarifa de una reserva cancelada.');
      if (providerRate && (providerChanged ? providerId !== providerRate.providerId
        : !previousProviders.some((provider) => provider.providerId === providerRate.providerId))) {
        throw new Error('La tarifa debe corresponder al proveedor de esta reserva.');
      }
      const [packageOps, ledger, payments] = await Promise.all([
        packageId ? tx.get(guard.db.collection('packageOperations').doc(packageId)) : null,
        tx.get(guard.db.collection('operationsLedger').where('reservationId', '==', reservationId)),
        tx.get(ref.collection('payments')),
      ]);
      const hasHotelLedger = ledger.docs.some((doc) => ['hotel_payment', 'hotel_receipt', 'offset'].includes(String(doc.get('kind'))));
      const entries = ledger.docs.map((doc) => ({ ...doc.data(), id: doc.id, reservationId })) as LedgerEntry[];
      const serviceExecuted = reservationServiceExecuted({ status: current.status, createdByAdmin: current.createdByAdmin,
        serviceExecutedAt: current.serviceExecutedAt, operations: previous, statusHistory: current.statusHistory });
      if (providerChanged && (current.status === 'cancelled' || serviceExecuted || effectiveLedger(entries).some((entry) => entry.kind === 'provider_payment'))) {
        throw new Error('No se puede cambiar el proveedor de una reserva cancelada, realizada o con pagos a proveedores registrados.');
      }
      if (input && previous && previous.sellerHotelId !== input.sellerHotelId && (ledger.size || payments.size)) throw new Error('No se puede cambiar quién realizó la venta después de registrar movimientos');
      if (input && previous?.commissionMethod && previous.commissionMethod !== input.commissionMethod && (payments.size || hasHotelLedger)) throw new Error('No se puede cambiar el medio de comisión después de registrar movimientos');

      const useCurrentRate = providerRate?.source === 'current';
      const readCatalogProvider = providerChanged || useCurrentRate;
      const next = input || readCatalogProvider ? await snapshotOperations({
        ...(input ?? EMPTY_RESERVATION_OPERATIONS), providerId: useCurrentRate ? providerRate.providerId : providerId,
      }, packageOps?.data() as PackageOperations | undefined, {
        db: guard.db, tx, selectProvider: readCatalogProvider,
        allowInactive: previous ? [previous.pickupHotelId] : [],
        previousSeller: input ? previous : undefined,
        preserveProviders: readCatalogProvider ? undefined : { providers: previousProviders, costsComplete: previous?.costsComplete ?? false },
      }) : undefined;
      const updatedCatalogProviders = next?.providers ?? previousProviders;
      let providers = providerChanged ? updatedCatalogProviders : previousProviders;
      const costsComplete = providerChanged ? next?.costsComplete ?? false : previous?.costsComplete ?? false;
      let providerNote = providerChanged
        ? `Proveedor: ${previousProviders.map((provider) => provider.name).filter(Boolean).join(', ') || 'Sin asignar'} → ${providers[0].name}.`
        : '';
      if (providerRate) {
        const { providerId, rule } = providerRate;
        const selected = updatedCatalogProviders.find((provider) => provider.providerId === providerId);
        if (!selected) throw new Error('No se encontró el proveedor para actualizar la tarifa.');
        if (useCurrentRate && !sameProviderRule(selected.rule, rule)) {
          throw new Error('La tarifa de la excursión cambió. Volvé a cargar los proveedores antes de aplicarla.');
        }
        const reservation = { ...current, id: reservationId } as BusinessReservation;
        const paymentRecords = payments.docs.map((doc) => ({ ...doc.data(), id: doc.id, reservationId })) as PaymentRecord[];
        const { base, cost, currency } = validateReservationProviderRate(reservation, paymentRecords, entries, providerId, rule);
        const oldRate = previousProviders.find((provider) => provider.providerId === providerId)?.rule;
        const previousCost = ruleAmount(oldRate, base, reservation.people, currency);
        const provider = { ...selected, rule, zeroCostConfirmed: rule.value === 0, rateSource: useCurrentRate ? 'catalog' as const : 'manual' as const };
        providers = providers.map((item) => item.providerId === providerId ? provider : item);
        const before = oldRate && Number.isFinite(oldRate.value) ? `${providerRuleLabel(oldRate)} = ${moneyLabel(previousCost, currency)}` : 'Sin tarifa anterior';
        const after = `${providerRuleLabel(rule)} = ${moneyLabel(cost, currency)}`;
        providerNote = [providerNote, `Tarifa de ${provider.name}: ${before} → ${after}${useCurrentRate ? ' (tarifa vigente de la excursión)' : ''}.`].filter(Boolean).join(' ');
      }
      const savedOperations = input && next ? {
        ...next, serviceExecuted, automaticEmails: true,
        ...(previous && 'room' in previous ? { room: previous.room } : {}),
         ...(previous?.hotelCommissionParts && previous.sellerHotelId === next.sellerHotelId &&
           previous.commissionMethod === next.commissionMethod ? {
             hotelCommissionParts: previous.hotelCommissionParts,
             ...(previous.hotelCommissionPartsSource ? { hotelCommissionPartsSource: previous.hotelCommissionPartsSource } : {}),
           } : {}),
        ...(previous?.pickupHotelId === next.pickupHotelId ? { pickupAddress: input.pickupAddress } : {}),
      } : previous ?? next;
      if (!savedOperations) throw new Error('No se pudieron determinar los datos operativos de la reserva.');
      const operations: ReservationOperations = { ...savedOperations, providers, costsComplete };
      tx.update(ref, {
        operations,
        updatedAt: FieldValue.serverTimestamp(),
        statusHistory: FieldValue.arrayUnion({
          status: current.status, actor: 'admin', createdAt: new Date(),
          note: providerNote || 'Datos operativos actualizados',
        }),
      });
      appendAuditEvent(guard.db, tx, auditActor(request, guard.user), {
        module: 'reservations', action: 'update', recordId: reservationId, label: current.reservationCode || reservationId,
        before: previous, after: operations,
      });
      return operations;
    });
    return NextResponse.json({ ok: true, operations });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo actualizar' }, { status: 400 });
  }
}
