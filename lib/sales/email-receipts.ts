import { Webhook } from 'svix';
import { createHash } from 'node:crypto';

export const emailReceiptCollection = 'reservationEmailReceipts';

const outcomes = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.failed': 'failed',
  'email.complained': 'complained',
  'email.delivery_delayed': 'delayed',
  'email.suppressed': 'suppressed',
} as const;

export function addressKey(email: string) {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

export type EmailReceiptStatus = typeof outcomes[keyof typeof outcomes];
export type EmailReceipt = { status: EmailReceiptStatus; occurredAt: string; reason: string | null; source?: 'lookup' };

export function isProviderEmailId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value) && value !== '__name__';
}

export function parseResendReceipt(input: unknown) {
  const event = input as {
    type?: keyof typeof outcomes;
    created_at?: string;
    data?: { email_id?: string; from?: string; to?: string[]; bounce?: { message?: string; type?: string }; failed?: { reason?: string };
      suppressed?: { message?: string }; tags?: Record<string, string> };
  };
  const type = event?.type;
  const data = event?.data;
  if (!type || !Object.hasOwn(outcomes, type) || !isProviderEmailId(data?.email_id)) return null;
  const time = typeof event.created_at === 'string' ? Date.parse(event.created_at) : NaN;
  if (!Number.isFinite(time)) return null;
  const status = outcomes[type];
  const reason = status === 'bounced' ? data.bounce?.message : status === 'failed' ? data.failed?.reason
    : status === 'complained' ? 'El destinatario informó spam.' : status === 'suppressed' ? data.suppressed?.message : null;
  const receipt: EmailReceipt = {
    status, occurredAt: new Date(time).toISOString(),
    reason: typeof reason === 'string' ? reason.trim().slice(0, 280) || null : null,
  };
  const block = status === 'complained' || status === 'suppressed' ||
    status === 'bounced' && String(data.bounce?.type).toLowerCase() === 'permanent';
  const recipient = Array.isArray(data.to) && data.to.length === 1 && typeof data.to[0] === 'string' ? data.to[0] : '';
  return { id: data.email_id, from: typeof data.from === 'string' ? data.from : '', receipt,
    blockedAddress: block && recipient ? addressKey(recipient) : null,
    dispatchKey: typeof data.tags?.baft_job === 'string' && /^[a-f0-9]{64}$/.test(data.tags.baft_job) ? data.tags.baft_job : null };
}

export function readSignedResendReceipt(raw: string, headers: Headers, secret: string) {
  try {
    new Webhook(secret).verify(raw, {
      'svix-id': headers.get('svix-id') ?? '',
      'svix-timestamp': headers.get('svix-timestamp') ?? '',
      'svix-signature': headers.get('svix-signature') ?? '',
    });
  } catch {
    return { error: 'signature' } as const;
  }
  try {
    return { event: parseResendReceipt(JSON.parse(raw)) };
  } catch {
    return { error: 'payload' } as const;
  }
}

export function isNewerEmailReceipt(previous: EmailReceipt | undefined, next: EmailReceipt) {
  if (previous && next.status === 'delayed' && previous.status !== 'delayed') return false;
  if (previous?.status === 'complained' && next.status !== 'complained') return false;
  if (next.source === 'lookup' && previous?.status === next.status) return false;
  if (previous?.source === 'lookup' && !next.source && (previous.status === next.status || next.status === 'complained' || next.status === 'bounced')) return true;
  if (!previous || previous.occurredAt < next.occurredAt) return true;
  const priority = { delayed: -1, delivered: 0, failed: 1, bounced: 2, suppressed: 3, complained: 4 };
  return previous.occurredAt === next.occurredAt && priority[next.status] > priority[previous.status];
}
