import { NextResponse } from 'next/server';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { guardVendor, toJson, type VendorContext } from '@/lib/vendor-guard';
import { isManualReservation, loadVendorReservations, referralBalances, toVendorRow } from '@/lib/vendor-reservations';
import { createReservaCore, patchReservaCore, type ReservaActorContext } from '@/lib/admin/reservas-core';
import { normalizeDigits, normalizeEmail } from '@/lib/reservas/code';
import { manualPassengerSchema, optionalBirthDate, optionalReservationEmail } from '@/lib/reservas/passengers';
import { prepareReservationOperations } from '@/lib/operations/lifecycle';
import { retireRecipientJobs } from '@/lib/sales/email-queue-server';
import { whatsappOnlyError } from '@/lib/reservas/customer-contact';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

function actorOf(ctx: VendorContext, request: Request): ReservaActorContext {
  return {
    email: ctx.email,
    role: 'vendor',
    audit: auditActor(request, ctx, 'vendor'),
    vendor: { id: ctx.vendorId, name: String(ctx.vendor.name ?? ctx.email), allowedPackages: ctx.allowedPackages },
  };
}

/** Devuelve la reserva solo si pertenece al vendedor. */
async function loadOwned(ctx: VendorContext, id: string) {
  const ref = ctx.db.collection('reservas').doc(id);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const data = snap.data() as any;
  if (data.referredBy?.vendorId !== ctx.vendorId) return null;
  return { ref, snap, data };
}

/**
 * GET            -> listado de ventas del vendedor (manuales y online)
 * GET ?id=<id>   -> detalle de una venta propia
 */
export async function GET(request: Request) {
  const ctx = await guardVendor(request);
  if (ctx instanceof NextResponse) return ctx;
  const id = new URL(request.url).searchParams.get('id')?.trim();

  try {
    if (!id) {
      return NextResponse.json({ ok: true, reservations: await loadVendorReservations(ctx.db, ctx.vendorId) });
    }

    const owned = await loadOwned(ctx, id);
    if (!owned) return fail('Reserva no encontrada', 404);
    const { snap, data, ref } = owned;

    const paymentsSnap = await ref.collection('payments').get();
    const payments = paymentsSnap.docs
      .map((p) => toJson({ id: p.id, ...(p.data() as any) }))
      .sort((a: any, b: any) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));

    const row = toVendorRow(snap, (await referralBalances(ctx.db, [snap])).get(snap.id) ?? null);
    return NextResponse.json({
      ok: true,
      reservation: {
        ...row,
        paymentMethod: data.paymentMethod ?? null,
        peopleAdults: data.peopleAdults ?? null,
        peopleMinors: data.peopleMinors ?? null,
        customerPhone: data.customerPhone ?? null,
        customerCountry: data.customerCountry ?? null,
        customerDocument: data.customerDocument ?? null,
        customerBirthDate: data.customerBirthDate ?? null,
        customerComments: data.customerComments ?? null,
        passengerDetails: toJson(data.passengerDetails ?? []),
        selectedExtras: toJson(data.selectedExtras ?? []),
        selectedSeats: data.selectedSeats ?? [],
        baseSubtotalAmount: Number(data.baseSubtotalAmount) || 0,
        extrasTotalAmount: Number(data.extrasTotalAmount) || 0,
        attachments: toJson(data.attachments ?? []),
        statusHistory: toJson(data.statusHistory ?? []),
        commission: {
          type: data.referredBy?.commissionType ?? null,
          value: data.referredBy?.commissionValue ?? null,
        },
        payments,
      },
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'No se pudo cargar la reserva', 500);
  }
}

/** Alta de venta manual: misma lógica que el admin, siempre a nombre del vendedor. */
export async function POST(request: Request) {
  const ctx = await guardVendor(request);
  if (ctx instanceof NextResponse) return ctx;
  return createReservaCore(request, actorOf(ctx, request));
}

const patchSchema = z.object({
  reservationId: z.string().min(1),
  action: z.enum(['cancel', 'update']).default('update'),
  note: z.string().max(500).optional(),
  customerName: z.string().trim().max(120).optional(),
  customerEmail: optionalReservationEmail.optional(),
  customerPhone: z.string().trim().max(40).nullable().optional(),
  customerCountry: z.string().trim().max(40).nullable().optional(),
  customerDocument: z.string().trim().max(40).nullable().optional(),
  customerBirthDate: optionalBirthDate.optional(),
  customerComments: z.string().trim().max(500).nullable().optional(),
  passengerDetails: z.array(manualPassengerSchema).max(49).optional(),
  attachments: z
    .array(z.object({ url: z.string().url(), name: z.string().max(200).optional(), type: z.string().max(50).optional(), key: z.string().optional() }))
    .max(20)
    .optional(),
});

/**
 * Editar datos del pasajero o cancelar una venta manual propia.
 * Las ventas online (MercadoPago / WeTravel) son de solo lectura.
 */
export async function PATCH(request: Request) {
  const ctx = await guardVendor(request);
  if (ctx instanceof NextResponse) return ctx;

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error.errors.map((e) => e.message).join(', '), 400);
  const body = parsed.data;

  const owned = await loadOwned(ctx, body.reservationId);
  if (!owned) return fail('Reserva no encontrada', 404);
  const { ref, data } = owned;

  if (!isManualReservation(data)) {
    return fail('Las ventas online son de solo lectura. Contactá al equipo si necesitás un cambio.', 403);
  }
  if (data.status !== 'pending' && data.status !== 'reserved') {
    return fail('Solo se pueden modificar ventas pendientes o reservadas.', 409);
  }

  try {
    if (body.action === 'cancel') {
      const inner = new Request(request.url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reservationId: body.reservationId,
          status: 'cancelled',
          note: body.note?.trim() || 'Cancelada por el vendedor',
        }),
      });
      return patchReservaCore(inner, actorOf(ctx, request));
    }

    const result = await ctx.db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      const data = current.data();
      if (!data || data.referredBy?.vendorId !== ctx.vendorId) return { error: 'Reserva no encontrada', status: 404 };
      if (!isManualReservation(data) || !['pending', 'reserved'].includes(data.status)) {
        return { error: 'Solo se pueden modificar ventas manuales pendientes o reservadas.', status: 409 };
      }
      const people = Number(data.people) || 1;
      if (body.passengerDetails && body.passengerDetails.length > Math.max(0, people - 1)) {
        return { error: 'La cantidad de pasajeros no coincide con la reserva.', status: 400 };
      }

      const now = Timestamp.now();
      const updates: Record<string, unknown> = { updatedAt: now };
      if (data.whatsappOnly && !body.customerEmail) {
        const error = whatsappOnlyError({ whatsappOnly: true,
          customerPhone: body.customerPhone === undefined ? data.customerPhone : body.customerPhone,
          customerCountry: body.customerCountry === undefined ? data.customerCountry : body.customerCountry });
        if (error) return { error, status: 400 };
      }
      if (body.customerName !== undefined) {
        updates.customerName = body.customerName;
        updates.customerNameLower = body.customerName.toLowerCase();
      }
      if (body.customerEmail !== undefined) {
        updates.customerEmail = body.customerEmail;
        updates.customerEmailLower = normalizeEmail(body.customerEmail);
        if (normalizeEmail(body.customerEmail) !== normalizeEmail(data.customerEmail)) {
          await retireRecipientJobs(ctx.db, tx, ref.id, auditActor(request, ctx, 'vendor'));
          updates.whatsappOnly = false;
          updates.statusLinkVersion = randomUUID();
          updates['emailDelivery.customerConfirmation'] = { status: 'not_sent', jobId: null };
          updates['emailDelivery.customerVoucher'] = { status: 'not_sent', jobId: null };
          updates.voucherSent = false;
          updates.voucherSentAt = null;
          updates.voucherScheduledAt = null;
        }
      }
      if (body.customerPhone !== undefined) {
        updates.customerPhone = body.customerPhone || null;
        updates.customerPhoneNormalized = normalizeDigits(body.customerPhone);
      }
      if (body.customerDocument !== undefined) {
        updates.customerDocument = body.customerDocument || null;
        updates.customerDocumentNormalized = normalizeDigits(body.customerDocument);
      }
      if (body.customerCountry !== undefined) updates.customerCountry = body.customerCountry || null;
      if (body.customerBirthDate !== undefined) updates.customerBirthDate = body.customerBirthDate;
      if (body.customerComments !== undefined) updates.customerComments = body.customerComments || null;
      if (body.passengerDetails) updates.passengerDetails = body.passengerDetails;
      const attachments = body.attachments?.map((a) => ({ id: randomUUID(), ...a, uploadedBy: 'vendor', createdAt: now })) ?? [];
      const previousAttachments = Array.isArray(data.attachments) ? data.attachments : [];
      if (attachments.length) updates.attachments = [...previousAttachments, ...attachments];
      const note = body.note?.trim() || 'Datos actualizados por el vendedor';
      updates.statusHistory = FieldValue.arrayUnion({ status: data.status, actor: 'vendor', actorEmail: ctx.email, note, createdAt: now });

      tx.update(ref, updates);
      appendAuditEvent(ctx.db, tx, auditActor(request, ctx, 'vendor'), {
        module: 'customers', action: 'update', recordId: ref.id, label: data.reservationCode || ref.id,
        before: Object.fromEntries(Object.keys(updates).map((field) => [field, current.get(field)])),
        after: { ...updates, note },
      });
      return { emailChanged: Boolean(updates.statusLinkVersion) };
    });
    if (result.error) return fail(result.error, result.status);
    if (result.emailChanged) await prepareReservationOperations(body.reservationId, true).catch((error) => console.error('[vendor/reservas] avisos:', error));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'No se pudo actualizar la reserva', 500);
  }
}
