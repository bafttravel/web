import type { Reservation } from '@/components/landing-reserva/types';
import type { Paquete } from '@/types';
import { computeReservationPricing, manualReservationCurrency } from '../packages/resolve-departure.ts';
import { reservationExtraUnitAmount } from './extra-pricing.ts';

type BookedRates = Pick<Reservation, 'pricingMode' | 'unitAmountAdults' | 'unitAmountMinors'>;

export type ItineraryFare = {
  unitAmountAdults: number | null;
  unitAmountMinors: number | null;
  baseSubtotalAmount: number;
};

export function departureFareForItinerary(
  pkg: Paquete,
  date: string,
  reservation: Pick<Reservation, 'currency' | 'paymentMethod' | 'complimentary'>,
  adults: number,
  minors: number,
) {
  if (reservation.complimentary) return undefined;

  const fare = computeReservationPricing(pkg, date, { peopleAdults: adults, peopleMinors: minors });
  const currency = !reservation.paymentMethod || reservation.paymentMethod === 'admin'
    ? manualReservationCurrency(pkg, fare)
    : fare.currency ?? 'ars';
  if (currency.toUpperCase() !== String(reservation.currency ?? '').trim().toUpperCase()) {
    throw new Error('La nueva salida tiene otra moneda. Revisá la tarifa antes de reprogramar.');
  }
  if (!Number.isSafeInteger(fare.baseSubtotalAmount) || fare.baseSubtotalAmount <= 0) {
    throw new Error('La nueva salida no tiene una tarifa de reserva válida.');
  }
  return fare;
}

const cents = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export function repriceItinerary(
  reservation: BookedRates & Pick<Reservation, 'people' | 'peopleMinors' | 'baseSubtotalAmount' | 'extrasTotalAmount' | 'selectedExtras' | 'amountTotal'>,
  intent: BookedRates | undefined,
  adults: number,
  minors: number,
  departureFare?: ItineraryFare,
) {
  const people = adults + minors;
  const before = reservation.people;
  if (!Number.isSafeInteger(before) || before < 1) {
    throw new Error('No hay una cantidad de pasajeros verificable para editar esta reserva.');
  }
  const extras = (reservation.selectedExtras ?? []).map((extra) => {
    const oldAmount = cents(extra.amount);
    if (oldAmount === null) throw new Error('Hay un adicional sin importe verificable.');
    if (extra.scope !== 'per_person') return { before: oldAmount, next: extra, amount: oldAmount };

    const unit = reservationExtraUnitAmount(extra, before);
    const lineBefore = cents(Math.round(unit * before));
    const lineAfter = cents(Math.round(unit * people));
    if (lineBefore === null || lineAfter === null) {
      throw new Error('Hay un adicional sin tarifa por persona verificable.');
    }
    return { before: lineBefore, amount: lineAfter, next: before === people ? extra : { ...extra, amount: lineAfter, unitAmount: unit } };
  });
  const extrasBefore = extras.reduce((sum, extra) => sum + extra.before, 0);
  const storedExtras = cents(reservation.extrasTotalAmount);
  const base = cents(reservation.baseSubtotalAmount) ?? cents(reservation.amountTotal - (storedExtras ?? extrasBefore));
  if (base === null) {
    throw new Error('No hay un desglose de tarifa verificable para editar esta reserva.');
  }
  if (base + extrasBefore !== reservation.amountTotal) {
    throw new Error('El total histórico no coincide con el desglose de tarifas. Revisalo antes de modificar el viaje.');
  }

  const fixed = (reservation.pricingMode ?? intent?.pricingMode) === 'fixed';
  const singleRate = base % before === 0 ? base / before : null;
  const previousMinors = reservation.peopleMinors ?? 0;
  const adultBefore = cents(reservation.unitAmountAdults) ?? cents(intent?.unitAmountAdults)
    ?? (fixed || previousMinors === 0 ? singleRate : null);
  const minorBefore = cents(reservation.unitAmountMinors) ?? cents(intent?.unitAmountMinors)
    ?? (fixed ? adultBefore : previousMinors === before ? singleRate : null);
  const adultRate = departureFare ? departureFare.unitAmountAdults : adultBefore;
  const minorRate = departureFare ? departureFare.unitAmountMinors : minorBefore;
  if ((adults > 0 && adultRate === null) || (minors > 0 && minorRate === null)) {
    throw new Error('Falta la tarifa pactada para una de las categorías.');
  }

  const baseSubtotalAmount = departureFare?.baseSubtotalAmount ?? (adults * (adultRate ?? 0) + minors * (minorRate ?? 0));
  const selectedExtras = extras.map(({ next }) => next);
  const extrasTotalAmount = extras.reduce((total, extra) => total + extra.amount, 0);
  return {
    pricing: { baseSubtotalAmount, extrasTotalAmount, selectedExtras, amountTotal: baseSubtotalAmount + extrasTotalAmount,
      unitAmountAdults: adultRate, unitAmountMinors: minorRate },
    beforeFare: { baseSubtotalAmount: base, unitAmountAdults: adultBefore, unitAmountMinors: minorBefore },
  };
}
