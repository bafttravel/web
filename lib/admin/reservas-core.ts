import { NextResponse } from 'next/server';
import { addonChoiceSchema, reservationOperationsSchema } from '@/lib/operations/schemas';
import { readAddonConfigs, readCounterparties, snapshotOperations } from '@/lib/operations/server';
import { addonPartyIds, assertAddonRates, importedPackageIds, MAX_RESERVATION_ADDONS, promoteManualService, selectedAddonRates, validateNewServices, type AddonChoice } from '@/lib/operations/addon-rates';
import { createGlobalService, registerServiceUses } from './global-addons-server';
import type { GlobalAddon } from '@/lib/operations/global-addons';
import { AddonConflict, validateAddonChange } from './reservation-addon-server';
import type { BusinessReservation } from '@/lib/operations/calculations';
import { EMPTY_RESERVATION_OPERATIONS, type PackageOperations } from '@/lib/operations/types';
import { adminDb } from '@/lib/firebaseAdmin';
import { FieldValue as AdminFieldValue, Timestamp as AdminTimestamp } from 'firebase-admin/firestore';
import { prepareReservationOperations } from '@/lib/operations/lifecycle';
import { collectorForPayment, commissionPaymentMethod, correctedPaymentCollector, recordedPaymentCollector, signedPayment } from '@/lib/operations/calculations';
import type { PaymentRecord } from '@/lib/operations/types';
import { z } from 'zod';
import { getReservaById } from '@/lib/reservas';
import { getPaqueteById } from '@/lib/paquetes';
import { randomUUID } from 'crypto';
import { doc, getDoc, Timestamp } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { getVendorById, getReferralByCode } from '@/lib/vendors';
import {
  computeCommission,
  reservationHasConfirmedPayment,
  resolvePayoutStatus,
  isConfirmedPayment,
} from '@/lib/referrals';
import { buildBaseSeatReservationSeats, getSeatDepartureId, seatIdsFromLabels } from '@/lib/seats/server';
import {
  normalizeDigits,
  normalizeEmail,
  reserveNextReservationCode,
} from '@/lib/reservas/code';
import type { SeatLayoutTemplate, SeatStatus } from '@/types';
import { buildDefaultEmailDelivery } from '@/lib/sales/status';
import { buildEmailDeliveryState, buildEmailJobDocument, canCancelEmailJob, emailDeliveryPathForJobType } from '@/lib/sales/email-jobs';
import { getFromEmail } from '@/lib/resend';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';
import {
  buildAdminNuevaReservaHtml,
  buildAdminNuevaReservaText,
  buildClienteCompraConfirmadaHtml,
  buildClienteCompraConfirmadaText,
  buildClienteVoucherEmail,
} from '@/lib/emails/reserva-confirmada';
import { INTERNAL_NOTIFICATIONS_EMAIL, SITE_NAME } from '@/lib/constants';
import {
  computeReservationPricing,
  getPackageAddonOptions,
  isManualBookingEnabled,
  manualReservationCurrency,
  resolveDepartureConfig,
  resolveReservationExtraSelections,
} from '@/lib/packages/resolve-departure';
import { buildReservationPricingSnapshot } from '@/lib/sales/orchestrator';
import { buildReservationAttachment } from '@/lib/reservas/attachments';
import { linkReservaAttachments, removeReservaAttachmentsById } from '@/lib/admin/reservation-attachments';
import { manualPassengerSchema, optionalBirthDate, optionalReservationEmail } from '@/lib/reservas/passengers';
import { isCorporateEmail, whatsappOnlyError } from '@/lib/reservas/customer-contact';
import { contactRevision, reviewDaysUntil } from '@/lib/sales/email-review';
import { retireRecipientJobs } from '@/lib/sales/email-queue-server';
import { changeReservationItinerary, itinerarySchema } from '@/lib/admin/reservation-itinerary';
import { reservationExtraLineAmount } from '@/lib/reservas/extra-pricing';
import { computeVentaFinance } from '@/lib/sales/finance';
import { argentinaDateKey, resolveAdminMovementDate } from '@/lib/admin/dates';
import { initialReservationStatusError, manualDepartureError } from '@/lib/admin/manual-reservation';
import { calculateVoucherReminderSchedule, voucherScheduleFields } from '@/lib/vouchers/schedule';
import { appendAuditEvent } from './audit-server';
import type { AuditActor } from './audit';

const COLLECTION = 'reservas';

export type ReservaActorContext = {
  email: string;
  role: 'admin' | 'vendor';
  audit?: AuditActor;
  /** Solo para role === 'vendor': el vendedor autenticado. */
  vendor?: { id: string; name: string; allowedPackages: string[] | null };
};

const reservationStatusEnum = z.enum(['pending', 'reserved', 'completed', 'cancelled']);
const attachmentSchema = z.object({
  url: z.string().url(),
  name: z.string().max(200).optional(),
  type: z.string().max(50).optional(),
  uploadedBy: z.enum(['admin', 'user', 'vendor']).default('admin'),
  key: z.string().optional(),
});

const paymentMovementSchema = z.object({
  movementType: z.enum(['payment', 'extra', 'discount', 'refund', 'adjustment']),
  amount: z.number().int().positive(),
  currency: z.string().min(3).max(10).optional(),
  method: z.string().min(2).max(30),
  collectedBy: z.enum(['baft', 'hotel']).optional(),
  reference: z.string().max(80).optional(),
  message: z.string().trim().max(160).default(''),
  occurredAt: z.string().datetime().optional(),
  occurredOn: z.string().max(10).optional(),
});

/**
 * Adicional manual (creación/edición de reservas): título + precio los define
 * el admin, sin depender del catálogo del paquete. Es lo que permite sumar
 * un adicional creado para otra excursión.
 */
const manualExtraSchema = z.object({
  choice: addonChoiceSchema.nullable().optional(),
  catalogKey: z.string().regex(/^(?:(?:pkg|catalog):[\w-]{1,128}:[^/]{1,128}|global:[\w-]{1,128})$/).optional(),
  saveGlobal: z.boolean().optional(),
  title: z.string().trim().min(1).max(120),
  price: z.number().min(0.01).max(999999999),
  scope: z.enum(['per_booking', 'per_person']).optional(),
});

const addonRevisions = {
  expectedRates: z.string().max(16000).optional(),
  expectedAddonRates: z.string().max(16000).optional(),
};
const addonEditSchema = z.object({
  ...addonRevisions,
  index: z.number().int().min(0).max(500),
  expectedLabel: z.string().max(500),
  expectedAmount: z.number().int().min(0),
});
const correctionMovementSchema = z.object({
  paymentId: z.string().min(1).max(180),
  movementType: z.enum(['payment', 'extra', 'discount', 'refund', 'adjustment']),
  amount: z.number().int().positive(),
  method: z.string().min(2).max(30),
  collectedBy: z.enum(['baft', 'hotel']).optional(),
  reference: z.string().max(80).optional(),
  message: z.string().trim().max(160).default(''),
  reason: z.string().trim().min(3).max(160),
  occurredAt: z.string().datetime().optional(),
  occurredOn: z.string().max(10).optional(),
});

const adminReservaSchema = z.object({
  requestId: z.string().uuid().optional(),
  operations: reservationOperationsSchema.optional(),
  initialPayment: z.object({
    method: z.enum(['pending', 'cash', 'transfer', 'card']),
    amount: z.number().int().min(0).optional(),
    occurredOn: z.string().max(10).optional(),
    currency: z.enum(['ARS', 'USD', 'BRL', 'EUR']).optional(),
  }).optional(),
  initialStatus: reservationStatusEnum.optional(),
  discount: z.number().int().positive().max(99999999999).optional(),
  complimentary: z.literal(true).optional(),
  packageId: z.string().min(1),
  date: z.string().min(1),
  people: z.number().int().min(1).optional(),
  peopleAdults: z.number().int().min(0).max(50).optional(),
  peopleMinors: z.number().int().min(0).max(50).optional(),
  depositPercentAdults: z.number().min(0).max(100).optional(),
  depositPercentMinors: z.number().min(0).max(100).optional(),
  customerEmail: optionalReservationEmail.default(''),
  whatsappOnly: z.boolean().optional(),
  customerName: z.string().trim().max(120).default(''),
  customerPhone: z.string().max(40).optional(),
  customerCountry: z.string().max(40).optional(),
  customerDocument: z.string().max(40).optional(),
  customerBirthDate: optionalBirthDate.optional(),
  customerComments: z.string().max(500).optional(),
  passengerDetails: z.array(manualPassengerSchema).max(49).optional(),
  attachments: z.array(attachmentSchema).optional(),
  status: reservationStatusEnum.optional(),
  statusNote: z.string().max(500).optional(),
  vendorId: z.string().min(1).optional(),
  referralCode: z.string().max(60).optional(),
  selectedExtraCodes: z.array(z.enum(['cocheCama', 'panoramicos', 'cafeteras'])).max(10).optional(),
  addonIds: z.array(z.string().min(1).max(80)).max(MAX_RESERVATION_ADDONS).optional(),
  manualExtras: z.array(manualExtraSchema).max(MAX_RESERVATION_ADDONS).optional(),
  expectedAddonRates: addonRevisions.expectedAddonRates,
  selectedSeats: z.array(z.string().min(1).max(20)).max(200).optional(),
}).refine((data) => {
  const a = typeof data.peopleAdults === 'number' ? data.peopleAdults : 0;
  const m = typeof data.peopleMinors === 'number' ? data.peopleMinors : 0;
  const total = a + m;
  if (total > 0) return total >= 1 && total <= 50;
  return typeof data.people === 'number' && data.people >= 1 && data.people <= 50;
}).superRefine((data, ctx) => {
  const invalidContact = whatsappOnlyError(data);
  if ((data.addonIds?.length ?? 0) + (data.manualExtras?.length ?? 0) > MAX_RESERVATION_ADDONS)
    ctx.addIssue({ code: 'custom', path: ['manualExtras'], message: `Podés sumar hasta ${MAX_RESERVATION_ADDONS} adicionales por reserva.` });
  if (invalidContact) ctx.addIssue({ code: 'custom', path: ['customerPhone'], message: invalidContact });
  const a = typeof data.peopleAdults === 'number' ? data.peopleAdults : 0;
  const m = typeof data.peopleMinors === 'number' ? data.peopleMinors : 0;
  const total = a + m;
  const people = total > 0 ? total : typeof data.people === 'number' ? data.people : 0;
  const additionalTravelers = Math.max(0, people - 1);
  const passengerCount = Array.isArray(data.passengerDetails) ? data.passengerDetails.length : 0;
  if (passengerCount > additionalTravelers) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['passengerDetails'],
      message: 'La cantidad de pasajeros no coincide con la reserva.',
    });
  }
});

const adminUpdateSchema = z.object({
  reservationId: z.string().min(1),
  status: reservationStatusEnum.optional(),
  note: z.string().max(500).optional(),
  attachments: z.array(attachmentSchema).optional(),
  removeAttachments: z.array(z.object({ id: z.string().min(1) })).optional(),
  date: z.string().min(1).optional(),
  itinerary: itinerarySchema.optional(),
  complimentary: z.literal(true).optional(),
  enqueueCustomerConfirmationEmail: z.boolean().optional(),
  vendorId: z.string().min(1).optional(),
  referralCode: z.string().max(60).optional(),
  clearReferredBy: z.boolean().optional(),
  enqueueCustomerVoucherEmail: z.boolean().optional(),
  sendEmailNow: z.boolean().optional(),
  enqueueAdminNotificationEmail: z.boolean().optional(),
  addPaymentEvent: paymentMovementSchema.optional(),
  correctPaymentEvent: correctionMovementSchema.optional(),
  updateContact: z.object({
    revision: z.string().regex(/^\d+:\d+$/),
    customerEmail: optionalReservationEmail,
    customerPhone: z.string().trim().max(40),
    whatsappOnly: z.boolean(),
  }).strict().optional(),
  updateCustomer: z.object({
    customerName: z.string().trim().max(120),
    customerEmail: optionalReservationEmail,
    whatsappOnly: z.boolean().optional(),
    customerPhone: z.string().trim().max(40).optional(),
    customerCountry: z.string().trim().max(80).optional(),
    customerDocument: z.string().trim().max(40).optional(),
    customerBirthDate: optionalBirthDate.optional(),
    customerComments: z.string().trim().max(1000).optional(),
    passengerDetails: z.array(manualPassengerSchema).max(49).optional(),
  }).optional(),
  /** Sumar un adicional existente a una venta ya creada (edición). */
  addAddonExtra: manualExtraSchema.extend(addonRevisions).optional(),
  updateAddonExtra: addonEditSchema.extend({
    choice: addonChoiceSchema.nullable().optional(),
    title: z.string().trim().min(1).max(120),
    amount: z.number().int().min(0).max(99999999999),
    scope: z.enum(['per_booking', 'per_person']),
  }).optional(),
  removeAddonExtra: addonEditSchema.optional(),
});

function parseDate(value: unknown): string {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return 'sin-fecha';
}

function getErrorMessage(error: unknown, fallback = 'Error desconocido'): string {
  return error instanceof Error ? error.message : fallback;
}

function formatEmailDate(date: string): string {
  if (!date || date === 'sin-fecha') return 'A coordinar';
  try {
    return new Date(`${date}T12:00:00`).toLocaleDateString('es-AR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return date;
  }
}

function formatEmailAmount(amountTotal: number, currency: string): string {
  const value = (amountTotal ?? 0) / 100;
  const normalized = String(currency || 'ARS').toUpperCase();
  if (normalized === 'ARS') return `$${value.toLocaleString('es-AR')}`;
  if (normalized === 'BRL') return `R$ ${value.toLocaleString('pt-BR')}`;
  if (normalized === 'USD') return `USD ${value.toLocaleString('en-US')}`;
  return `${value.toFixed(2)} ${normalized}`;
}

function normalizePaymentMovementStatus(movementType: z.infer<typeof paymentMovementSchema>['movementType']): string {
  if (movementType === 'payment') return 'paid';
  if (movementType === 'refund') return 'refunded';
  return 'recorded';
}

function normalizePaymentMovementMethod(method: string, movementType: z.infer<typeof paymentMovementSchema>['movementType']): string {
  const normalized = String(method || '').trim().toLowerCase();
  if (normalized) return normalized;
  return movementType === 'payment' ? 'admin' : 'manual';
}

async function resolveReservationReferralAssignment(params: {
  currency?: string;
  packageId: string;
  amountTotal: number;
  people: number;
  status: z.infer<typeof reservationStatusEnum>;
  vendorId?: string;
  referralCode?: string;
  existingPayoutStatus?: 'pending' | 'accrued' | 'paid' | 'cancelled' | null;
  hasConfirmedPayment?: boolean;
}) {
  const packageId = String(params.packageId || '').trim();
  if (!packageId) {
    throw new Error('No se pudo identificar el paquete de la venta.');
  }

  const paquete = await getPaqueteById(packageId).catch(() => null);
  const commissionOverride =
    paquete?.bookingConfig?.referralCommission
      ? {
          type: paquete.bookingConfig.referralCommission.type,
          value: paquete.bookingConfig.referralCommission.value,
          currency: paquete.bookingConfig.referralCommission.currency,
        }
      : undefined;
  const payoutStatus = resolvePayoutStatus({
    status: params.status,
    hasConfirmedPayment: Boolean(params.hasConfirmedPayment),
    current: params.existingPayoutStatus,
  });

  const referralCode = String(params.referralCode ?? '').trim();
  if (referralCode) {
    const link = await getReferralByCode(referralCode).catch(() => null);
    if (!link) {
      throw new Error('El código de vendedor no existe o está inactivo.');
    }
    if (link.experienceId && String(link.experienceId) !== packageId) {
      throw new Error('El código elegido no corresponde a este paquete.');
    }
    const vendor = await getVendorById(link.vendorId).catch(() => null);
    if (!vendor || !vendor.active) {
      throw new Error('El vendedor asociado al código no está disponible.');
    }
    const allowedPackages = vendor.allowedPackages ?? vendor.allowedExperiences ?? null;
    if (Array.isArray(allowedPackages) && allowedPackages.length > 0 && !allowedPackages.includes(packageId)) {
      throw new Error('El vendedor no tiene habilitado este paquete.');
    }
    const comm = computeCommission({
      currency: params.currency,
      amountTotal: params.amountTotal,
      people: params.people,
      vendor,
      commissionOverride,
    });
    return {
      vendorId: vendor.id,
      vendorName: vendor.name,
      code: link.code,
      channel: 'link' as const,
      commissionType: comm.type,
      commissionValue: comm.value,
      commissionCurrency: comm.currency,
      commissionAmount: comm.commissionAmount,
      payoutStatus,
    };
  }

  const vendorId = String(params.vendorId ?? '').trim();
  if (vendorId) {
    const vendor = await getVendorById(vendorId).catch(() => null);
    if (!vendor || !vendor.active) {
      throw new Error('El vendedor seleccionado no está disponible.');
    }
    const allowedPackages = vendor.allowedPackages ?? vendor.allowedExperiences ?? null;
    if (Array.isArray(allowedPackages) && allowedPackages.length > 0 && !allowedPackages.includes(packageId)) {
      throw new Error('El vendedor seleccionado no opera este paquete.');
    }
    const comm = computeCommission({
      currency: params.currency,
      amountTotal: params.amountTotal,
      people: params.people,
      vendor,
      commissionOverride,
    });
    return {
      vendorId: vendor.id,
      vendorName: vendor.name,
      channel: 'manual' as const,
      commissionType: comm.type,
      commissionValue: comm.value,
      commissionCurrency: comm.currency,
      commissionAmount: comm.commissionAmount,
      payoutStatus,
    };
  }

  return null;
}

async function enqueueReservationEmailJob(options: {
  reservationId: string;
  type: 'cliente_confirmacion_compra' | 'cliente_voucher_48hs' | 'admin_aviso';
  actor?: AuditActor;
}) {
  const firestore = adminDb;
  if (!firestore) throw new Error('Firestore Admin no disponible.');
  const reservation = await getReservaById(options.reservationId);
  if (!reservation) throw new Error('Venta no encontrada');

  const reservationCode = String((reservation as any).reservationCode ?? reservation.id);
  const siteUrl = String(process.env.NEXT_PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '');
  const lookupUrl = siteUrl
    ? `${siteUrl}/consultar-reserva?code=${encodeURIComponent(reservationCode)}`
    : undefined;
  const peopleLabel = reservation.people === 1 ? '1 persona' : `${reservation.people} personas`;
  const seatsLabel = Array.isArray((reservation as any).selectedSeats) && (reservation as any).selectedSeats.length > 0
    ? (reservation as any).selectedSeats.join(', ')
    : undefined;
  const emailData = {
    customerName: reservation.customerName ?? '',
    experienceTitle: reservation.packageTitle || reservation.experienceTitle || SITE_NAME,
    dateFormatted: formatEmailDate(reservation.date),
    peopleLabel,
    seatsLabel,
    amountFormatted: formatEmailAmount(reservation.amountTotal ?? 0, reservation.currency ?? 'ARS'),
    reservationCode,
    lookupUrl,
    sessionId: reservation.orderId || reservation.id,
    customerEmail: reservation.customerEmail ?? '',
    customerPhone: reservation.customerPhone,
    customerCountry: reservation.customerCountry,
    customerComments: reservation.customerComments,
  };

  const now = AdminTimestamp.now();
  const jobId = `${options.reservationId}_${options.type}_${Date.now()}`;
  const jobs = firestore.collection('emailJobs');
  const emailJobRef = jobs.doc(jobId);
  const reservationRef = firestore.collection(COLLECTION).doc(options.reservationId);
  const voucherEmail = options.type === 'cliente_voucher_48hs' ? buildClienteVoucherEmail(emailData) : null;
  const isConfirmation = options.type === 'cliente_confirmacion_compra';
  const subject = voucherEmail?.subject ?? (isConfirmation
    ? `Compra confirmada: ${emailData.experienceTitle}`
    : `Nueva venta: ${reservation.packageTitle || reservation.experienceTitle || 'Paquete'} — ${reservation.customerName || reservation.customerEmail}`);
  const html = voucherEmail?.html ?? (isConfirmation ? buildClienteCompraConfirmadaHtml(emailData) : buildAdminNuevaReservaHtml(emailData));
  const text = voucherEmail?.text ?? (isConfirmation ? buildClienteCompraConfirmadaText(emailData) : buildAdminNuevaReservaText(emailData));
  const deliveryPath = emailDeliveryPathForJobType(options.type);
  const deliveryKey = deliveryPath.split('.')[1];

  return firestore.runTransaction(async (tx) => {
    const [existing, current] = await Promise.all([tx.get(emailJobRef), tx.get(reservationRef)]);
    if (existing.exists) return jobId;
    const record = current.data();
    if (!record || record.status === 'cancelled') throw new Error('La reserva ya no está disponible para este envío.');
    const isCustomerEmail = options.type !== 'admin_aviso';
    const to = isCustomerEmail ? normalizeEmail(record.customerEmail) : INTERNAL_NOTIFICATIONS_EMAIL;
    if (!to) throw new Error('La reserva no tiene un destinatario para este correo.');
    const version = record.statusLinkVersion ?? null;
    const activeId = record.emailDelivery?.[deliveryKey]?.jobId;
    const active = typeof activeId === 'string' && activeId && !activeId.includes('/')
      ? (await tx.get(jobs.doc(activeId))).data()
      : undefined;
    if (active && (active.type === options.type || voucherEmail && active.type === 'cliente_confirmacion') &&
        normalizeEmail(active.to) === normalizeEmail(to) && (!isCustomerEmail || (active.statusLinkVersion ?? null) === version) &&
        (['pending', 'sending', 'failed'].includes(active.status) || voucherEmail && active.status === 'sent')) {
      return activeId;
    }
    let nextAttemptAt = now;
    let voucherFields;
    if (voucherEmail) {
      const schedule = calculateVoucherReminderSchedule({
        date: record.date, departureTime: record.operations?.pickupTime || record.pickupPointTime || record.serviceStartTime || record.departureTime,
        timeZone: record.timeZone ?? record.timezone, nowMs: now.toMillis(),
      });
      if (schedule.kind !== 'scheduled') throw new Error('La reserva necesita una salida futura para programar el voucher.');
      nextAttemptAt = AdminTimestamp.fromMillis(schedule.nextAttemptAtMs);
      voucherFields = voucherScheduleFields(schedule);
    }
    tx.set(emailJobRef, buildEmailJobDocument({
      type: options.type,
      to,
      from: getFromEmail(),
      subject,
      html,
      text,
      reservationId: options.reservationId,
      now,
      nextAttemptAt,
      extra: {
        ...voucherFields,
        ...(isCustomerEmail ? { statusLinkVersion: version } : {}),
      },
    }));
    tx.update(reservationRef, {
      [deliveryPath]: buildEmailDeliveryState({ status: 'queued', now, jobId }),
      ...(voucherFields ? { voucherScheduledAt: nextAttemptAt, voucherSent: false, voucherSentAt: null } : {}),
      updatedAt: now,
    });
    if (options.actor) appendAuditEvent(firestore, tx, options.actor, {
      module: 'emails', action: 'create', recordId: jobId, label: reservationCode,
      after: { reservationId: reservationRef.id, type: options.type, to, status: 'pending', nextAttemptAt },
    });
    return jobId;
  });
}

export async function createReservaCore(request: Request, ctx: ReservaActorContext) {
  const adminUser = { email: ctx.email };
  const isVendor = ctx.role === 'vendor';

  let payload: z.infer<typeof adminReservaSchema>;
  try {
    const body = await request.json();
    payload = adminReservaSchema.parse({
      ...body,
      date: parseDate(body.date),
    });
  } catch (error) {
    console.error('[admin/reservas] Error parseando payload:', error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.errors.map((item) => item.message).join(', ') },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
  }

  if (isVendor && (payload.initialStatus || payload.complimentary)) {
    return NextResponse.json({ error: 'El estado inicial de Admin no está disponible en el portal de vendedores.' }, { status: 403 });
  }
  if (payload.complimentary && payload.initialStatus !== 'completed') {
    return NextResponse.json({ error: 'Para registrar una cortesía, elegí el estado Confirmada.' }, { status: 400 });
  }

  const paquete = await getPaqueteById(payload.packageId);
  if (!paquete) {
    return NextResponse.json({ error: 'Paquete no encontrado' }, { status: 404 });
  }
  if (!isVendor && !isManualBookingEnabled(paquete)) {
    return NextResponse.json({ error: 'La excursión no está disponible para reservas manuales.' }, { status: 400 });
  }

  if (isVendor && ctx.vendor) {
    const allowed = ctx.vendor.allowedPackages;
    if ((paquete as any).visible === false) {
      return NextResponse.json({ error: 'La excursión no está disponible.' }, { status: 404 });
    }
    if (allowed && allowed.length > 0 && !allowed.includes(paquete.id)) {
      return NextResponse.json({ error: 'No tenés permiso para este paquete.' }, { status: 403 });
    }
    // El vendedor siempre carga ventas a su nombre y sin estados finales.
    payload.vendorId = ctx.vendor.id;
    payload.referralCode = undefined;
    if (payload.manualExtras?.length) {
      const options = getPackageAddonOptions(paquete as any);
      const allowedExtras = payload.manualExtras.every((extra) => {
        const matches = options.filter(o => o.title === extra.title && o.price === extra.price &&
          (!extra.catalogKey || extra.catalogKey === `pkg:${paquete.id}:${o.id}`));
        if (matches.length !== 1 || extra.choice || extra.saveGlobal ||
          (extra.scope ?? 'per_person') !== (matches[0].scope ?? 'per_person')) return false;
        extra.scope = matches[0].scope ?? 'per_person';
        extra.catalogKey = `pkg:${paquete.id}:${matches[0].id}`;
        return true;
      });
      if (!allowedExtras) {
        return NextResponse.json({ error: 'Los adicionales elegidos no corresponden a esta excursión.' }, { status: 400 });
      }
    }
    if (payload.status !== 'pending') payload.status = 'reserved';
  }

  try {
    const packageSlug = paquete.slug ?? paquete.id;
    const bc = paquete.bookingConfig;
    const departureConfig = resolveDepartureConfig(paquete, payload.date);
    const maxPeople = departureConfig.maxPeople;
    const adults = Math.max(0, Number((payload as any).peopleAdults ?? 0) || 0);
    const minors = Math.max(0, Number((payload as any).peopleMinors ?? 0) || 0);
    const derivedPeople = adults + minors;
    const people = derivedPeople > 0 ? derivedPeople : Math.max(1, Number((payload as any).people ?? 1) || 1);
    const peopleAdults = derivedPeople > 0 ? adults : null;
    const peopleMinors = derivedPeople > 0 ? minors : null;
    const depositPercentAdults = typeof (payload as any).depositPercentAdults === 'number' ? Number((payload as any).depositPercentAdults) : null;
    const depositPercentMinors = typeof (payload as any).depositPercentMinors === 'number' ? Number((payload as any).depositPercentMinors) : null;

    if (people > maxPeople) {
      return NextResponse.json({ error: `Máximo permitido por reserva: ${maxPeople}` }, { status: 400 });
    }
    const dateError = manualDepartureError(payload.date);
    if (dateError) return NextResponse.json({ error: dateError }, { status: 400 });
    const departureAvailable = isVendor ? departureConfig.enabled : departureConfig.exists;
    if (!departureAvailable || payload.date === 'sin-fecha' && paquete.salidas?.some((departure) => departure.fecha)) {
      return NextResponse.json({ error: 'La fecha seleccionada no está habilitada para este paquete.' }, { status: 400 });
    }

    // The underlying service stays reserved even when the commercial status is Confirmada.
    const status = (payload.initialStatus ?? payload.status) === 'cancelled' ? 'cancelled' : 'reserved';
    const selectedSeats = Array.isArray(payload.selectedSeats)
      ? Array.from(new Set(payload.selectedSeats.map((s) => String(s).trim()).filter(Boolean)))
      : [];
    const seatsEnabled = departureConfig.seatsEnabled;
    const seatLayoutId = departureConfig.seatLayoutId ?? '';
    if (seatsEnabled && status !== 'cancelled') {
      if (!seatLayoutId) {
        return NextResponse.json({ error: 'La salida requiere butacas, pero no tiene plantilla asignada.' }, { status: 400 });
      }
      if (selectedSeats.length !== people) {
        return NextResponse.json({ error: 'Debés seleccionar una butaca por pasajero.' }, { status: 400 });
      }
    }

    const selectedExtraCodes = Array.isArray(payload.selectedExtraCodes)
      ? Array.from(new Set(payload.selectedExtraCodes.map((code) => String(code).trim()).filter(Boolean)))
      : [];
    let seatLayoutTemplateForExtras: SeatLayoutTemplate | null = null;
    if (seatLayoutId && selectedExtraCodes.length > 0) {
      const templateSnap = await getDoc(doc(db, 'seatLayouts', seatLayoutId));
      if (!templateSnap.exists()) {
        return NextResponse.json({ error: 'Plantilla de micro no encontrada.' }, { status: 400 });
      }
      seatLayoutTemplateForExtras = { id: templateSnap.id, ...(templateSnap.data() as any) } as SeatLayoutTemplate;
    }
    const selectedExtras = resolveReservationExtraSelections({
      paquete,
      selectedExtraCodes,
      addonIds: Array.isArray((payload as any).addonIds)
        ? (payload as any).addonIds.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)
        : [],
      manualExtras: payload.manualExtras?.map(extra => ({
        label: extra.title.trim(), catalogKey: extra.catalogKey || 'manualService',
        amount: extra.price, perPerson: extra.scope === 'per_person',
      })),
      seatLayoutTemplate: seatLayoutTemplateForExtras,
    });
    const repriced = computeReservationPricing(paquete, payload.date, {
      people,
      peopleAdults,
      peopleMinors,
      depositPercentAdults,
      depositPercentMinors,
      selectedExtras,
    });
    const { unitAmount, baseSubtotalAmount, subtotalAmount, pricingMode, baseUnitAmount } = repriced;
    const discount = payload.discount ?? 0;
    if (discount && (isVendor || status === 'cancelled' || discount >= subtotalAmount)) {
      return NextResponse.json({ error: 'Revisá el descuento y el estado de la reserva.' }, { status: 400 });
    }
    const netTotal = subtotalAmount - discount;
    if (pricingMode === 'percent' && baseUnitAmount < 1) {
      return NextResponse.json({ error: 'Falta precio base para calcular porcentaje.' }, { status: 400 });
    }
    const zeroTotalCourtesy = payload.complimentary && pricingMode === 'percent' && subtotalAmount === 0;
    if (!Number.isFinite(unitAmount) || (!zeroTotalCourtesy && (unitAmount < 1 || baseSubtotalAmount < 1))) {
      return NextResponse.json({ error: 'Este paquete no tiene configurado un valor de reserva válido.' }, { status: 400 });
    }
    const currency = payload.initialStatus ? manualReservationCurrency(paquete, repriced) : repriced.currency ?? 'ars';
    const now = AdminTimestamp.now();
    const { initialPayment } = payload;
    if (payload.initialStatus) {
      const today = argentinaDateKey(now.toDate());
      const error = initialReservationStatusError(payload.initialStatus, netTotal, initialPayment, payload.complimentary, today);
      if (error) return NextResponse.json({ error }, { status: 400 });
      if (initialPayment && initialPayment.method !== 'pending' && initialPayment.currency !== currency.toUpperCase()) {
        return NextResponse.json({ error: 'La moneda del cobro no coincide con la reserva. Revisá la excursión y el importe.' }, { status: 400 });
      }
    }
    if (initialPayment?.amount !== undefined && initialPayment.amount > netTotal) {
      return NextResponse.json({ error: 'El cobro inicial no puede superar el total de la reserva.' }, { status: 400 });
    }
    const initialPaymentAmount = status !== 'cancelled' && initialPayment && initialPayment.method !== 'pending'
      ? initialPayment.amount ?? netTotal : 0;
    const paidOn = payload.initialStatus ? initialPayment?.occurredOn : undefined;
    const initialDate = paidOn ? resolveAdminMovementDate(paidOn, now.toDate()) : { date: now.toDate() };
    if ('error' in initialDate) return NextResponse.json({ error: initialDate.error }, { status: 400 });
    const paymentDate = AdminTimestamp.fromDate(initialDate.date);

    const referredBy = await resolveReservationReferralAssignment({
      currency,
      packageId: paquete.id,
      amountTotal: netTotal,
      people,
      status,
      vendorId: payload.vendorId,
      referralCode: payload.referralCode,
      hasConfirmedPayment: initialPaymentAmount > 0,
    });

    // El código se reserva en su propia transacción ANTES: así la transacción
    // principal solo hace sus lecturas primero y después sus escrituras
    // (Firestore exige reads antes de writes).
    let reservationCode: string;
    try {
      reservationCode = await reserveNextReservationCode();
    } catch (error) {
      return NextResponse.json(
        { error: 'No se pudo generar el código de reserva', detail: getErrorMessage(error) },
        { status: 500 }
      );
    }

    const operationInput = { ...(payload.operations ?? { ...EMPTY_RESERVATION_OPERATIONS }), serviceExecuted: false, automaticEmails: true };
    const firestore = adminDb;
    if (!firestore) return NextResponse.json({ error: 'Firestore Admin no disponible.' }, { status: 503 });
    const reservas = firestore.collection(COLLECTION);
    const reservaRef = payload.requestId ? reservas.doc(payload.requestId) : reservas.doc();
    const seatsNeeded = Boolean(status !== 'cancelled' && seatsEnabled && seatLayoutId && payload.date !== 'sin-fecha');
    const departureId = getSeatDepartureId(paquete.id, payload.date);
    const seatResRef = firestore.collection('seatReservations').doc(departureId);

    try {
      await firestore.runTransaction(async (tx) => {
        // Todas las lecturas primero.
        const existingRequest = await tx.get(reservaRef);
        if (existingRequest.exists) {
          if (existingRequest.get('createdByEmail') !== ctx.email) throw new Error('La solicitud ya fue utilizada');
          return;
        }
        if (payload.requestId && (await tx.get(firestore.collection('reservationDeletionArchives').doc(reservaRef.id))).exists) {
          throw new Error('La solicitud corresponde a una reserva archivada.');
        }
        const packageOperationsDoc = await tx.get(firestore.collection('packageOperations').doc(paquete.id));
        const config = packageOperationsDoc.data() as PackageOperations | undefined;
        const operations = await snapshotOperations(operationInput, config, {
          db: firestore, tx, selectProvider: !isVendor, currency,
        });
        const savedExtras = [...selectedExtras];
        const newServices: GlobalAddon[] = [];
        let globalUses: string[] = [];
        if (selectedExtras.length) {
          const imported = await readAddonConfigs(firestore, tx, importedPackageIds(selectedExtras, paquete.id));
          if (config) imported.set(paquete.id, config);
          globalUses = validateNewServices(selectedExtras, paquete.id, currency, imported);
          const choices = new Map<number, AddonChoice | null>();
          if (!isVendor) {
            const items = payload.manualExtras ?? [];
            const offset = selectedExtras.length - items.length;
            selectedExtras.forEach((_, i) => choices.set(i, items[i - offset]?.choice ?? null));
          }
          const ids = addonPartyIds(selectedExtras, paquete.id, config, imported);
          const parties = await readCounterparties(firestore, [...ids, ...Array.from(choices.values(), c => c?.providerId ?? '')], tx);
          const rates = selectedAddonRates(selectedExtras, paquete.id, operations.providers.length === 1 ? operations.providers[0] : undefined,
            config?.addonProviders, imported, { parties, choices, validate: !isVendor });
          if (!isVendor) assertAddonRates(rates, payload.expectedAddonRates);
          const items = payload.manualExtras ?? [];
          items.forEach((item, index) => {
            if (!item.saveGlobal) return;
            if (isVendor || !ctx.audit) throw new Error('Solo Administración puede guardar adicionales globales.');
            newServices.push(promoteManualService(item, currency, randomUUID(), savedExtras, rates, selectedExtras.length - items.length + index));
          });
          if (rates.length) operations.addonProviders = rates;
        }
        const templateSnap = seatsNeeded ? await tx.get(firestore.collection('seatLayouts').doc(seatLayoutId)) : null;
        const seatResSnap = seatsNeeded ? await tx.get(seatResRef) : null;

        if (seatsNeeded) {
          if (!templateSnap?.exists) {
            throw new Error('Plantilla de micro no encontrada.');
          }
          const template = { id: templateSnap.id, ...(templateSnap.data() as any) } as SeatLayoutTemplate;
          const baseSeats = buildBaseSeatReservationSeats(template);
          const seatResData: any = seatResSnap?.exists ? seatResSnap.data() : null;
          const currentLayoutId = seatResData ? String(seatResData?.seatLayoutId ?? '') : '';
          const seatsMap: Record<string, any> =
            seatResSnap?.exists && currentLayoutId === seatLayoutId
              ? { ...(seatResData?.seats ?? {}) }
              : { ...baseSeats };

          if (!seatResSnap?.exists || currentLayoutId !== seatLayoutId) {
            tx.set(
              seatResRef,
              {
                packageId: paquete.id,
                date: payload.date,
                seatLayoutId,
                seats: seatsMap,
                createdAt: now,
                updatedAt: now,
              },
              { merge: true }
            );
          }

          const seatIds = seatIdsFromLabels(template, selectedSeats);
          if (seatIds.length !== selectedSeats.length) throw new Error('Una o más butacas no existen en la plantilla.');

          for (const seatId of seatIds) {
            const current = seatsMap[seatId] ?? baseSeats[seatId];
            if (!current) throw new Error('Una o más butacas no existen en la plantilla.');
            const s = String(current.status ?? 'available') as SeatStatus;
            if (s !== 'available') throw new Error('Una o más butacas no están disponibles.');
          }

          const seatTargetStatus: SeatStatus = initialPaymentAmount > 0 && initialPaymentAmount >= netTotal ? 'paid' : 'reserved';
          for (const seatId of seatIds) {
            seatsMap[seatId] = {
              status: seatTargetStatus,
              holdId: null,
              cartId: null,
              cartItemId: null,
              orderId: null,
              reservationId: reservaRef.id,
              expiresAt: null,
              blockedBy: null,
              updatedAt: now,
            };
          }
          tx.set(seatResRef, { seats: seatsMap, updatedAt: now }, { merge: true });
        }

        const attachments = payload.attachments?.map((attachment) => buildReservationAttachment(attachment, now)) ?? [];

        const customerEmailLower = normalizeEmail(payload.customerEmail);
        const customerNameLower = String(payload.customerName ?? '').trim().toLowerCase() || null;
        const customerPhoneNormalized = normalizeDigits(payload.customerPhone);
        const customerDocumentNormalized = normalizeDigits(payload.customerDocument);

        const created = {
          operations,
          paymentTrackingVersion: 1,
          packageId: paquete.id,
          packageSlug: paquete.slug,
          packageTitle: paquete.titulo,
          experienceId: paquete.id,
          experienceSlug: paquete.slug,
          experienceTitle: paquete.titulo,
          date: payload.date,
          people,
          peopleAdults,
          peopleMinors,
          seatLayoutId: seatsEnabled ? seatLayoutId : null,
          selectedSeats: seatsNeeded && selectedSeats.length ? selectedSeats : null,
          pricingMode,
          pricingBaseUnitAmount: repriced.baseUnitAmount,
          unitAmountAdults: repriced.unitAmountAdults,
          unitAmountMinors: repriced.unitAmountMinors,
          depositPercentAdults: repriced.depositPercentAdults,
          depositPercentMinors: repriced.depositPercentMinors,
          baseSubtotalAmount: repriced.baseSubtotalAmount,
          extrasTotalAmount: repriced.extrasTotalAmount,
          addonPackageIds: importedPackageIds(savedExtras, paquete.id),
          selectedExtras: savedExtras.length ? savedExtras.map((extra) => ({ ...extra,
            unitAmount: extra.amount, amount: reservationExtraLineAmount(extra, people),
          })) : null,
          amountTotal: repriced.subtotalAmount,
          currency,
          paymentMethod: 'admin',
          customerEmail: payload.customerEmail,
          whatsappOnly: payload.whatsappOnly === true,
          customerEmailLower,
          customerName: payload.customerName,
          customerNameLower,
          customerPhone: payload.customerPhone ?? null,
          customerPhoneNormalized,
          customerCountry: payload.customerCountry ?? null,
          customerDocument: payload.customerDocument ?? null,
          customerDocumentNormalized,
          customerBirthDate: payload.customerBirthDate ?? null,
          customerComments: payload.customerComments ?? null,
          passengerDetails: payload.passengerDetails ?? [],
          reservationCode,
          attachments: attachments.length ? attachments : [],
          status,
          ...(payload.complimentary ? { complimentary: true } : {}),
          createdByAdmin: true,
          createdByEmail: ctx.email,
          ...(isVendor && ctx.vendor ? { createdByVendorId: ctx.vendor.id } : {}),
          pricingSnapshot: buildReservationPricingSnapshot({
            unitAmount: repriced.subtotalAmount > 0 && people > 0 ? Math.round(repriced.subtotalAmount / people) : unitAmount,
            people,
            amountTotal: repriced.subtotalAmount,
            baseSubtotalAmount: repriced.baseSubtotalAmount,
            extrasTotalAmount: repriced.extrasTotalAmount,
            currency,
            paymentMethod: 'admin',
          }),
          capacitySnapshot: {
            date: payload.date,
            maxPeoplePerBooking: departureConfig.maxPeople,
            hasSpecificDates: Boolean(paquete.salidas?.length),
            enabled: departureAvailable,
          },
          experienceSnapshot: {
            id: paquete.id,
            slug: paquete.slug,
            title: paquete.titulo,
          },
          packageSnapshot: {
            id: paquete.id,
            slug: paquete.slug,
            title: paquete.titulo,
          },
          statusHistory: [
            {
              status,
              actor: isVendor ? 'vendor' : 'admin',
              note: payload.statusNote ?? (payload.complimentary ? 'Reserva de cortesía creada' : 'Reserva creada'),
              createdAt: now,
            },
          ],
          paidAt: initialPaymentAmount > 0 && initialPaymentAmount >= netTotal ? paymentDate : null,
          voucherSent: false,
          voucherSentAt: null,
          emailDelivery: buildDefaultEmailDelivery(),
          createdAt: now,
          updatedAt: now,
          ...(referredBy ? { referredBy } : {}),
        };
        if (ctx.audit) for (const service of newServices) createGlobalService(firestore, tx, ctx.audit, service);
        registerServiceUses(firestore, tx, globalUses);
        tx.create(reservaRef, created);
        if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
          module: 'reservations', action: 'create', recordId: reservaRef.id,
          label: `${reservationCode} · ${payload.customerName}`,
          after: { reservationCode, packageId: paquete.id, excursion: paquete.titulo, date: payload.date, people,
            status, amountTotal: created.amountTotal, currency, customerName: created.customerName, whatsappOnly: created.whatsappOnly,
            selectedExtras: created.selectedExtras, addonProviders: operations.addonProviders ?? [], referredBy, note: created.statusHistory[0].note },
        });

        if (discount) {
          const ref = reservaRef.collection('payments').doc(`discount_${reservaRef.id}`);
          const movement = { amount: discount, currency, movementType: 'discount', method: 'admin', source: 'manual',
            status: 'recorded', recordedBy: ctx.email, message: 'Descuento al crear la reserva', occurredAt: now, createdAt: now, updatedAt: now };
          tx.create(ref, movement);
          if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
            module: 'payments', action: 'create', recordId: ref.id, label: reservationCode, after: { ...movement, reservationId: reservaRef.id },
          });
        }
        if (status === 'reserved' && initialPaymentAmount > 0 && initialPayment) {
          const paymentRef = reservaRef.collection('payments').doc(`admin_${reservaRef.id}`);
          const payment = {
              method: initialPayment.method,
              collectedBy: collectorForPayment(operations.sellerHotelId, initialPayment.method),
              movementType: 'payment',
              status: 'paid',
              amount: initialPaymentAmount,
              currency,
              message: payload.statusNote ?? (isVendor ? 'Reserva cargada por vendedor' : 'Pago registrado por admin'),
              occurredAt: paymentDate,
              createdAt: now,
              updatedAt: now,
          };
          tx.set(paymentRef, payment, { merge: true });
          if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
            module: 'payments', action: 'payment', recordId: paymentRef.id, label: reservationCode, after: { ...payment, reservationId: reservaRef.id },
          });
        }
      });
    } catch (error) {
      return NextResponse.json(
        { error: 'No se pudo guardar la reserva', detail: getErrorMessage(error) },
        { status: 400 }
      );
    }

    let notificationWarning: string | undefined;
    try { await prepareReservationOperations(reservaRef.id, true); } catch (error) { console.error('[reservas] preparación de avisos:', error); notificationWarning = 'La reserva se guardó, pero no se pudieron preparar todos los avisos automáticos.'; }
    return NextResponse.json({ id: reservaRef.id, notificationWarning });
  } catch (error) {
    console.error('[admin/reservas] Error guardando reserva manual:', error);
    return NextResponse.json(
      { error: 'No se pudo guardar la reserva', detail: getErrorMessage(error) },
      { status: 500 }
    );
  }
}

export async function patchReservaCore(request: Request, ctx: ReservaActorContext) {
  const adminUser = { email: ctx.email };
  let fileDeletionWarnings = 0;

  let payload: z.infer<typeof adminUpdateSchema>;
  try {
    payload = adminUpdateSchema.parse(await request.json());
  } catch (error) {
    console.error('[admin/reservas] Error parseando PATCH:', error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.errors.map((item) => item.message).join(', ') },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
  }

  if ((payload.updateAddonExtra || payload.addAddonExtra || payload.removeAddonExtra) &&
      (ctx.role !== 'admin' || Object.keys(payload).length !== 2)) {
    return NextResponse.json({ error: 'Editá un adicional por vez desde Administración.' }, { status: 400 });
  }
  if (payload.updateContact && (ctx.role !== 'admin' || Object.keys(payload).length !== 2)) {
    return NextResponse.json({ error: 'Corregí el contacto por separado desde Administración.' }, { status: 400 });
  }
  const reservation = await getReservaById(payload.reservationId);
  if (!reservation) {
    return NextResponse.json({ error: 'Reserva no encontrada' }, { status: 404 });
  }

  try {
    const itinerary = payload.itinerary ?? (payload.date && payload.date !== reservation.date
      ? itinerarySchema.parse({ date: payload.date }) : null);
    if (itinerary) {
      if (!adminDb || ctx.role !== 'admin') return NextResponse.json({ error: 'No se pudo verificar el acceso' }, { status: 403 });
      try {
        const preview = await changeReservationItinerary(adminDb, reservation, itinerary, ctx.email, payload.note, ctx.audit);
        if (!itinerary.preview) {
          await prepareReservationOperations(reservation.id, true, itinerary.date !== reservation.date ? 'itinerary' : undefined).catch((error) => console.error('[reservas] actualización de avisos:', error));
        }
        return NextResponse.json({ success: true, itinerary: preview });
      } catch (error) {
        return NextResponse.json({ error: getErrorMessage(error, 'No se pudo actualizar el viaje') }, { status: 409 });
      }
    }
    if (payload.status) {
      if (payload.status !== 'cancelled') {
        return NextResponse.json({ error: 'El estado de cobro y la realización del servicio se actualizan automáticamente.' }, { status: 400 });
      }
      const status = payload.status;
      const firestore = adminDb;
      if (!firestore) return NextResponse.json({ error: 'Firestore Admin no disponible.' }, { status: 503 });
      const ref = firestore.collection(COLLECTION).doc(reservation.id);
      const cancellationId = await firestore.runTransaction(async (tx) => {
        const snapshot = await tx.get(ref);
        const current = snapshot.data();
        if (!current) throw new Error('La reserva no existe.');
        if (current.status === 'cancelled') return;
        if (ctx.role === 'vendor' && (current.referredBy?.vendorId !== ctx.vendor?.id ||
            !current.createdByAdmin || !['pending', 'reserved'].includes(current.status))) {
          throw new Error('La reserva no se puede cancelar desde el portal del vendedor.');
        }
        const mapRef = current.date !== 'sin-fecha' && current.seatLayoutId
          ? firestore.collection('seatReservations').doc(getSeatDepartureId(current.packageId ?? current.experienceId, current.date)) : null;
        const seatMap = mapRef ? await tx.get(mapRef) : null;
        const jobId = current.emailDelivery?.customerVoucher?.jobId;
        const jobRef = typeof jobId === 'string' && jobId && !jobId.includes('/') ? firestore.collection('emailJobs').doc(jobId) : null;
        const job = jobRef ? await tx.get(jobRef) : null;
        const now = AdminTimestamp.now();
        if (mapRef && seatMap?.exists) {
          const seats = { ...seatMap.get('seats') };
          for (const [id, seat] of Object.entries(seats)) {
            if ((seat as { reservationId?: string })?.reservationId !== reservation.id) continue;
            seats[id] = { status: 'available', reservationId: null, holdId: null, cartId: null, cartItemId: null, orderId: null, expiresAt: null, blockedBy: null, updatedAt: now };
          }
          tx.update(mapRef, { seats, updatedAt: now });
        }
        const note = 'Reserva cancelada';
        const cancelVoucher = job?.get('reservationId') === ref.id && canCancelEmailJob(job.get('status'));
        if (cancelVoucher && jobRef) tx.update(jobRef, { status: 'cancelled', lastError: note, updatedAt: now, nextAttemptAt: null, cancelledAt: now });
        const to = normalizeEmail(current.customerEmail);
        const notice = to && !current.emailDelivery?.customerCancellation?.jobId
          ? firestore.collection('emailJobs').doc(`${ref.id}_cliente_cancelacion`) : null;
        if (notice && to) {
          tx.create(notice, buildEmailJobDocument({ type: 'cliente_cancelacion', to, from: getFromEmail(),
            subject: note, html: '', reservationId: ref.id, now, extra: { statusLinkVersion: current.statusLinkVersion ?? null } }));
          if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, { module: 'emails', action: 'create', recordId: notice.id,
            label: current.reservationCode || ref.id, after: { type: 'cliente_cancelacion', status: 'pending', reservationId: ref.id } });
        }
        tx.update(ref, {
          status, updatedAt: now, cancelledByOperator: true,
          ...(notice ? { 'emailDelivery.customerCancellation': buildEmailDeliveryState({ status: 'queued', now, jobId: notice.id }) } : {}),
          ...(cancelVoucher ? { 'emailDelivery.customerVoucher.status': 'cancelled', 'emailDelivery.customerVoucher.error': note, voucherScheduledAt: null } : {}),
          statusHistory: AdminFieldValue.arrayUnion({ status, actor: ctx.role, actorEmail: ctx.email, note: payload.note?.trim() || note, createdAt: now }),
        });
        if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
          module: 'reservations', action: 'cancel', recordId: reservation.id, label: current.reservationCode || reservation.id,
          before: { status: current.status }, after: { status, note: payload.note?.trim() || note },
        });
        return notice?.id;
      });
      if (cancellationId) await sendEmailJobNow(cancellationId, { scheduled: true, actor: ctx.audit, reservationId: ref.id })
        .catch(error => console.error('[reservas] Aviso de cancelación', error));
    }
    const customer = payload.updateCustomer ?? payload.updateContact;
    if (customer) {
      const customerEmail = normalizeEmail(customer.customerEmail) ?? '';
      const full = payload.updateCustomer;
      const quick = payload.updateContact;
      const firestore = adminDb;
      if (!firestore) throw new Error('Firestore Admin no disponible.');
      const ref = firestore.collection(COLLECTION).doc(reservation.id);
      try {
        const changed = await firestore.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const current = snap.data();
          if (!current || full && (current.createdByAdmin === false && (!customerEmail || !full.customerName) ||
              (full.passengerDetails?.length ?? 0) > current.people - 1)) {
            throw new Error('Revisá los datos del cliente y la cantidad de acompañantes.');
          }
          if (quick && (!snap.updateTime || contactRevision(snap.updateTime) !== quick.revision || reviewDaysUntil(current, Date.now()) === null)) {
            throw new Error('La reserva cambió. Volvé a revisar las comunicaciones antes de guardar.');
          }
          const now = AdminTimestamp.now();
          const emailChanged = customerEmail !== (normalizeEmail(current.customerEmail) ?? '');
          const manual = current.createdByAdmin === true || current.paymentMethod === 'admin';
          const whatsappOnly = customer.whatsappOnly ?? (!customerEmail && current.whatsappOnly === true);
          if (!manual && (whatsappOnly || quick && !customerEmail)) throw new Error('La reserva web requiere un email.');
          if (quick && emailChanged && isCorporateEmail(customerEmail)) throw new Error('Ingresá el email del titular, no el de BAFT.');
          const invalidContact = whatsappOnlyError({ whatsappOnly, customerEmail, customerPhone: customer.customerPhone,
            customerCountry: full ? full.customerCountry : current.customerCountry });
          if (invalidContact) throw new Error(invalidContact);
          if (emailChanged) await retireRecipientJobs(firestore, tx, ref.id, ctx.audit);
          const emailDelivery = buildDefaultEmailDelivery();
          const changes = {
            customerEmail, customerEmailLower: customerEmail, whatsappOnly,
            customerPhone: customer.customerPhone?.trim() ?? '',
            customerPhoneNormalized: normalizeDigits(customer.customerPhone),
            ...(full ? {
              customerName: full.customerName, customerNameLower: full.customerName.toLowerCase(),
              customerCountry: full.customerCountry?.trim() ?? '',
              customerDocument: full.customerDocument?.trim() ?? '',
              customerDocumentNormalized: normalizeDigits(full.customerDocument),
              customerBirthDate: full.customerBirthDate?.trim() ?? '',
              customerComments: full.customerComments?.trim() ?? '',
              ...(full.passengerDetails ? { passengerDetails: full.passengerDetails } : {}),
            } : {}),
          };
          tx.update(ref, {
            ...changes,
            ...(emailChanged ? { statusLinkVersion: randomUUID(), voucherSent: false, voucherSentAt: null, voucherScheduledAt: null,
              'emailDelivery.customerConfirmation': emailDelivery.customerConfirmation,
              'emailDelivery.customerVoucher': emailDelivery.customerVoucher } : {}),
            updatedAt: now,
            statusHistory: AdminFieldValue.arrayUnion({ status: current.status, actor: ctx.role, actorEmail: ctx.email,
              note: 'Datos del cliente y pasajeros actualizados en esta reserva.', createdAt: now }),
          });
          if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
            module: 'customers', action: 'update', recordId: ref.id, label: current.reservationCode || ref.id,
            before: Object.fromEntries(Object.keys(changes).map((field) => [field, current[field]])), after: changes,
          });
          return emailChanged;
        });
        if (quick) {
          let warning = '';
          if (changed && customerEmail) {
            await prepareReservationOperations(ref.id, true, 'contact').catch(error => {
              console.error('[reservas] Avisos después de corregir contacto', error);
              warning = 'Contacto guardado. No se pudieron preparar los avisos. Revisá Comunicación.';
            });
          }
          return NextResponse.json({ success: true, warning });
        }
      } catch (error) {
        return NextResponse.json({ error: getErrorMessage(error, 'No se pudieron actualizar los datos del cliente') }, { status: 409 });
      }
    }
    if (payload.complimentary) {
      if (!adminDb || ctx.role !== 'admin') return NextResponse.json({ error: 'No autorizado' }, { status: 403 });
      const firestore = adminDb;
      const ref = firestore.collection(COLLECTION).doc(reservation.id);
      try {
        await firestore.runTransaction(async (tx) => {
          const current = (await tx.get(ref)).data();
          if (!current || current.status === 'cancelled') throw new Error('La reserva no está activa.');
          if (current.complimentary) return;
          const payments = await tx.get(ref.collection('payments'));
          const finance = computeVentaFinance(current as Parameters<typeof computeVentaFinance>[0], payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
          if (finance.billedTotal !== 0 || finance.totalPaid !== 0 || finance.pendingAmount !== 0) {
            throw new Error('Registrá el descuento correspondiente y verificá los cobros antes de marcar la cortesía.');
          }
          const now = Timestamp.now();
          tx.update(ref, { complimentary: true, updatedAt: now.toDate(), statusHistory: [...(current.statusHistory ?? []),
            { status: current.status, actor: ctx.role, actorEmail: ctx.email, createdAt: now.toDate(), note: 'Cortesía registrada' }] });
          if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
            module: 'reservations', action: 'update', recordId: ref.id, label: current.reservationCode || ref.id,
            before: { complimentary: false }, after: { complimentary: true },
          });
        });
      } catch (error) {
        return NextResponse.json({ error: getErrorMessage(error, 'No se pudo registrar la cortesía') }, { status: 409 });
      }
    }
    if (payload.attachments?.length) {
      try {
        if (!adminDb) throw new Error('Firestore Admin no disponible.');
        await linkReservaAttachments(adminDb, payload.reservationId, payload.attachments, ctx.audit);
      } catch (error) {
        console.error('[admin/reservas] Error vinculando adjuntos a la reserva:', error);
        return NextResponse.json({ error: 'Los archivos se subieron, pero no se pudieron vincular a la reserva.' }, { status: 500 });
      }
    }
    if (payload.removeAttachments?.length) {
      if (!adminDb) throw new Error('Firebase Admin no está configurado');
      fileDeletionWarnings = await removeReservaAttachmentsById(
        adminDb,
        payload.reservationId,
        payload.removeAttachments.map((item) => item.id),
        ctx.audit,
      );
    }

    if (payload.clearReferredBy || payload.vendorId || payload.referralCode) {
      const firestore = adminDb;
      if (!firestore) throw new Error('Firestore Admin no disponible.');
      const referredBy = payload.clearReferredBy ? null : await resolveReservationReferralAssignment({
        currency: reservation.currency,
        packageId: String(reservation.packageId ?? reservation.experienceId ?? ''),
        amountTotal: reservation.amountTotal ?? 0,
        people: reservation.people ?? 0,
        status: payload.status ?? reservation.status,
        vendorId: payload.vendorId,
        referralCode: payload.referralCode,
        existingPayoutStatus: (reservation as any).referredBy?.payoutStatus,
        hasConfirmedPayment: await reservationHasConfirmedPayment(payload.reservationId),
      });

      if (referredBy || payload.clearReferredBy) {
        const ref = firestore.collection(COLLECTION).doc(reservation.id);
        const changed = await firestore.runTransaction(async (tx) => {
          const current = (await tx.get(ref)).data();
          if (!current) throw new Error('La reserva no existe.');
          if (current.referredBy?.payoutStatus === 'paid' || current.referredBy?.paidAmount > 0) return false;
          tx.update(ref, { referredBy, updatedAt: AdminTimestamp.now() });
          if (ctx.audit) appendAuditEvent(firestore, tx, ctx.audit, {
            module: 'commissions', action: 'update', recordId: ref.id, label: current.reservationCode || ref.id,
            before: { referredBy: current.referredBy }, after: { referredBy },
          });
          return true;
        });
        if (!changed) return NextResponse.json({ error: 'No se puede cambiar el vendedor de una comisión con pagos registrados.' }, { status: 409 });
      }
    }

    if (payload.addPaymentEvent) {
      const now = Timestamp.now();
      const movement = payload.addPaymentEvent;
      const paymentId = `manual_${randomUUID()}`;
      const movementDate = movement.occurredOn !== undefined
        ? resolveAdminMovementDate(movement.occurredOn, now.toDate())
        : { date: movement.occurredAt ? new Date(movement.occurredAt) : now.toDate() };
      if ('error' in movementDate) return NextResponse.json({ error: movementDate.error }, { status: 400 });
      const occurredAt = movementDate.date;

      if (!adminDb) throw new Error('Firebase Admin no está configurado');
      const movementCurrency = String(movement.currency || reservation.currency || 'ars').toLowerCase();
      if (movementCurrency !== String(reservation.currency).toLowerCase()) return NextResponse.json({ error: 'La moneda del movimiento debe coincidir con la reserva' }, { status: 400 });
      const movementData = {
        method: normalizePaymentMovementMethod(movement.method, movement.movementType),
        movementType: movement.movementType,
        source: 'manual',
        status: normalizePaymentMovementStatus(movement.movementType),
        amount: movement.amount,
        currency: movementCurrency,
        message: movement.message,
        reference: movement.reference?.trim() || null,
        recordedBy: adminUser?.email ?? 'admin',
        occurredAt,
        createdAt: now.toDate(),
        updatedAt: now.toDate(),
      };
      const privateDb = adminDb;
      await privateDb.runTransaction(async (tx) => {
        const ref = privateDb.collection('reservas').doc(payload.reservationId);
        const current = await tx.get(ref);
        const prior = movement.movementType === 'refund' ? await tx.get(ref.collection('payments')) : null;
        if (!current.exists) throw new Error('La reserva no existe');
        if (occurredAt.getTime() > Date.now() + 60000) throw new Error('No se puede registrar un movimiento futuro');
        const sellerHotelId = String(current.data()?.operations?.sellerHotelId ?? '');
        if (movement.collectedBy && !(sellerHotelId && movement.movementType === 'refund' && commissionPaymentMethod(movementData.method) === 'cash')) {
          throw new Error('Solo podés elegir quién devuelve el dinero para reintegros en efectivo de una venta de hotel.');
        }
        const collector = ['payment', 'refund'].includes(movement.movementType)
          ? movement.collectedBy ?? collectorForPayment(sellerHotelId, movementData.method)
          : undefined;
        if (prior) {
          const collectorPaid = prior.docs.map((d) => d.data() as PaymentRecord).filter((p) => recordedPaymentCollector(sellerHotelId, p) === collector && String(p.currency ?? movementCurrency).toLowerCase() === movementCurrency).reduce((sum, p) => sum + signedPayment(p), 0);
          if (movement.amount > collectorPaid) throw new Error(collector === 'hotel' ? 'El reintegro supera lo que recibió el hotel' : 'La devolución supera lo cobrado por BAFT');
        }
        const payment = { ...movementData, ...(collector ? { collectedBy: collector, collectorConfirmed: true } : {}) };
        tx.create(ref.collection('payments').doc(paymentId), payment);
        tx.update(ref, {
          financeVersion: (Number(current.get('financeVersion')) || 0) + 1,
          updatedAt: now.toDate(),
          statusHistory: AdminFieldValue.arrayUnion({ status: current.get('status') ?? reservation.status, actor: ctx.role,
            actorEmail: ctx.email, note: `Movimiento financiero registrado: ${movement.message}`, createdAt: now.toDate() }),
        });
        if (ctx.audit) appendAuditEvent(privateDb, tx, ctx.audit, {
          module: 'payments', action: movement.movementType === 'refund' ? 'reversal' : 'payment',
          recordId: paymentId, label: current.get('reservationCode') || ref.id,
          after: { ...payment, reservationId: ref.id },
        });
      });
    }

    if (payload.correctPaymentEvent) {
      if (!adminDb) throw new Error('Firebase Admin no está configurado');
      const correction = payload.correctPaymentEvent;
      const privateDb = adminDb;
      const reservationRef = privateDb.collection(COLLECTION).doc(payload.reservationId);
      const paymentCollection = reservationRef.collection('payments');
      const originalRef = paymentCollection.doc(correction.paymentId);
      const replacementRef = paymentCollection.doc(`manual_${randomUUID()}`);
      const now = Timestamp.now();
      const correctionDay = correction.occurredOn;
      if (correctionDay !== undefined) {
        const movementDate = resolveAdminMovementDate(correctionDay, now.toDate());
        if ('error' in movementDate) return NextResponse.json({ error: movementDate.error }, { status: 400 });
      }
      const method = normalizePaymentMovementMethod(correction.method, correction.movementType);
      const currency = String(reservation.currency || 'ars').toLowerCase();
      await privateDb.runTransaction(async (tx) => {
        const reservationSnap = await tx.get(reservationRef);
        const originalSnap = await tx.get(originalRef);
        const paymentSnap = await tx.get(paymentCollection);
        if (!reservationSnap.exists || !originalSnap.exists) throw new Error('No se encontró el movimiento que querés corregir.');
        const original = originalSnap.data() ?? {};
        if (original.source !== 'manual' && !(original.source == null && original.recordedBy)) {
          throw new Error('Solo se pueden corregir movimientos registrados manualmente.');
        }
        if (String(original.status ?? '').toLowerCase() === 'voided' || original.correctedBy) {
          throw new Error('Este movimiento ya fue corregido.');
        }
        if (String(original.movementType ?? '') === 'extra' && original.includedInTotal === true) {
          throw new Error('Editá o quitá este adicional desde el detalle de la venta.');
        }
        if (String(original.movementType ?? 'payment') === 'payment' && correction.movementType === 'refund') {
          throw new Error('Un reintegro es un movimiento nuevo; agregalo como “Reintegro” en lugar de convertir un cobro.');
        }
        if (String(original.currency ?? currency).toLowerCase() !== currency) {
          throw new Error('La moneda del movimiento debe coincidir con la reserva.');
        }
        const reservationData = reservationSnap.data() ?? {};
        const sellerHotelId = String(reservationData.operations?.sellerHotelId ?? '');
        if (correction.collectedBy && !(sellerHotelId && correction.movementType === 'refund' && commissionPaymentMethod(method) === 'cash')) {
          throw new Error('Solo podés elegir quién devuelve el dinero para reintegros en efectivo de una venta de hotel.');
        }
        const collector = ['payment', 'refund'].includes(correction.movementType)
          ? correction.collectedBy ?? (['payment', 'refund'].includes(String(original.movementType ?? 'payment'))
            ? correctedPaymentCollector(sellerHotelId, original as PaymentRecord, method) : collectorForPayment(sellerHotelId, method))
          : undefined;
        if (correction.movementType === 'refund') {
          const alreadyCollected = paymentSnap.docs
            .filter((entry) => entry.id !== originalSnap.id && String(entry.data().status ?? '').toLowerCase() !== 'voided')
            .map((entry) => entry.data() as PaymentRecord)
            .filter((entry) => recordedPaymentCollector(sellerHotelId, entry) === collector && String(entry.currency ?? currency).toLowerCase() === currency)
            .reduce((sum, entry) => sum + signedPayment(entry), 0);
          if (correction.amount > alreadyCollected) {
            throw new Error(collector === 'hotel' ? 'El reintegro supera lo que recibió el hotel.' : 'La devolución supera lo cobrado por BAFT.');
          }
        }
        let occurredAt = correction.occurredAt ? new Date(correction.occurredAt) : original.occurredAt ?? now.toDate();
        if (correctionDay !== undefined) {
          const movementDate = resolveAdminMovementDate(correctionDay, now.toDate(), original.occurredAt ?? original.createdAt);
          if ('error' in movementDate) throw new Error(movementDate.error);
          occurredAt = movementDate.date;
        }
        if (occurredAt instanceof Date && occurredAt.getTime() > Date.now() + 60000) throw new Error('No se puede registrar un movimiento futuro.');
        const nextMovement = {
          method,
          movementType: correction.movementType,
          source: 'manual',
          status: normalizePaymentMovementStatus(correction.movementType),
          amount: correction.amount,
          currency,
          message: correction.message,
          reference: correction.reference?.trim() || null,
          recordedBy: adminUser.email,
          occurredAt,
          createdAt: now.toDate(),
          updatedAt: now.toDate(),
          correctsPaymentId: correction.paymentId,
          correctionReason: correction.reason,
          ...(original.includedInTotal === true ? { includedInTotal: true } : {}),
          ...(original.extraId ? { extraId: original.extraId } : {}),
           ...(collector ? { collectedBy: collector, collectorConfirmed: true } : {}),
        };
        tx.update(originalRef, {
          status: 'voided',
          correctedBy: replacementRef.id,
          correctionReason: correction.reason,
          correctedAt: now.toDate(),
          updatedAt: now.toDate(),
        });
        tx.create(replacementRef, nextMovement);
        if (ctx.audit) appendAuditEvent(privateDb, tx, ctx.audit, {
          module: 'payments', action: 'update', recordId: originalRef.id,
          label: reservationData.reservationCode || reservationRef.id,
          before: { movement: original },
          after: { movement: nextMovement, originalStatus: 'voided', replacementId: replacementRef.id, reservationId: reservationRef.id },
        });
        const history = Array.isArray(reservationData.statusHistory) ? reservationData.statusHistory : [];
        tx.update(reservationRef, {
          financeVersion: (Number(reservationData.financeVersion) || 0) + 1,
          updatedAt: now.toDate(),
          statusHistory: [...history, {
            status: String(reservationData.status ?? 'reserved'),
            actor: 'admin',
            note: `Movimiento financiero corregido: ${correction.reason}`,
            createdAt: now.toDate(),
          }],
        });
      });
    }

    if (payload.updateAddonExtra || payload.removeAddonExtra) {
      if (!adminDb) throw new Error('Firebase Admin no está configurado');
      const privateDb = adminDb;
      const reservationRef = privateDb.collection(COLLECTION).doc(payload.reservationId);
      const edit = payload.updateAddonExtra ?? payload.removeAddonExtra!;
      const now = Timestamp.now();
      const paymentsRef = reservationRef.collection('payments');
      await privateDb.runTransaction(async (tx) => {
        const snapshot = await tx.get(reservationRef);
        const paymentSnapshot = await tx.get(paymentsRef);
        if (!snapshot.exists) throw new Error('La reserva no existe.');
        const current = snapshot.data() ?? {};
        const currentExtras = Array.isArray(current.selectedExtras) ? current.selectedExtras as Array<Record<string, unknown>> : [];
        const selected = currentExtras[edit.index];
        if (!selected || String(selected.label ?? '').trim() !== edit.expectedLabel || Number(selected.amount ?? 0) !== edit.expectedAmount) {
          throw new AddonConflict('Los adicionales cambiaron desde que abriste esta venta. Actualizá la página e intentá de nuevo.');
        }
        const nextExtras = [...currentExtras];
        const extraId = String(selected.id ?? randomUUID());
        const providerOnly = payload.updateAddonExtra && payload.updateAddonExtra.title === selected.label &&
          payload.updateAddonExtra.amount === Math.round(reservationExtraLineAmount(selected, Number(current.people))) &&
          payload.updateAddonExtra.scope === (selected.scope ?? 'per_booking');
        const matchingExtraMovement = providerOnly ? undefined : paymentSnapshot.docs.find((entry) => {
          const movement = entry.data();
          if (movement.source !== 'manual' || movement.movementType !== 'extra' || movement.includedInTotal !== true || String(movement.status ?? '').toLowerCase() === 'voided') return false;
          if (selected.id) return movement.extraId === selected.id;
          return !movement.extraId && Number(movement.amount ?? 0) === Number(selected.amount ?? 0) &&
            String(movement.message ?? '') === `Adicional sumado: ${String(selected.label ?? '')}`;
        });
        let historyNote = '';
        if (payload.updateAddonExtra) {
          const update = payload.updateAddonExtra;
          const previousAmount = reservationExtraLineAmount(selected, Number(current.people));
          if (!providerOnly) nextExtras[update.index] = { ...selected, id: extraId, label: update.title, amount: update.amount, scope: update.scope,
            unitAmount: update.scope === 'per_person' ? update.amount / Math.max(1, Number(current.people) || 1) : null };
          historyNote = `Adicional editado: ${String(selected.label)} → ${update.title} (${previousAmount} → ${update.amount} centavos).`;
        } else {
          const removed = nextExtras.splice(edit.index, 1)[0];
          historyNote = `Adicional eliminado: ${String(removed?.label ?? 'Adicional')} (${Number(removed?.amount ?? 0)} centavos).`;
        }
        const commercial = await validateAddonChange(privateDb, tx, { ...current, id: reservationRef.id } as BusinessReservation,
          nextExtras, edit.index, !!payload.removeAddonExtra, payload.updateAddonExtra?.choice, edit.expectedRates,
          paymentSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id, reservationId: reservationRef.id })) as PaymentRecord[], edit.expectedAddonRates);
        if (providerOnly) historyNote = `Proveedor de ${selected.label}: ${commercial.after.providers.find(p => p.index === edit.index)?.name || 'proveedor de la excursión'}.`;
        const replacementMovementRef = matchingExtraMovement && payload.updateAddonExtra
          ? paymentsRef.doc(`manual_${randomUUID()}`)
          : null;
        if (matchingExtraMovement) {
          tx.update(matchingExtraMovement.ref, {
            status: 'voided',
            ...(replacementMovementRef ? { correctedBy: replacementMovementRef.id } : {}),
            correctionReason: historyNote,
            correctedAt: now.toDate(),
            updatedAt: now.toDate(),
          });
        }
        if (replacementMovementRef && payload.updateAddonExtra && matchingExtraMovement) {
          const currentCurrency = String(current.currency ?? 'ars').toLowerCase();
          tx.create(replacementMovementRef, {
            extraId,
            method: 'admin',
            movementType: 'extra',
            source: 'manual',
            status: 'recorded',
            amount: payload.updateAddonExtra.amount,
            currency: currentCurrency,
            message: `Adicional actualizado: ${payload.updateAddonExtra.title}`,
            includedInTotal: true,
            reference: null,
            recordedBy: adminUser.email,
            occurredAt: now.toDate(),
            createdAt: now.toDate(),
            updatedAt: now.toDate(),
            correctsPaymentId: matchingExtraMovement.id,
            correctionReason: historyNote,
          });
        }
        const history = Array.isArray(current.statusHistory) ? current.statusHistory : [];
        if (ctx.audit) appendAuditEvent(privateDb, tx, ctx.audit, {
          module: 'extras', action: payload.updateAddonExtra ? 'update' : 'delete',
          recordId: reservationRef.id, label: current.reservationCode || reservationRef.id,
          before: { extra: selected, ...commercial.before }, after: { extra: payload.updateAddonExtra ? commercial.update.selectedExtras[edit.index] : null, ...commercial.after,
            voidedMovementId: matchingExtraMovement?.id, replacementId: replacementMovementRef?.id },
        });
        tx.update(reservationRef, {
          ...commercial.update,
          financeVersion: (Number(current.financeVersion) || 0) + 1,
          updatedAt: now.toDate(),
          statusHistory: [...history, {
            status: String(current.status ?? 'reserved'),
            actor: 'admin',
            note: historyNote,
            createdAt: now.toDate(),
          }],
        });
      });
    }

    if (payload.addAddonExtra) {
      // Sumar un adicional a una venta creada: se agrega a selectedExtras y
      // se recalcula amountTotal para que el detalle muestre el nuevo total.
      const title = String(payload.addAddonExtra.title ?? '').trim().slice(0, 120);
      const price = Math.max(0, Number(payload.addAddonExtra.price ?? 0) || 0);
      const perPerson = String(payload.addAddonExtra.scope ?? 'per_booking') === 'per_person';
      if (!title || price <= 0) {
        return NextResponse.json({ error: 'Adicional inválido.' }, { status: 400 });
      }
      if (!adminDb) throw new Error('Firebase Admin no está configurado');
      const privateDb = adminDb;
      const reservationRef = privateDb.collection(COLLECTION).doc(payload.reservationId);
      const paymentRef = reservationRef.collection('payments').doc(`manual_${randomUUID()}`);
      const extraId = randomUUID();
      const nowAddon = Timestamp.now();
      await privateDb.runTransaction(async (tx) => {
        const snapshot = await tx.get(reservationRef);
        if (!snapshot.exists) throw new Error('La reserva no existe.');
        const current = snapshot.data() ?? {};
        const peopleCount = Math.max(1, Number(current.people ?? 1) || 1);
        const extraInCents = Math.round(price * 100) * (perPerson ? peopleCount : 1);
        const currentExtras = Array.isArray(current.selectedExtras) ? current.selectedExtras as Array<Record<string, unknown>> : [];
        const nextExtras = [...currentExtras, {
          id: extraId,
          code: 'manualExtra',
          label: title,
          amount: extraInCents,
          unitAmount: Math.round(price * 100),
          source: payload.addAddonExtra?.catalogKey || 'manualService',
          scope: perPerson ? 'per_person' : 'per_booking',
        }];
        const history = Array.isArray(current.statusHistory) ? current.statusHistory : [];
        const currency = String(current.currency || 'ars').toLowerCase();
        const paymentSnapshot = await tx.get(reservationRef.collection('payments'));
        const commercial = await validateAddonChange(privateDb, tx, { ...current, id: reservationRef.id } as BusinessReservation,
          nextExtras, currentExtras.length, false, payload.addAddonExtra?.choice, payload.addAddonExtra?.expectedRates,
          paymentSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id, reservationId: reservationRef.id })) as PaymentRecord[], payload.addAddonExtra?.expectedAddonRates);
        if (payload.addAddonExtra?.saveGlobal) {
          if (!ctx.audit) throw new AddonConflict('Falta identificar al administrador.');
          try {
            const { selectedExtras, operations } = commercial.update;
            const service = promoteManualService(payload.addAddonExtra, currency, randomUUID(), selectedExtras,
              operations.addonProviders, currentExtras.length);
            commercial.update.addonPackageIds = importedPackageIds(selectedExtras, current.packageId || current.experienceId);
            createGlobalService(privateDb, tx, ctx.audit, service);
          } catch (error) {
            throw new AddonConflict(getErrorMessage(error));
          }
        }
        registerServiceUses(privateDb, tx, commercial.globalUses);
        tx.update(reservationRef, {
          ...commercial.update,
          financeVersion: (Number(current.financeVersion) || 0) + 1,
          updatedAt: nowAddon.toDate(),
          statusHistory: [...history, {
            status: String(current.status ?? 'reserved'),
            actor: 'admin',
            note: `Adicional sumado: ${title}`,
            createdAt: nowAddon.toDate(),
          }],
        });
        tx.create(paymentRef, {
          extraId,
          method: 'admin',
          movementType: 'extra',
          source: 'manual',
          status: 'recorded',
          amount: extraInCents,
          currency,
          message: `Adicional sumado: ${title}`,
          includedInTotal: true,
          reference: null,
          recordedBy: adminUser.email,
          occurredAt: nowAddon.toDate(),
          createdAt: nowAddon.toDate(),
          updatedAt: nowAddon.toDate(),
        });
        if (ctx.audit) appendAuditEvent(privateDb, tx, ctx.audit, {
          module: 'extras', action: 'create', recordId: reservationRef.id, label: current.reservationCode || reservationRef.id,
          before: commercial.before, after: { extra: commercial.update.selectedExtras.at(-1), movementId: paymentRef.id, ...commercial.after },
        });
      });
    }

    // La comisión siempre refleja el estado actual de la venta y sus pagos.
    const firestore = adminDb;
    if (firestore) await firestore.runTransaction(async (tx) => {
      const ref = firestore.collection(COLLECTION).doc(reservation.id);
      const current = (await tx.get(ref)).data();
      if (!current?.referredBy) return;
      const payments = await tx.get(ref.collection('payments'));
      const previous = current.referredBy.payoutStatus;
      const next = resolvePayoutStatus({ status: current.status, current: previous,
        hasConfirmedPayment: payments.docs.some((payment) => isConfirmedPayment(payment.data())) });
      if (previous === next) return;
      tx.update(ref, { 'referredBy.payoutStatus': next, updatedAt: AdminTimestamp.now() });
      appendAuditEvent(firestore, tx, { role: 'system', uid: 'reservation-commission', email: null, ip: null, browser: null }, {
        module: 'commissions', action: 'update', recordId: ref.id, label: current.reservationCode || ref.id,
        before: { payoutStatus: previous }, after: { payoutStatus: next },
      });
    }).catch((error) => console.error('[reservas] No se pudo actualizar la comisión:', error));
    const manualEmail = payload.enqueueCustomerVoucherEmail || payload.enqueueCustomerConfirmationEmail || payload.enqueueAdminNotificationEmail;
    await prepareReservationOperations(payload.reservationId, true, manualEmail ? 'manual' : undefined).catch((error) => console.error('[reservas] preparación de avisos:', error));

    const emailResults: Array<{ type: string; sent: boolean; deferred?: boolean; error?: string }> = [];
    const queueEmail = async (type: 'cliente_confirmacion_compra' | 'cliente_voucher_48hs' | 'admin_aviso') => {
      const jobId = await enqueueReservationEmailJob({ reservationId: payload.reservationId, type, actor: ctx.audit });
      if (!payload.sendEmailNow) {
        emailResults.push({ type, sent: false });
        return;
      }
      const result = await sendEmailJobNow(jobId, { actor: ctx.audit });
      if (!result.ok) emailResults.push({ type, sent: false, error: result.error });
      else if ('deferred' in result && result.deferred) emailResults.push({ type, sent: false, deferred: true });
      else emailResults.push({ type, sent: true });
    };

    if (payload.enqueueCustomerVoucherEmail) await queueEmail('cliente_voucher_48hs');
    if (payload.enqueueCustomerConfirmationEmail) await queueEmail('cliente_confirmacion_compra');
    if (payload.enqueueAdminNotificationEmail) await queueEmail('admin_aviso');

    const emailError = emailResults.find((r) => r.error);
    if (emailError) {
      return NextResponse.json(
        { error: `No se pudo enviar el email: ${emailError.error}`, emails: emailResults },
        { status: 502 }
      );
    }

    return NextResponse.json({ success: true, emails: emailResults, fileDeletionWarnings });
  } catch (error) {
    if (error instanceof AddonConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[admin/reservas] Error actualizando reserva:', error);
    return NextResponse.json({ error: 'No se pudo actualizar la reserva' }, { status: 500 });
  }
}
