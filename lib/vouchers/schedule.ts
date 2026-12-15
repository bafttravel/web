export const VOUCHER_REMINDER_TIME = '08:00';
export const DEFAULT_VOUCHER_TIME_ZONE = 'America/Argentina/Buenos_Aires';

export type VoucherScheduleSkipReason =
  | 'missing_departure_date'
  | 'invalid_departure_date'
  | 'departure_already_passed';

export type VoucherReminderSchedule =
  | {
      kind: 'scheduled';
      departureAtMs: number;
      reminderAtMs: number;
      nextAttemptAtMs: number;
      timeZone: string;
      departureTime: string | null;
    }
  | { kind: 'skipped'; reason: VoucherScheduleSkipReason };

export type VoucherDeliveryDecision =
  | { action: 'send'; schedule: Extract<VoucherReminderSchedule, { kind: 'scheduled' }> }
  | { action: 'defer'; schedule: Extract<VoucherReminderSchedule, { kind: 'scheduled' }> }
  | { action: 'cancel'; reason: string; schedule?: VoucherReminderSchedule };

type WallClockParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function readWallClockParts(timestampMs: number, timeZone: string): WallClockParts | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestampMs)).map((part) => [part.type, part.value]));
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour: Number(parts.hour),
      minute: Number(parts.minute),
      second: Number(parts.second),
    };
  } catch {
    return null;
  }
}

function sameWallClock(a: WallClockParts, b: WallClockParts): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day &&
    a.hour === b.hour && a.minute === b.minute && a.second === b.second;
}

/** Convert a local date/time in an IANA zone to UTC without assuming the server timezone. */
export function wallClockToEpoch(date: string, time: string, timeZone: string): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!dateMatch || !timeMatch) return null;

  const desired: WallClockParts = {
    year: Number(dateMatch[1]), month: Number(dateMatch[2]), day: Number(dateMatch[3]),
    hour: Number(timeMatch[1]), minute: Number(timeMatch[2]), second: 0,
  };
  const wallClockAsUtc = Date.UTC(desired.year, desired.month - 1, desired.day, desired.hour, desired.minute);
  const calendarCheck = new Date(wallClockAsUtc);
  if (calendarCheck.getUTCFullYear() !== desired.year || calendarCheck.getUTCMonth() + 1 !== desired.month || calendarCheck.getUTCDate() !== desired.day) return null;

  let candidate = wallClockAsUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const local = readWallClockParts(candidate, timeZone);
    if (!local) return null;
    const offsetMs = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - candidate;
    const next = wallClockAsUtc - offsetMs;
    if (next === candidate) break;
    candidate = next;
  }

  const roundTrip = readWallClockParts(candidate, timeZone);
  return roundTrip && sameWallClock(roundTrip, desired) ? candidate : null;
}

export function calculateVoucherReminderSchedule(input: {
  date: unknown;
  departureTime?: unknown;
  timeZone?: unknown;
  nowMs?: number;
}): VoucherReminderSchedule {
  const date = typeof input.date === 'string' ? input.date.trim() : '';
  if (!date || date === 'sin-fecha') return { kind: 'skipped', reason: 'missing_departure_date' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { kind: 'skipped', reason: 'invalid_departure_date' };

  const calendarDate = wallClockToEpoch(date, '00:00', 'UTC');
  if (calendarDate === null) return { kind: 'skipped', reason: 'invalid_departure_date' };
  const previousDate = new Date(calendarDate - 86_400_000).toISOString().slice(0, 10);
  const reminderAtMs = wallClockToEpoch(previousDate, VOUCHER_REMINDER_TIME, DEFAULT_VOUCHER_TIME_ZONE);
  if (reminderAtMs === null) return { kind: 'skipped', reason: 'invalid_departure_date' };

  // The actual departure is only a cutoff for late bookings, never an input to the reminder time.
  const rawTime = typeof input.departureTime === 'string' ? input.departureTime.trim() : '';
  const departureTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime) ? rawTime : null;
  const requestedZone = typeof input.timeZone === 'string' ? input.timeZone.trim() : '';
  const timeZone = requestedZone && readWallClockParts(calendarDate, requestedZone) ? requestedZone : DEFAULT_VOUCHER_TIME_ZONE;
  const nextDate = new Date(calendarDate + 86_400_000).toISOString().slice(0, 10);
  const departureAtMs = (departureTime ? wallClockToEpoch(date, departureTime, timeZone) : null)
    ?? wallClockToEpoch(nextDate, '00:00', timeZone)
    ?? wallClockToEpoch(nextDate, '00:00', DEFAULT_VOUCHER_TIME_ZONE);
  if (departureAtMs === null) return { kind: 'skipped', reason: 'invalid_departure_date' };

  const nowMs = input.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs) || departureAtMs <= nowMs) return { kind: 'skipped', reason: 'departure_already_passed' };
  // Compare calendar dates, not an interval of 24/48 hours (DST and late departures).
  const local = readWallClockParts(nowMs, timeZone);
  const urgent = local && calendarDate - Date.UTC(local.year, local.month - 1, local.day) <= 86_400_000;
  return {
    kind: 'scheduled',
    departureAtMs,
    reminderAtMs,
    nextAttemptAtMs: urgent ? nowMs : Math.max(nowMs, reminderAtMs),
    timeZone,
    departureTime,
  };
}

export function voucherScheduleFields(schedule: VoucherReminderSchedule) {
  return {
    scheduledDepartureAtMs: schedule.kind === 'scheduled' ? schedule.departureAtMs : null,
    scheduledReminderAtMs: schedule.kind === 'scheduled' ? schedule.reminderAtMs : null,
  };
}

export function sentVoucherMatchesDate(
  job: { scheduledReminderAtMs?: unknown; scheduledDepartureAtMs?: unknown },
  date: string,
  schedule: Extract<VoucherReminderSchedule, { kind: 'scheduled' }>,
) {
  if (typeof job.scheduledReminderAtMs === 'number') return job.scheduledReminderAtMs === schedule.reminderAtMs;
  if (typeof job.scheduledDepartureAtMs !== 'number') return true;
  const parts = readWallClockParts(job.scheduledDepartureAtMs, schedule.timeZone);
  if (!parts) return true;
  const [year, month, day] = date.split('-').map(Number);
  return parts.year === year && parts.month === month && parts.day === day;
}

export function decideVoucherDelivery(input: {
  reservationStatus: unknown;
  date: unknown;
  departureTime?: unknown;
  timeZone?: unknown;
  nowMs?: number;
}): VoucherDeliveryDecision {
  if (input.reservationStatus !== 'reserved') {
    return { action: 'cancel', reason: `La reserva no está activa (estado: ${String(input.reservationStatus ?? 'desconocido')}).` };
  }

  const schedule = calculateVoucherReminderSchedule(input);
  if (schedule.kind === 'skipped') {
    const messages: Record<VoucherScheduleSkipReason, string> = {
      missing_departure_date: 'La reserva no tiene una fecha de salida.',
      invalid_departure_date: 'La fecha de salida no es válida.',
      departure_already_passed: 'La salida ya ocurrió; no se envía un recordatorio vencido.',
    };
    return { action: 'cancel', reason: messages[schedule.reason], schedule };
  }

  if (schedule.nextAttemptAtMs > (input.nowMs ?? Date.now())) {
    return { action: 'defer', schedule };
  }
  return { action: 'send', schedule };
}
