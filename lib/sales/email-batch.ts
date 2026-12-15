const retryDelaysMinutes = [1, 3, 10, 30, 60];
export const MAX_EMAIL_RETRY_ATTEMPTS = retryDelaysMinutes.length + 1;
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
  const delay = retryDelaysMinutes[attempt - 1];
  return delay ? now + delay * 60_000 : null;
}

export function emailFailureKind(name: string, status?: number | null) {
  if (/api_key|domain_not_verified|invalid_from_address|invalid_access|invalid_region/i.test(name)) return 'configuration';
  if (/validation_error|invalid_parameter|invalid_idempoten|missing_required_field|suppressed|not_found/.test(name)) return 'permanent';
  if (status === 401 || status === 403) return 'configuration';
  if (name === 'concurrent_idempotent_requests' || status === 408 || status === 429 || !status || status >= 500) return 'temporary';
  return 'permanent';
}

type Delivery = Record<string, { status?: string; jobId?: string } | null>;
export function immediateEmailIds(delivery: Delivery, now: number, voucherAt?: number) {
  const paths = ['customerConfirmation', 'customerVoucher', 'adminNotification', 'vendorNotification'];
  return [...new Set(paths.flatMap(path => {
    const item = delivery[path];
    if (typeof item?.jobId !== 'string' || !item.jobId || item.jobId.includes('/') || item.status !== 'queued') return [];
    if (path === 'customerVoucher' && voucherAt !== undefined && voucherAt > now) return [];
    return [item.jobId];
  }))];
}
