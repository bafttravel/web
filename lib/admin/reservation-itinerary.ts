import { createHash } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { appendAuditEvent } from './audit-server.ts';
import type { AuditActor } from './audit';
import type { Reservation } from '@/components/landing-reserva/types';
import type { Paquete, SeatLayoutTemplate } from '@/types';
import { getOperationalSalidas, resolveDepartureConfig } from '../packages/resolve-departure.ts';
import { computeVentaFinance } from '../sales/finance.ts';
import { buildBaseSeatReservationSeats, getSeatDepartureId, seatIdsFromLabels } from '../seats/server.ts';
import { passengerAge } from '../reservas/passengers.ts';
import { reservationServiceExecuted } from '../reservas/business-status.ts';
import { departureFareForItinerary, repriceItinerary, type ItineraryFare } from '../reservas/itinerary-pricing.ts';
import { buildReservationPricingSnapshot } from '../sales/orchestrator.ts';

export const itinerarySchema = z.object({
  date: z.string().regex(/^(?:\d{4}-\d{2}-\d{2}|sin-fecha)$/),
  adults: z.number().int().min(0).max(50).optional(),
  minors: z.number().int().min(0).max(50).optional(),
  removePassengerIndices: z.array(z.number().int().min(0).max(48)).max(49).default([]),
  seats: z.array(z.string().trim().min(1).max(20)).max(50).optional(),
  preview: z.boolean().optional(),
  revision: z.string().max(128).optional(),
});

export type ItineraryPreview = {
  revision: string;
  total: number;
  balance: number;
  beforeTotal: number;
  beforeBalance: number;
  beforeFare: ItineraryFare | null;
  fare: ItineraryFare | null;
  extrasTotalAmount: number | null;
  adjustments: number;
  currency: string;
  requiresSeats: boolean;
  available: string[];
  defaultSeats: string[];
};

export async function changeReservationItinerary(
  db: Firestore,
  reservation: Reservation,
  input: z.infer<typeof itinerarySchema>,
  actorEmail: string,
  note?: string,
  actor?: AuditActor,
): Promise<ItineraryPreview> {
  const ref = db.collection('reservas').doc(reservation.id);
  const maps = db.collection('seatReservations');

  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    if (!doc.exists) throw new Error('La reserva no existe.');
    const current = { ...doc.data(), id: doc.id } as Reservation;
    if (current.status === 'cancelled' || reservationServiceExecuted(current)) {
      throw new Error('No se puede reprogramar una reserva cancelada o con el servicio realizado.');
    }
    const packageId = current.packageId ?? current.experienceId;
    const packageDoc = packageId ? await tx.get(db.collection('paquetes').doc(packageId)) : null;
    if (!packageDoc?.exists) throw new Error('No se encontró la excursión.');
    const pkg = { ...packageDoc.data(), id: packageId } as Paquete;
    const departures = getOperationalSalidas(pkg);
    const departure = resolveDepartureConfig(pkg, input.date);
    // An existing reservation can still be managed when new sales are disabled.
    if (!departure.exists || input.date === 'sin-fecha' && departures.length) {
      throw new Error('Elegí una fecha habilitada para esta excursión.');
    }
    const nextMapRef = maps.doc(getSeatDepartureId(packageId, input.date));
    const nextLayoutId = input.date !== 'sin-fecha' && departure.seatsEnabled ? departure.seatLayoutId : null;
    if (input.date !== 'sin-fecha' && departure.seatsEnabled && !nextLayoutId) {
      throw new Error('La salida requiere butacas y no tiene un mapa asignado.');
    }

    const legacyMinors = current.peopleMinors ?? 0;
    const adults = input.adults ?? current.people - legacyMinors;
    const minors = input.minors ?? legacyMinors;
    const people = adults + minors;
    if (people < 1 || people > Math.min(50, departure.maxPeople)) {
      throw new Error(`La salida admite hasta ${Math.min(50, departure.maxPeople)} pasajeros por reserva.`);
    }
    const changedDate = current.date !== input.date;
    const changedPeople = people !== current.people || minors !== legacyMinors;
    const filled = current.passengerDetails ?? [];
    const removed = new Set(input.removePassengerIndices);
    const filledCount = filled.filter((passenger, index) => !removed.has(index) && Object.values(passenger).some((value) => value !== '' && value != null)).length;
    if (removed.size !== input.removePassengerIndices.length || [...removed].some((index) => index >= filled.length) ||
        removed.size > Math.max(0, current.people - people) || changedPeople && filledCount > people - 1) {
      throw new Error('Indicá qué fichas de acompañantes hay que quitar para guardar la nueva cantidad.');
    }

    const payments = await tx.get(ref.collection('payments'));
    const finance = computeVentaFinance(current, payments.docs.map((payment) => payment.data()) as Parameters<typeof computeVentaFinance>[1]);
    const departureFare = changedDate ? departureFareForItinerary(pkg, input.date, current, adults, minors) : undefined;
    const recalculate = changedPeople || Boolean(departureFare);
    const intent = recalculate && current.checkoutIntentId
      ? await tx.get(db.collection('checkoutIntents').doc(current.checkoutIntentId)) : null;
    const quote = recalculate ? repriceItinerary(current, intent?.data(), adults, minors, departureFare) : null;
    const pricing = quote?.pricing;
    const changesAmount = Boolean(pricing && pricing.amountTotal !== current.amountTotal);
    const affectsFinance = changedPeople || changesAmount;
    const total = pricing ? Math.max(0, pricing.amountTotal + finance.adjustments) : finance.billedTotal;
    if (current.complimentary && finance.billedTotal === 0 && total > 0) {
      throw new Error('El cambio generaría un saldo en una reserva de cortesía. Revisá el descuento antes de guardar.');
    }
    const pending = ['pending', 'in_process', 'authorized', 'in_mediation', 'pending_waiting_payment'];
    if (affectsFinance && (finance.pendingAmount > 0 || pending.includes(current.mercadoPagoStatus ?? '') ||
        current.status === 'pending' && !current.createdByAdmin && Boolean(current.checkoutIntentId || current.orderId))) {
      throw new Error('Hay un pago en curso. Esperá que se acredite o se cancele antes de cambiar el importe o la cantidad.');
    }
    const ledger = affectsFinance ? await tx.get(db.collection('operationsLedger').where('reservationId', '==', current.id)) : null;
    const payoutStatus = current.referredBy?.payoutStatus;
    if (affectsFinance && (payoutStatus === 'paid' || ledger?.docs.some((entry) => ['hotel_payment', 'hotel_receipt', 'provider_payment', 'vendor_payment', 'offset'].includes(entry.data().kind) && !ledger.docs.some((reversal) => reversal.data().reversalOf === entry.id)))) {
      throw new Error('La reserva ya tiene una liquidación que puede verse afectada.');
    }
    if (affectsFinance && finance.paidViaReservaFallback) {
      throw new Error('El cobro histórico no tiene un movimiento verificable. Conciliá el pago antes de cambiar el total.');
    }
    const oldMapRef = current.date !== 'sin-fecha' && current.seatLayoutId
      ? maps.doc(getSeatDepartureId(packageId, current.date)) : null;
    const oldMap = oldMapRef ? await tx.get(oldMapRef) : null;
    const nextMap = nextLayoutId ? (oldMap?.id === nextMapRef.id ? oldMap : await tx.get(nextMapRef)) : null;
    const layout = nextLayoutId ? await tx.get(db.collection('seatLayouts').doc(nextLayoutId)) : null;
    if (nextLayoutId && !layout?.exists) throw new Error('El mapa de butacas no está disponible.');
    if (nextMap?.exists && nextMap.data()?.seatLayoutId !== nextLayoutId) {
      throw new Error('El mapa de la salida cambió. Revisá las butacas antes de continuar.');
    }
    const template = layout?.exists ? { ...layout.data(), id: layout.id } as SeatLayoutTemplate : null;
    const target = template ? { ...buildBaseSeatReservationSeats(template), ...nextMap?.data()?.seats } : {};
    const available = (template?.seats ?? []).filter((seat) => !seat.disabled &&
      (target[seat.seatId]?.status === 'available' || target[seat.seatId]?.reservationId === current.id),
    ).map((seat) => seat.label);
    const defaultSeats = template && oldMap?.id === nextMapRef.id
      ? (current.selectedSeats ?? []).filter((seat) => available.includes(seat)).slice(0, people)
      : [];
    const fare = pricing ? { baseSubtotalAmount: pricing.baseSubtotalAmount,
      unitAmountAdults: pricing.unitAmountAdults, unitAmountMinors: pricing.unitAmountMinors } : null;
    const fareConfig = departureFare ? {
      pricingMode: departureFare.pricingMode, pricingBaseUnitAmount: departureFare.baseUnitAmount,
      depositPercentAdults: departureFare.depositPercentAdults, depositPercentMinors: departureFare.depositPercentMinors,
    } : null;
    const revision = createHash('sha256').update(JSON.stringify({
      updatedAt: doc.updateTime, date: input.date, adults, minors, removed: [...removed].sort(),
      fare, fareConfig, total, paid: finance.totalPaid, adjustments: finance.adjustments, nextLayoutId,
    })).digest('hex');
    const preview: ItineraryPreview = {
      revision, total, balance: total - finance.totalPaid, beforeTotal: finance.billedTotal, beforeBalance: finance.balance,
      beforeFare: quote?.beforeFare ?? null, fare, extrasTotalAmount: pricing?.extrasTotalAmount ?? null,
      adjustments: finance.adjustments, currency: current.currency, requiresSeats: Boolean(template), available, defaultSeats,
    };
    if (input.preview) return preview;

    if ((changedDate || changedPeople || input.revision !== undefined) && input.revision !== revision) {
      throw new Error('La reserva o la tarifa cambió. Volvé a revisar la vista previa antes de guardar.');
    }
    const selectedSeats = template ? [...new Set(input.seats ?? defaultSeats)] : [];
    const seatIds = template ? seatIdsFromLabels(template, selectedSeats) : [];
    if (template && (seatIds.length !== people || selectedSeats.some((seat) => !available.includes(seat)))) {
      throw new Error('Elegí una butaca disponible por pasajero.');
    }
    const now = new Date();
    const seatRelease = { status: 'available', reservationId: null, holdId: null, cartId: null, cartItemId: null, orderId: null, expiresAt: null, blockedBy: null, updatedAt: now };
    const source = oldMap?.exists && oldMap.data()?.seatLayoutId === current.seatLayoutId
      ? { ...oldMap.data()?.seats } : null;
    if (source && oldMapRef) {
      for (const [id, seat] of Object.entries(source)) {
        if ((seat as { reservationId?: string })?.reservationId !== current.id) continue;
        if (nextMap?.id === oldMap?.id && template) {
          if (!seatIds.includes(id)) target[id] = seatRelease;
        } else source[id] = seatRelease;
      }
      if (nextMap?.id !== oldMap?.id || !template) tx.update(oldMapRef, { seats: source, updatedAt: now });
    }
    if (template) {
      const status = finance.totalPaid > 0 && finance.totalPaid >= total ? 'paid' : 'reserved';
      for (const id of seatIds) target[id] = { ...seatRelease, status, reservationId: current.id, orderId: current.orderId ?? null };
      tx.set(nextMapRef, { packageId, date: input.date, seatLayoutId: nextLayoutId, seats: target,
        createdAt: nextMap?.data()?.createdAt ?? now, updatedAt: now });
    }
    const passengers = filled.filter((passenger, index) => !removed.has(index) && Object.values(passenger).some((value) => value !== '' && value != null)).map((passenger) => {
      const age = passengerAge(passenger.birthDate ?? '', input.date);
      return age === null ? passenger : { ...passenger, age, travelerType: age < 18 ? 'minor' : 'adult' };
    });
    const { amountTotal, baseSubtotalAmount, extrasTotalAmount } = pricing ?? current;
    const currency = String(current.currency ?? '').toUpperCase();
    const money = (cents: number) => `${(cents / 100).toLocaleString('es-AR', { minimumFractionDigits: 2 })} ${currency}`.trim();
    const history = [
      `Viaje actualizado: ${current.date} → ${input.date}; ${current.people} → ${people} pasajeros.`,
      quote && `Excursión: ${money(quote.beforeFare.baseSubtotalAmount)} → ${money(quote.pricing.baseSubtotalAmount)}. Total: ${money(finance.billedTotal)} → ${money(total)}.`,
      note?.trim(),
    ].filter(Boolean).join(' ');
    tx.update(ref, {
      ...(pricing ? { ...pricing, ...fareConfig, ...(changedPeople ? { people, peopleAdults: adults, peopleMinors: minors } : {}),
        pricingSnapshot: buildReservationPricingSnapshot({
          amountTotal, people, baseSubtotalAmount, extrasTotalAmount, currency: current.currency,
          paymentMethod: current.paymentMethod, unitAmount: Math.round(amountTotal / people),
         }),
         ...(changesAmount && current.referredBy?.commissionType === 'percent' && Number.isFinite(current.referredBy.commissionValue)
          ? { 'referredBy.commissionAmount': Math.round(amountTotal * current.referredBy.commissionValue / 100) } : {}),
      } : {}),
      date: input.date,
      selectedSeats, seatLayoutId: nextLayoutId, passengerDetails: passengers,
      capacitySnapshot: { date: input.date, maxPeoplePerBooking: departure.maxPeople, hasSpecificDates: Boolean(departures.length), enabled: true },
      financeVersion: FieldValue.increment(1),
      updatedAt: now,
      statusHistory: FieldValue.arrayUnion({ status: current.status, actor: 'admin', actorEmail, createdAt: now,
        note: history }),
    });
    if (actor) appendAuditEvent(db, tx, actor, {
      module: 'reservations', action: 'update', recordId: ref.id, label: current.reservationCode || ref.id,
      before: { date: current.date, people: current.people, amountTotal: current.amountTotal },
      after: { date: input.date, people, amountTotal, note: history },
    });
    return preview;
  });
}
