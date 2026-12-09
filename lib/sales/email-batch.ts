export const MAX_EMAIL_RETRY_ATTEMPTS = 6;
export const EMAIL_DISPATCH_ALERT_MS = 15 * 60 * 1000;
export const emailDispatchHealthJob = 'email-dispatch-health';

export type ReadyEmail = { id: string; due: number; departure: number | null };

export function pickReadyEmails(ready: ReadyEmail[], urgent: ReadyEmail[], limit: number) {
  const priority = urgent.filter((job): job is ReadyEmail & { departure: number } => job.departure !== null)
    .sort((a, b) => a.departure - b.departure || a.due - b.due || a.id.localeCompare(b.id));
  const reservedSlots = Math.ceil(limit / 2);
  // Leave room for older confirmations even when there are many urgent vouchers.
  return [...new Map([...priority.slice(0, reservedSlots), ...ready, ...priority.slice(reservedSlots)]
    .map((job) => [job.id, job])).values()].slice(0, limit);
}

export function nextEmailRetryAt(attempt: number, now: number) {
  return attempt >= MAX_EMAIL_RETRY_ATTEMPTS ? null : now + Math.min(3_600_000, 2 ** attempt * 60_000);
}
