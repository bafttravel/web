'use client';
import type { Reservation } from '@/components/landing-reserva/types';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import { EMPTY_RESERVATION_OPERATIONS, type ReservationOperationsInput } from '@/lib/operations/types';
import { adminDateLabel, adminDateTimeLabel, argentinaDateKey } from '@/lib/admin/dates';

/* ---------------------------------- types --------------------------------- */

export type PaymentMovementType = 'payment' | 'extra' | 'discount' | 'refund' | 'adjustment';
export type PaymentFormState = {
  movementType: PaymentMovementType;
  amount: string;
  method: string;
  reference: string;
  message: string;
  occurredAt: string;
  collectedBy?: 'baft' | 'hotel';
};
export type CustomerEditDraft = {
  customerName: string;
  whatsappOnly: boolean;
  customerEmail: string;
  customerPhone: string;
  customerCountry: string;
  customerDocument: string;
  customerBirthDate: string;
  customerComments: string;
};

export const customerDraftFrom = (reservation: Reservation): CustomerEditDraft => ({
  customerName: reservation.customerName ?? '',
  whatsappOnly: reservation.whatsappOnly === true,
  customerEmail: reservation.customerEmail ?? '',
  customerPhone: reservation.customerPhone ?? '',
  customerCountry: reservation.customerCountry ?? '',
  customerDocument: reservation.customerDocument ?? '',
  customerBirthDate: String(reservation.customerBirthDate ?? '').slice(0, 10),
  customerComments: reservation.customerComments ?? '',
});

export const operationDraftFrom = (reservation: Reservation): ReservationOperationsInput => {
  const value = reservation.operations;
  if (!value) return { ...EMPTY_RESERVATION_OPERATIONS };
  return {
    serviceExecuted: Boolean(value.serviceExecuted),
    channel: value.channel ?? 'front',
    sellerHotelId: value.sellerHotelId ?? '',
    commissionMethod: value.commissionMethod ?? '',
    pickupType: value.pickupType ?? 'other',
    pickupHotelId: value.pickupHotelId ?? '',
    pickupAddress: value.pickupAddress ?? '',
    pickupTime: value.pickupTime ?? '',
    notes: value.notes ?? '',
    diet: value.diet ?? '',
    automaticEmails: value.automaticEmails ?? true,
  };
};

/* --------------------------------- helpers -------------------------------- */

export const formatDate = (date: unknown): string => {
  return date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(date);
};

export const formatDateTime = (date: unknown): string => {
  return adminDateTimeLabel(date);
};

export const toMs = (value: unknown): number => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return new Date(value).getTime();
  if (value && typeof value === 'object' && 'toDate' in value) return (value as { toDate: () => Date }).toDate().getTime();
  if (value && typeof value === 'object' && 'seconds' in value) return ((value as { seconds: number }).seconds ?? 0) * 1000;
  return 0;
};
export const argentinaToday = () => argentinaDateKey();
export const movementDateInput = (value: unknown) => {
  const ms = toMs(value);
  return ms ? argentinaDateKey(new Date(ms)) : argentinaToday();
};

export const movementLabels: Record<PaymentMovementType, string> = {
  payment: 'Pago',
  extra: 'Extra',
  discount: 'Descuento',
  refund: 'Reintegro',
  adjustment: 'Ajuste',
};

export const methodLabels: Record<string, string> = {
  mercadopago: 'Mercado Pago',
  admin: 'Medio sin identificar',
  cash: 'Efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  other: 'Otro',
};

export const methodLabel = (v: string | null | undefined): string => {
  const k = String(v ?? '')
    .trim()
    .toLowerCase();
  return methodLabels[k] ?? (k ? k.charAt(0).toUpperCase() + k.slice(1) : '—');
};

export const movementOf = (p: ReservaPaymentEvent): PaymentMovementType => {
  const v = String(p.movementType ?? '')
    .trim()
    .toLowerCase();
  return v === 'extra' || v === 'discount' || v === 'refund' || v === 'adjustment' ? v : 'payment';
};
export const canCorrectMovement = (p: ReservaPaymentEvent): boolean =>
  (p.source === 'manual' || (!p.source && Boolean(p.recordedBy))) &&
  !(movementOf(p) === 'extra' && p.includedInTotal) &&
  p.status !== 'voided' &&
  !p.correctedBy;

export const moneyToCents = (value: string): number => {
  const input = value.replace(/[^\d,.-]/g, '').trim();
  const comma = input.lastIndexOf(',');
  const dot = input.lastIndexOf('.');
  let normalized = input;
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? ',' : '.';
    normalized = input.replace(decimal === ',' ? /\./g : /,/g, '').replace(decimal, '.');
  } else if (comma >= 0) {
    normalized = input.replace(/\./g, '').replace(',', '.');
  } else if (dot >= 0 && !/^\d{1,3}(?:\.\d{3})+$/.test(input)) {
    normalized = input;
  } else {
    normalized = input.replace(/\./g, '');
  }
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * 100);
};

export const passengerDraftShape = (passenger: Record<string, unknown>) => {
  const ageValue = String(passenger.age ?? '').trim();
  const age = ageValue ? Number(ageValue) : undefined;
  return {
    firstName: String(passenger.firstName ?? '').trim(),
    lastName: String(passenger.lastName ?? '').trim(),
    ...(age !== undefined && Number.isFinite(age) ? { age } : {}),
    birthDate: String(passenger.birthDate ?? '').slice(0, 10),
    phone: String(passenger.phone ?? '').trim(),
    document: String(passenger.document ?? '').trim(),
    nationality: String(passenger.nationality ?? '').trim(),
    diet: String(passenger.diet ?? '').trim(),
    ...(passenger.travelerType === 'adult' || passenger.travelerType === 'minor' ? { travelerType: passenger.travelerType } : {}),
  };
};
