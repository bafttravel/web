import { DEFAULT_VOUCHER_TIME_ZONE, wallClockToEpoch } from '../vouchers/schedule.ts';
import { reservationServiceExecuted } from './business-status.ts';

export const DEFAULT_SERVICE_COMPLETION_DELAY_HOURS = 3;
export const MAX_SERVICE_COMPLETION_DELAY_HOURS = 168;
export const SERVICE_COMPLETION_JOB_ID = 'reservation-service-completion';
const HOUR_MS = 60 * 60 * 1000;
const TIME_ZONE_MARGIN_MS = 14 * HOUR_MS;

type ServiceReservation = Parameters<typeof reservationServiceExecuted>[0] & {
  cancelledByOperator?: boolean;
  date?: unknown;
  departureTime?: unknown;
  paymentMethod?: unknown;
  serviceStartTime?: unknown;
  timeZone?: unknown;
  timezone?: unknown;
  operations?: { serviceExecuted?: boolean; pickupTime?: unknown };
};

export function canCompleteService(reservation: ServiceReservation) {
  return !reservation.cancelledByOperator && (reservation.status === 'reserved' || reservation.status === 'completed') &&
    !reservationServiceExecuted(reservation);
}

export function serviceCompletionDueAt(
  reservation: ServiceReservation,
  settings: { serviceStartTime?: unknown; serviceCompletionDelayHours?: unknown } | undefined,
  activeSinceMs: number,
) {
  if (!canCompleteService(reservation) || typeof reservation.date !== 'string') return null;
  const configuredTime = typeof settings?.serviceStartTime === 'string' ? settings.serviceStartTime.trim() : '';
  // These older checkout records could store a pickup as departureTime even when pickupTime was not saved.
  const legacyStart = reservation.paymentMethod !== 'mercadopago' && reservation.paymentMethod !== 'wetravel' &&
    reservation.departureTime !== reservation.operations?.pickupTime ? reservation.departureTime : null;
  const startTime = configuredTime || (reservation.serviceStartTime === undefined ? legacyStart : reservation.serviceStartTime);
  if (typeof startTime !== 'string' || !startTime.trim()) return null;
  const rawZone = reservation.timeZone ?? reservation.timezone;
  const zone = typeof rawZone === 'string' && rawZone.trim() ? rawZone.trim() : DEFAULT_VOUCHER_TIME_ZONE;
  const departureAtMs = wallClockToEpoch(reservation.date, startTime.trim(), zone);
  if (departureAtMs === null || departureAtMs < activeSinceMs) return null;
  const hours = settings?.serviceCompletionDelayHours ?? DEFAULT_SERVICE_COMPLETION_DELAY_HOURS;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 0 || hours > MAX_SERVICE_COMPLETION_DELAY_HOURS) return null;
  return departureAtMs + hours * HOUR_MS;
}

export function serviceCompletionDateBounds(activeSinceMs: number, nowMs: number) {
  const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return {
    firstDate: utcDate(activeSinceMs - TIME_ZONE_MARGIN_MS),
    lastDate: utcDate(nowMs + TIME_ZONE_MARGIN_MS),
    // Older local dates have elapsed even with the longest delay and latest possible UTC conversion.
    closedBefore: utcDate(nowMs - MAX_SERVICE_COMPLETION_DELAY_HOURS * HOUR_MS - TIME_ZONE_MARGIN_MS),
  };
}
