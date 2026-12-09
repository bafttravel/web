import { Webhook } from 'svix';

export const emailReceiptCollection = 'reservationEmailReceipts';

const outcomes = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.failed': 'failed',
} as const;

export type EmailReceiptStatus = typeof outcomes[keyof typeof outcomes];
export type EmailReceipt = { status: EmailReceiptStatus; occurredAt: string; reason: string | null };

export function isProviderEmailId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value) && value !== '__name__';
}

export function parseResendReceipt(input: unknown) {
  const event = input as {
    type?: keyof typeof outcomes;
    created_at?: string;
    data?: { email_id?: string; from?: string; bounce?: { message?: string }; failed?: { reason?: string } };
  };
  const type = event?.type;
  const data = event?.data;
  if (!type || !Object.hasOwn(outcomes, type) || !isProviderEmailId(data?.email_id)) return null;
  const time = typeof event.created_at === 'string' ? Date.parse(event.created_at) : NaN;
  if (!Number.isFinite(time)) return null;
  const status = outcomes[type];
  const reason = status === 'bounced' ? data.bounce?.message : status === 'failed' ? data.failed?.reason : null;
  const receipt: EmailReceipt = {
    status, occurredAt: new Date(time).toISOString(),
    reason: typeof reason === 'string' ? reason.trim().slice(0, 280) || null : null,
  };
  return { id: data.email_id, from: typeof data.from === 'string' ? data.from : '', receipt };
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
  if (!previous || previous.occurredAt < next.occurredAt) return true;
  const priority = { delivered: 0, failed: 1, bounced: 2 };
  return previous.occurredAt === next.occurredAt && priority[next.status] > priority[previous.status];
}
