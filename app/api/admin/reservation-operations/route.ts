import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { guardAdmin } from '@/lib/vendor-admin';
import { reservationOperationsSchema, reservationProviderRateSchema } from '@/lib/operations/schemas';
import { loadReservationCatalog, readCommercialCatalogs, snapshotOperations } from '@/lib/operations/server';
import { EMPTY_RESERVATION_OPERATIONS } from '@/lib/operations/types';
import type { LedgerEntry, PaymentRecord, ReservationOperations } from '@/lib/operations/types';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';
import { reservationFinancials, type BusinessReservation } from '@/lib/operations/calculations';
import { effectiveLedger, validateReservationProviderRate } from '@/lib/operations/finance';
import { moneyLabel } from '@/lib/operations/currency';
import { providerRatesRevision, providerRuleLabel, sameProviderRule } from '@/lib/operations/reservation-provider';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { isHotelSettlement, liveCommercialRates } from '@/lib/operations/commercial-rates';
import { assertAddonRates } from '@/lib/operations/addon-rates';
import { planSellerCorrection } from '@/lib/operations/seller-correction';

export const runtime = 'nodejs';
const idSchema = z.string().min(1).max(128).refine((id) => !id.includes('/'));
const sellerCorrectionSchema = z.object({
  expected: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  collectors: z.array(z.object({ id: z.string().min(1).max(1500), collector: z.enum(['baft', 'hotel']) })).max(450)
    .refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length),
});
const schema = z.object({
  reservationId: idSchema,
  operations: reservationOperationsSchema.optional(),
  providerId: idSchema.optional(),
  providerRate: reservationProviderRateSchema.optional(),
  sellerCorrection: sellerCorrectionSchema.optional(),
}).refine(({ operations, providerId, providerRate, sellerCorrection }) =>
  Boolean(operations || providerRate) && (!sellerCorrection || !!operations) && (!providerId || !operations?.providerId || operations.providerId === providerId));

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const packageId = idSchema.safeParse(new URL(request.url).searchParams.get('packageId'));
  if (!packageId.success) return NextResponse.json({ error: 'Excursión inválida.' }, { status: 400 });
  try {
    const catalog = await loadReservationCatalog(guard.db, packageId.data, new URL(request.url).searchParams.get('currency') ?? undefined);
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
    const { reservationId, operations: input, providerId = input?.providerId, providerRate, sellerCorrection } = parsed.data;
    const ref = guard.db.collection('reservas').doc(reservationId);
    const actor = auditActor(request, guard.user);
    const fingerprint = sellerCorrection ? digest([actor.uid, reservationId, input, providerId, providerRate, sellerCorrection.collectors]) : null;
    const receipt = sellerCorrection?.expected ? guard.db.collection('financeCorrections').doc(`seller_${sellerCorrection.expected}`) : null;
    const result = await guard.db.runTransaction(async (tx) => {
      const [snapshot, correction] = await Promise.all([tx.get(ref), receipt ? tx.get(receipt) : null]);
      const current = snapshot.data();
      if (!current) throw new Error('La reserva ya no existe.');
      if (correction?.exists) {
        if (correction.get('fingerprint') !== fingerprint) throw new Error('La corrección ya se registró con otros datos.');
        return { operations: current.operations as ReservationOperations };
      }
      const stored = { ...current, id: reservationId } as BusinessReservation;
      const [catalogFor, ledger, payments] = await Promise.all([
        readCommercialCatalogs(guard.db, tx, [stored], [input?.sellerHotelId ?? '', input?.pickupHotelId ?? '']),
        tx.get(guard.db.collection('operationsLedger').where('reservationId', '==', reservationId)),
        tx.get(ref.collection('payments')),
      ]);
      const entries = ledger.docs.map((doc) => ({ ...doc.data(), id: doc.id, reservationId })) as LedgerEntry[];
      const records = payments.docs.map((doc) => ({ ...doc.data(), id: doc.id, reservationId })) as PaymentRecord[];
      const catalog = catalogFor(stored);
      const priced = liveCommercialRates(stored, entries, catalog);
      const previous = priced.operations;
      const previousProviders = previous?.providers ?? [];
      const providerChanged = Boolean(providerId && (previousProviders.length !== 1 || previousProviders[0]?.providerId !== providerId));
      const resolvingAlternatives = previousProviders.length > 1 && previousProviders.some((p) => p.providerId === providerId)
        && providerRate?.source === 'current';
      if (providerRate && providerRate.expected !== providerRatesRevision(previous)) {
        throw new Error('El proveedor o su tarifa cambiaron. Actualizá la venta y volvé a intentar.');
      }
      if (providerRate && current.status === 'cancelled' && !resolvingAlternatives) throw new Error('No se puede editar la tarifa de una reserva cancelada.');
      if (providerRate && previousProviders.length > 1 && !providerChanged) throw new Error('Seleccioná un único proveedor para esta reserva.');
      if (providerRate && (providerChanged ? providerId !== providerRate.providerId
        : !previousProviders.some((provider) => provider.providerId === providerRate.providerId))) {
        throw new Error('La tarifa debe corresponder al proveedor de esta reserva.');
      }
      const active = effectiveLedger(entries);
      const serviceExecuted = reservationServiceExecuted({ status: current.status, createdByAdmin: current.createdByAdmin,
        serviceExecutedAt: current.serviceExecutedAt, operations: previous, statusHistory: current.statusHistory });
      const providerPayments = active.filter((entry) => entry.kind === 'provider_payment' &&
        (previousProviders.some(p => p.providerId === entry.counterpartyId) ||
          !previous?.addonProviders?.some(t => t.independent && t.providerId === entry.counterpartyId)));
      if (resolvingAlternatives && providerPayments.some((entry) => entry.counterpartyId !== providerId)) {
        throw new Error('Hay pagos vigentes a otro proveedor. Revisalos en Pagos antes de confirmar la asignación.');
      }
      if (providerChanged && !resolvingAlternatives && (current.status === 'cancelled' || serviceExecuted || providerPayments.length)) {
        throw new Error('No se puede cambiar el proveedor de una reserva cancelada, realizada o con pagos a proveedores registrados.');
      }
      const sellerChanged = !!input && (previous?.sellerHotelId ?? '') !== input.sellerHotelId;
      if (sellerCorrection && !sellerChanged) throw new Error('El vendedor cambió. Actualizá la venta antes de confirmar.');
      if (!sellerChanged && input && previous?.commissionMethod && previous.commissionMethod !== input.commissionMethod &&
        (payments.size || entries.some(isHotelSettlement))) throw new Error('No se puede cambiar el medio de comisión después de registrar movimientos');

      const useCurrentRate = providerRate?.source === 'current';
      const readCatalogProvider = providerChanged || useCurrentRate;
      const next = input || readCatalogProvider ? await snapshotOperations({
        ...(input ?? EMPTY_RESERVATION_OPERATIONS), providerId: useCurrentRate ? providerRate.providerId : providerId,
      }, catalog.excursion, {
        db: guard.db, tx, selectProvider: readCatalogProvider, currency: stored.currency ?? '',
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
        const proposed = liveCommercialRates({ ...priced, operations: { ...next!, providers: [selected], addonProviders: previous?.addonProviders } }, entries, catalog);
        assertAddonRates(proposed.operations?.addonProviders ?? [], providerRate.expectedAddonRates);
        const { cost, currency } = validateReservationProviderRate(proposed, records, entries, providerId, rule, resolvingAlternatives);
        const oldRate = previousProviders.length === 1 ? previousProviders[0].rule : undefined;
        const previousCost = reservationFinancials(priced, records, entries).providers[0]?.amount ?? null;
        if (!rule.value && !next?.costsComplete) throw new Error('Confirmá la comisión cero en la excursión.');
        providers = providers.map((item) => item.providerId === providerId ? selected : item);
        const before = oldRate && Number.isFinite(oldRate.value) ? `${providerRuleLabel(oldRate)} (proveedor: ${moneyLabel(previousCost, currency)})` : 'Sin tarifa anterior';
        const after = `${providerRuleLabel(rule)} (proveedor: ${moneyLabel(cost, currency)})`;
        providerNote = [providerNote, `Comisión de BAFT con ${selected.name}: ${before} → ${after} (tarifa vigente de la excursión).`].filter(Boolean).join(' ');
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
      const operations = liveCommercialRates({ ...stored, operations: { ...savedOperations, providers, costsComplete, addonProviders: previous?.addonProviders } }, entries, catalog).operations;
      let correctionPreview: ReturnType<typeof planSellerCorrection>['preview'] | undefined;
      if (sellerChanged) {
        const { changes, preview } = planSellerCorrection(priced, operations, records, entries, sellerCorrection?.collectors ?? []);
        const versions = [snapshot, ...payments.docs, ...ledger.docs].map((doc) =>
          [doc.ref.path, doc.updateTime?.seconds, doc.updateTime?.nanoseconds]);
        const expected = digest([fingerprint, versions, operations, preview, changes]);
        if (sellerCorrection && !receipt) return { preview: { ...preview, expected } };
        if (!sellerCorrection && preview.payments.length) throw new Error('Revisá los cobros de la reserva antes de cambiar quién realizó la venta.');
        if (sellerCorrection?.expected !== undefined && sellerCorrection.expected !== expected) {
          throw new Error('Los importes o las tarifas cambiaron. Volvé a abrir la vista previa.');
        }
        if (preview.issue) throw new Error(preview.issue);
        correctionPreview = preview;
        for (const { id, after } of changes) {
          tx.update(ref.collection('payments').doc(id), { collectedBy: after, collectorConfirmed: true, updatedAt: FieldValue.serverTimestamp() });
        }
        for (let start = 0; start < changes.length; start += 20) {
          const group = changes.slice(start, start + 20);
          appendAuditEvent(guard.db, tx, actor, {
            module: 'payments', action: 'update', recordId: reservationId, label: current.reservationCode || reservationId,
            before: { movimientos: group.map(({ id, before }) => ({ id, cobrador: before === 'hotel' ? preview.from : 'BAFT' })) },
            after: { movimientos: group.map(({ id, after }) => ({ id, cobrador: after === 'hotel' ? preview.to : 'BAFT' })), motivo: 'Corrección de vendedor' },
          });
        }
        if (receipt) tx.create(receipt, { fingerprint, createdAt: FieldValue.serverTimestamp() });
      }
      tx.update(ref, {
        operations,
        updatedAt: FieldValue.serverTimestamp(),
        ...(sellerChanged ? { financeVersion: FieldValue.increment(1) } : { statusHistory: FieldValue.arrayUnion({
          status: current.status, actor: 'admin', createdAt: new Date(),
          note: providerNote || 'Datos operativos actualizados',
        }) }),
      });
      appendAuditEvent(guard.db, tx, actor, {
        module: 'reservations', action: 'update', recordId: reservationId, label: current.reservationCode || reservationId,
        before: correctionPreview ? { ...stored.operations, saldoHotel: correctionPreview.before } : stored.operations,
        after: correctionPreview ? { ...operations, saldoHotel: correctionPreview.after, motivo: 'Corrección de vendedor' } : operations,
      });
      return { operations };
    }, sellerCorrection && !receipt ? { readOnly: true } : undefined);
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo actualizar' }, { status: 400 });
  }
}
