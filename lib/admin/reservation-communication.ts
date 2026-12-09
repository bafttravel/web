import type { EmailQueueJob } from './email-queue';

export const reservationEmailKinds = [
  { id: 'confirmation', label: 'Confirmación', types: ['cliente_confirmacion_compra'], deliveryKey: 'customerConfirmation', flag: 'enqueueCustomerConfirmationEmail' },
  { id: 'voucher', label: 'Voucher de la excursión', types: ['cliente_voucher_48hs', 'cliente_confirmacion'], deliveryKey: 'customerVoucher', flag: 'enqueueCustomerVoucherEmail' },
  { id: 'internal', label: 'Aviso interno', types: ['admin_aviso'], deliveryKey: 'adminNotification', flag: 'enqueueAdminNotificationEmail' },
] as const;

export type ReservationEmailKind = typeof reservationEmailKinds[number]['id'];

export type ReservationCommunication = {
  checkedAt: string;
  sendingAvailable: boolean;
  refreshWhileVisible: boolean;
  rows: {
    kind: ReservationEmailKind;
    job: EmailQueueJob | null;
    previousSentAt: string | null;
    historicalSend: { sentAt: string | null } | null;
    expectedRecipient: string | null;
    recipientChanged: boolean;
    blocked: string | null;
    voucherScheduledFor?: string;
  }[];
};

export function selectReservationEmail(jobs: EmailQueueJob[], trackedId: unknown) {
  const ordered = [...jobs].sort((a, b) =>
    (b.createdAt ?? b.sentAt ?? b.updatedAt ?? '').localeCompare(a.createdAt ?? a.sentAt ?? a.updatedAt ?? '') ||
    b.id.localeCompare(a.id),
  );
  const job = ordered.find((entry) => entry.id === trackedId) ?? ordered[0] ?? null;
  const previousSentAt = ordered.reduce<string | null>((latest, entry) =>
    entry.id !== job?.id && entry.status === 'sent' && entry.sentAt && (!latest || latest < entry.sentAt) ? entry.sentAt : latest, null);
  return { job, previousSentAt };
}

export function reservationEmailStatus(row: ReservationCommunication['rows'][number], checkedAt: string) {
  const { job, historicalSend, blocked } = row;
  if (job?.status === 'sent' && job.receipt) return job.receipt.status === 'failed' ? 'delivery_failed' : job.receipt.status;
  if (job?.status === 'pending') return job.nextAttemptAt && job.nextAttemptAt > checkedAt ? 'scheduled' : 'pending';
  if (job) return job.status;
  return historicalSend ? 'legacy' : blocked ? 'blocked' : 'no_record';
}
