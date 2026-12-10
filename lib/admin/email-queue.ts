import type { EmailReceipt } from '../sales/email-receipts';

export const emailQueueTabs = [
  { id: 'queue', label: 'En cola', statuses: ['pending', 'sending'] },
  { id: 'problems', label: 'Con problema', statuses: ['failed'] },
  { id: 'sent', label: 'Enviados', statuses: ['sent'] },
  { id: 'cancelled', label: 'Cancelados', statuses: ['cancelled'] },
] as const;

export type EmailQueueView = typeof emailQueueTabs[number]['id'];

export type EmailQueueJob = {
  id: string;
  type: string;
  status: string;
  subject: string;
  to: string;
  reservationId: string | null;
  reservationCode: string | null;
  nextAttemptAt: string | null;
  sentAt: string | null;
  cancelledAt: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  cancelledBy: string | null;
  attempts: number;
  lastError: string | null;
  lastAttemptFrom?: string | null;
  providerMessageId: string | null;
  sentMoneyLines?: string[];
  receipt?: EmailReceipt;
};

export type EmailQueueList = {
  jobs: EmailQueueJob[];
  nextCursor: string | null;
  sendingAvailable: boolean;
  dispatch?: { checkedAt: string | null; delayed: boolean; failed: boolean; indexFallback: boolean; stuckSendingSeen: number };
  reservation: { id: string; code: string; excursion: string; cancellableJobIds: string[] } | null;
};

export type EmailQueueQuery = { view: EmailQueueView; search: string; cursor?: string; reservationId?: string };
export type EmailQueueAction = { action: 'retry' | 'sendNow'; jobId: string } | { action: 'cancel'; jobIds: string[] };
export type EmailQueueActionResult = { deferred?: boolean; cancelled?: number; skipped?: number; failed?: number };
