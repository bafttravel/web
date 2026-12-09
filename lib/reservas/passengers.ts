import { z } from 'zod';
import { ageAt } from '../operations/calculations.ts';

export const reservationBirthDate = z.string().trim().refine(
  (date) => ageAt(date, new Date().toISOString().slice(0, 10)) !== null,
  'Ingresá una fecha de nacimiento válida.',
);

export const optionalReservationEmail = z.string().trim().max(200).pipe(z.string().email().or(z.literal('')));
export const optionalBirthDate = z.string().trim().pipe(reservationBirthDate.or(z.literal('')));

export const manualPassengerSchema = z.object({
  nationality: z.string().trim().max(80).optional(),
  diet: z.string().trim().max(1000).optional(),
  firstName: z.string().trim().max(80).optional(),
  lastName: z.string().trim().max(80).optional(),
  age: z.number().int().min(0).max(120).optional(),
  birthDate: optionalBirthDate.optional(),
  phone: z.string().trim().max(50).optional(),
  document: z.string().trim().max(50).optional(),
  travelerType: z.enum(['adult', 'minor']).nullable().optional(),
}).transform((passenger) => ({
  ...passenger,
  firstName: passenger.firstName ?? '',
  lastName: passenger.lastName ?? '',
}));

export const webPassengerPhone = z.string().trim().max(50).refine(
  (phone) => phone.replace(/\D/g, '').length >= 8,
  'Ingresá un teléfono válido.',
);

export const webPassengerSchema = z.object({
  firstName: z.string().trim().min(2).max(80),
  lastName: z.string().trim().min(2).max(80),
  birthDate: reservationBirthDate,
  nationality: z.string().trim().min(1).max(80),
  phone: webPassengerPhone,
  document: z.string().trim().min(1).max(50),
  diet: z.string().trim().max(1000).optional(),
});

export function passengerAge(birthDate: string, departureDate: string) {
  return ageAt(birthDate, departureDate === 'sin-fecha' ? new Date().toISOString().slice(0, 10) : departureDate);
}

export type ReservationPassengerSummary = {
  name: string;
  category?: 'adult' | 'minor';
};

export function reservationPassengerSummaries(value: unknown): ReservationPassengerSummary[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<ReservationPassengerSummary>((passenger) => {
    if (!passenger || typeof passenger !== 'object') return [];
    const { firstName, lastName, travelerType } = passenger as Record<string, unknown>;
    const name = [firstName, lastName]
      .filter((part): part is string => typeof part === 'string')
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
    if (!name) return [];
    return [{
      name,
      ...(travelerType === 'adult' || travelerType === 'minor' ? { category: travelerType } : {}),
    }];
  });
}
