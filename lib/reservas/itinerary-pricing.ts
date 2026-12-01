import type { Reservation } from '@/components/landing-reserva/types';
import { reservationExtraUnitAmount } from './extra-pricing.ts';

type BookedRates = Pick<Reservation, 'pricingMode' | 'unitAmountAdults' | 'unitAmountMinors'>;

const cents = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export function repriceItinerary(
  reservation: BookedRates & Pick<Reservation, 'people' | 'peopleMinors' | 'baseSubtotalAmount' | 'extrasTotalAmount' | 'selectedExtras' | 'amountTotal'>,
  intent: BookedRates | undefined,
  adults: number,
  minors: number,
) {
  const people = adults + minors;
  const before = reservation.people;
  const storedExtras = cents(reservation.extrasTotalAmount);
  const base = cents(reservation.baseSubtotalAmount)
    ?? (storedExtras !== null ? reservation.amountTotal - storedExtras
      : reservation.selectedExtras?.length ? null : reservation.amountTotal);
  if (base === null || base < 0 || !Number.isSafeInteger(before) || before < 1) {
    throw new Error('No hay un desglose de tarifa verificable para editar esta reserva.');
  }
  const fixed = reservation.pricingMode === 'fixed' || intent?.pricingMode === 'fixed';
  const singleRate = base % before === 0 ? base / before : null;
  const previousMinors = reservation.peopleMinors ?? 0;
  const adultRate = cents(reservation.unitAmountAdults) ?? cents(intent?.unitAmountAdults)
    ?? (fixed || previousMinors === 0 ? singleRate : null);
  const minorRate = cents(reservation.unitAmountMinors) ?? cents(intent?.unitAmountMinors)
    ?? (fixed ? adultRate : previousMinors === before ? singleRate : null);
  if ((adults > 0 && adultRate === null) || (minors > 0 && minorRate === null)) {
    throw new Error('Falta la tarifa pactada para una de las categorías.');
  }
  const extras = (reservation.selectedExtras ?? []).map((extra) => {
    const oldAmount = cents(extra.amount);
    if (oldAmount === null) throw new Error('Hay un adicional sin importe verificable.');
    if (extra.scope !== 'per_person') return { before: oldAmount, next: extra };
    const unit = cents(reservationExtraUnitAmount(extra, before));
    if (unit === null) throw new Error('Hay un adicional sin tarifa por persona verificable.');
    return { before: unit * before, next: { ...extra, amount: unit * people, unitAmount: unit } };
  });
  if (base + extras.reduce((sum, extra) => sum + extra.before, 0) !== reservation.amountTotal) {
    throw new Error('El total histórico no coincide con el desglose de tarifas. Revisalo antes de cambiar pasajeros.');
  }
  const baseSubtotalAmount = adults * (adultRate ?? 0) + minors * (minorRate ?? 0);
  const selectedExtras = extras.map(({ next }) => next);
  const extrasTotalAmount = selectedExtras.reduce((total, extra) => total + extra.amount, 0);
  return { baseSubtotalAmount, extrasTotalAmount, selectedExtras, amountTotal: baseSubtotalAmount + extrasTotalAmount,
    unitAmountAdults: adultRate, unitAmountMinors: minorRate };
}
