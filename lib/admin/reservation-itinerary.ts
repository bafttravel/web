import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { Reservation } from '@/components/landing-reserva/types';
import type { SeatLayoutTemplate } from '@/types';
import { getPaqueteById } from '@/lib/paquetes';
import { getOperationalSalidas, resolveDepartureConfig } from '@/lib/packages/resolve-departure';
import { computeVentaFinance } from '@/lib/sales/finance';
import { buildBaseSeatReservationSeats, getSeatDepartureId, seatIdsFromLabels } from '@/lib/seats/server';
import { passengerAge } from '@/lib/reservas/passengers';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';
import { repriceItinerary } from '@/lib/reservas/itinerary-pricing';
import { buildReservationPricingSnapshot } from '@/lib/sales/orchestrator';

export const itinerarySchema = z.object({
  date: z.string().regex(/^(?:\d{4}-\d{2}-\d{2}|sin-fecha)$/),
  adults: z.number().int().min(0).max(50).optional(),
  minors: z.number().int().min(0).max(50).optional(),
  removePassengerIndices: z.array(z.number().int().min(0).max(48)).max(49).default([]),
  seats: z.array(z.string().trim().min(1).max(20)).max(50).optional(),
  preview: z.boolean().optional(),
  revision: z.string().max(128).optional(),
});

export async function changeReservationItinerary(
  db: Firestore,
  reservation: Reservation,
  input: z.infer<typeof itinerarySchema>,
  actorEmail: string,
  note?: string,
) {
  const packageId = reservation.packageId ?? reservation.experienceId;
  const pkg = await getPaqueteById(packageId);
  if (!pkg) throw new Error('No se encontró la excursión.');
  const departure = resolveDepartureConfig(pkg, input.date);
  if (!departure.enabled || input.date === 'sin-fecha' && getOperationalSalidas(pkg).length) {
    throw new Error('Elegí una fecha habilitada para esta excursión.');
  }
  const ref = db.collection('reservas').doc(reservation.id);
  const maps = db.collection('seatReservations');
  const nextMapRef = maps.doc(getSeatDepartureId(packageId, input.date));
  const nextLayoutId = input.date !== 'sin-fecha' && departure.seatsEnabled ? departure.seatLayoutId : null;
  if (input.date !== 'sin-fecha' && departure.seatsEnabled && !nextLayoutId) {
    throw new Error('La salida requiere butacas y no tiene un mapa asignado.');
  }

  return db.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    if (!doc.exists) throw new Error('La reserva no existe.');
    const current = { ...doc.data(), id: doc.id } as Reservation;
    if (current.status === 'cancelled' || reservationServiceExecuted(current)) {
      throw new Error('No se puede reprogramar una reserva cancelada o con el servicio realizado.');
    }
    const legacyMinors = current.peopleMinors ?? 0;
    const adults = input.adults ?? current.people - legacyMinors;
    const minors = input.minors ?? legacyMinors;
    const people = adults + minors;
    if (people < 1 || people > Math.min(50, departure.maxPeople)) {
      throw new Error(`La salida admite hasta ${Math.min(50, departure.maxPeople)} pasajeros por reserva.`);
    }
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
    const pending = ['pending', 'in_process', 'authorized', 'in_mediation', 'pending_waiting_payment'];
    if (changedPeople && (finance.pendingAmount > 0 || pending.includes(current.mercadoPagoStatus ?? '') ||
        current.status === 'pending' && !current.createdByAdmin && Boolean(current.checkoutIntentId || current.orderId))) {
      throw new Error('Hay un pago en curso. Esperá que se acredite o se cancele antes de cambiar la cantidad.');
    }
    const ledger = changedPeople ? await tx.get(db.collection('operationsLedger').where('reservationId', '==', current.id)) : null;
    const payoutStatus = current.referredBy?.payoutStatus;
    if (changedPeople && (payoutStatus === 'paid' || ledger?.docs.some((entry) => ['hotel_payment', 'hotel_receipt', 'provider_payment', 'offset'].includes(entry.data().kind) && !ledger.docs.some((reversal) => reversal.data().reversalOf === entry.id)))) {
      throw new Error('La reserva ya tiene una liquidación que puede verse afectada.');
    }
    if (changedPeople && finance.paidViaReservaFallback) {
      throw new Error('El cobro histórico no tiene un movimiento verificable. Conciliá el pago antes de cambiar el total.');
    }
    const intent = changedPeople && current.checkoutIntentId
      ? await tx.get(db.collection('checkoutIntents').doc(current.checkoutIntentId)) : null;
    const pricing = changedPeople ? repriceItinerary(current, intent?.data(), adults, minors) : null;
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
    const total = pricing ? Math.max(0, pricing.amountTotal + finance.adjustments) : finance.billedTotal;
    const revision = `${doc.updateTime?.seconds}.${doc.updateTime?.nanoseconds}:${finance.billedTotal}:${finance.totalPaid}`;
    const preview = { revision, total, balance: total - finance.totalPaid, beforeTotal: finance.billedTotal,
      beforeBalance: finance.balance, currency: current.currency, requiresSeats: Boolean(template), available, defaultSeats };
    if (input.preview) return preview;

    if ((changedPeople || input.revision !== undefined) && input.revision !== revision) {
      throw new Error('La reserva cambió. Volvé a revisar la vista previa antes de guardar.');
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
    tx.update(ref, {
      ...(pricing ? { ...pricing, people, peopleAdults: adults, peopleMinors: minors,
        pricingSnapshot: buildReservationPricingSnapshot({
          amountTotal, people, baseSubtotalAmount, extrasTotalAmount, currency: current.currency,
          paymentMethod: current.paymentMethod, unitAmount: Math.round(amountTotal / people),
        }),
        ...(current.referredBy?.commissionType === 'percent'
          ? { 'referredBy.commissionAmount': Math.round(amountTotal * current.referredBy.commissionValue / 100) } : {}),
      } : {}),
      date: input.date,
      selectedSeats, seatLayoutId: nextLayoutId, passengerDetails: passengers,
      capacitySnapshot: { date: input.date, maxPeoplePerBooking: departure.maxPeople, hasSpecificDates: Boolean(getOperationalSalidas(pkg).length), enabled: true },
      financeVersion: FieldValue.increment(1),
      updatedAt: now,
      statusHistory: FieldValue.arrayUnion({ status: current.status, actor: 'admin', actorEmail, createdAt: now,
        note: note?.trim() || `Viaje actualizado: ${current.date} → ${input.date}; ${current.people} → ${people} pasajeros.` }),
    });
    return preview;
  });
}
