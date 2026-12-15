export type EmailOverview = {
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
};

export type EmailReviewPage = {
  scanned: number;
  rows: Array<{ id: string; code: string; date: string; issues: string[] }>;
  cursor: string | null;
};

export type EmailPreview = {
  text: string;
  history: Array<{ at: string; status: string; reason: string }>;
};
