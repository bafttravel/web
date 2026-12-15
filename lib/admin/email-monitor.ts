export type EmailOverview = {
  dispatch: { checkedAt: string | null; delayed: boolean; failed: boolean; indexFallback: boolean; stuckSendingSeen: number };
  sendingAvailable: boolean;
  sender: string;
  webhook: boolean;
  aligned: boolean;
  pending: number;
  due: number;
  delayed: number;
  urgent: number;
  failed: number;
  next: string | null;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  suppressed: number;
  deliveryFailed: number;
  deferred: number;
  unconfirmed: number;
  partial: boolean;
  yesterday?: number;
  attention?: number;
  moreAttention?: boolean;
};

export type ReviewContact = {
  revision: string;
  customerEmail: string;
  customerPhone: string;
  customerCountry: string;
  whatsappOnly: boolean;
  manual: boolean;
};

export type EmailReviewRow = {
  name?: string;
  excursion?: string;
  handover?: { at: string; by: string } | null;
  id: string;
  code: string;
  date: string;
  issues: string[];
  daysUntil: number | null;
  contact: ReviewContact | null;
};

// A manual delivery resolves the documentation alert, not failures in the queue.
const contactIssues = new Set([
  'Falta el email del titular', 'Email corporativo de BAFT como titular', 'Revisar teléfono de WhatsApp',
  'Sin confirmación', 'Sin voucher programado',
]);

export function needsAttention(row: Pick<EmailReviewRow, 'daysUntil' | 'issues' | 'handover'>) {
  return row.daysUntil != null && row.daysUntil <= 1 &&
    row.issues.some(issue => !row.handover || !contactIssues.has(issue));
}

export type EmailReviewPage = {
  scanned: number;
  rows: EmailReviewRow[];
  cursor: string | null;
};

export type EmailPreview = {
  schedule?: { first: string; last: string } | null;
  html?: string;
  contact?: ReviewContact | null;
  handover?: EmailReviewRow['handover'];
  text: string;
  history: Array<{ at: string; status: string; reason: string }>;
};
