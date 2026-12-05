import { NextResponse } from 'next/server';
import { z } from 'zod';
import { FieldValue } from 'firebase-admin/firestore';
import { guardAdmin } from '@/lib/vendor-admin';
import { reservationOperationsSchema } from '@/lib/operations/schemas';
import { listReservationProviders, snapshotOperations } from '@/lib/operations/server';
import type { PackageOperations, ReservationOperations } from '@/lib/operations/types';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';

export const runtime = 'nodejs';
const idSchema = z.string().min(1).max(128).refine((id) => !id.includes('/'));
const schema = z.object({ reservationId: idSchema, operations: reservationOperationsSchema });

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const packageId = idSchema.safeParse(new URL(request.url).searchParams.get('packageId'));
  if (!packageId.success) return NextResponse.json({ error: 'Excursión inválida.' }, { status: 400 });
  try {
    const providers = await listReservationProviders(guard.db, packageId.data);
    return NextResponse.json({ providers }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'No se pudieron cargar los proveedores de la excursión.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá los datos de operación' }, { status: 400 });
  try {
    const { reservationId, operations: input } = parsed.data;
    const ref = guard.db.collection('reservas').doc(reservationId);
    const operations = await guard.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (!current) throw new Error('La reserva ya no existe.');
      const packageId = String(current.packageId ?? current.experienceId ?? '');
      const previous = current.operations as ReservationOperations | undefined;
      const providerChanged = Boolean(input.providerId && (previous?.providers?.length !== 1 || previous.providers[0]?.providerId !== input.providerId));
      const [packageOps, ledger, payments] = await Promise.all([
        packageId ? tx.get(guard.db.collection('packageOperations').doc(packageId)) : null,
        tx.get(guard.db.collection('operationsLedger').where('reservationId', '==', reservationId)),
        tx.get(ref.collection('payments')),
      ]);
      const hasHotelLedger = ledger.docs.some((doc) => ['hotel_payment', 'hotel_receipt', 'offset'].includes(String(doc.get('kind'))));
      const reversed = new Set(ledger.docs.filter((doc) => doc.get('kind') === 'reversal').map((doc) => doc.get('reversalOf')));
      const hasProviderPayments = ledger.docs.some((doc) => doc.get('kind') === 'provider_payment' && !reversed.has(doc.id));
      const serviceExecuted = reservationServiceExecuted({ status: current.status, createdByAdmin: current.createdByAdmin,
        serviceExecutedAt: current.serviceExecutedAt, operations: previous, statusHistory: current.statusHistory });
      if (providerChanged && (current.status === 'cancelled' || serviceExecuted || hasProviderPayments)) {
        throw new Error('No se puede cambiar el proveedor de una reserva cancelada, realizada o con pagos a proveedores registrados.');
      }
      if (previous && previous.sellerHotelId !== input.sellerHotelId && (ledger.size || payments.size)) throw new Error('No se puede cambiar quién realizó la venta después de registrar movimientos');
      if (previous?.commissionMethod && previous.commissionMethod !== input.commissionMethod && (payments.size || hasHotelLedger)) throw new Error('No se puede cambiar el medio de comisión después de registrar movimientos');

      const next = await snapshotOperations(input, packageOps?.data() as PackageOperations | undefined, {
        db: guard.db, tx, selectProvider: providerChanged,
        allowInactive: previous ? [previous.sellerHotelId, previous.pickupHotelId] : [],
        preserveProviders: providerChanged ? undefined : { providers: previous?.providers ?? [], costsComplete: previous?.costsComplete ?? false },
      });
      const operations = {
        ...next, serviceExecuted, automaticEmails: true,
        ...(previous && 'room' in previous ? { room: previous.room } : {}),
        ...(previous?.sellerHotelId === next.sellerHotelId ? { commissions: previous.commissions, sellerHotelName: previous.sellerHotelName } : {}),
        ...(previous?.pickupHotelId === next.pickupHotelId ? { pickupAddress: input.pickupAddress } : {}),
      };
      tx.update(ref, {
        operations,
        updatedAt: FieldValue.serverTimestamp(),
        statusHistory: FieldValue.arrayUnion({
          status: current.status, actor: 'admin', createdAt: new Date(),
          note: providerChanged
            ? `Proveedor: ${previous?.providers?.map((provider) => provider.name).filter(Boolean).join(', ') || 'Sin asignar'} → ${next.providers[0].name}.`
            : 'Datos operativos actualizados',
        }),
      });
      return operations;
    });
    return NextResponse.json({ ok: true, operations });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo actualizar' }, { status: 400 });
  }
}
