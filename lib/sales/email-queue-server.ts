import { Timestamp, type DocumentData, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { buildEmailDeliveryState, canCancelEmailJob, emailDeliveryPathForJobType, type VentaEmailJobStatus, type VentaEmailJobType } from './email-jobs.ts';
import { appendAuditEvent } from '../admin/audit-server.ts';
import type { AuditActor } from '../admin/audit';
import { adminCreationTime } from '../admin/dates.ts';
import { EMAIL_DISPATCH_ALERT_MS } from './email-batch.ts';
import { isProviderEmailId } from './email-receipts.ts';

export type QueuedEmailJob = {
  status: VentaEmailJobStatus;
  type: VentaEmailJobType;
  to: string;
  from?: string | null;
  replyTo?: string | null;
  subject?: string;
  html?: string | null;
  text?: string | null;
  attempts?: number;
  retryAttempts?: number;
  reservationId?: string;
  statusLinkVersion?: string | null;
  scheduledDepartureAtMs?: number | null;
  scheduledReminderAtMs?: number | null;
  nextAttemptAt?: unknown;
  createdAt?: Timestamp;
  providerMessageId?: string | null;
  claimId?: string;
  dispatchKey?: string;
  firstProviderAttemptAt?: Timestamp;
  failureKind?: string;
  updatedAt?: Timestamp;
};

export const administratorCancellationReason = 'Envío cancelado desde el panel de administración.';

/** Retire the old recipient's queue atomically with the contact change. */
export async function retireRecipientJobs(db: Firestore, tx: Transaction, reservationId: string, actor?: AuditActor) {
  const jobs = await tx.get(db.collection('emailJobs').where('reservationId', '==', reservationId)
    .select('type', 'status', 'failureKind'));
  const customer = jobs.docs.filter(doc => ['cliente_confirmacion_compra', 'cliente_voucher_48hs', 'cliente_confirmacion'].includes(doc.get('type')));
  if (customer.some(job => job.get('status') === 'sending' ||
    canCancelEmailJob(job.get('status')) && job.get('failureKind') === 'ambiguous')) {
    throw new Error('Hay un envío en curso o sin confirmar. Verificá su estado antes de cambiar el email.');
  }
  const now = Timestamp.now();
  const reason = 'Cambió el email del titular.';
  for (const job of customer) {
    if (!canCancelEmailJob(job.get('status'))) continue;
    tx.update(job.ref, { status: 'cancelled', cancelledAt: now, updatedAt: now, nextAttemptAt: null,
      cancelledBy: actor?.uid || 'contact-update', lastError: reason });
    if (actor) appendAuditEvent(db, tx, actor, {
      module: 'emails', action: 'cancel', recordId: job.id, label: reservationId,
      before: { status: job.get('status') }, after: { status: 'cancelled', reason, reservationId },
    });
  }
}

// A retry is safe only with a known claim and inside Resend's 24 h idempotency window.
export async function recoverSending(db: Firestore, actor: AuditActor) {
  const page = await db.collection('emailJobs').where('status', '==', 'sending').limit(50).get();
  let recovered = 0;
  let unresolved = 0;
  const now = Timestamp.now();
  for (const snap of page.docs) {
    const job = snap.data() as QueuedEmailJob;
    if ((adminCreationTime(job.updatedAt) ?? 0) > now.toMillis() - EMAIL_DISPATCH_ALERT_MS) continue;
    const ack = job.dispatchKey && await db.collection('emailAcknowledgements').doc(job.dispatchKey).get();
    const providerMessageId = job.providerMessageId || (ack && ack.get('providerMessageId'));
    if (isProviderEmailId(providerMessageId)) {
      await finishEmailJob(db, snap.id, job, {
        status: 'sent', nextAttemptAt: null, sentAt: job.firstProviderAttemptAt ?? now, providerMessageId,
        attempts: (job.attempts ?? 0) + 1, lastError: null,
      }, { status: 'sent', now, providerMessageId }, actor);
    } else if (job.claimId && (!job.firstProviderAttemptAt || now.toMillis() - job.firstProviderAttemptAt.toMillis() < 23 * 3_600_000)) {
      await finishEmailJob(db, snap.id, job, {
        status: 'pending', nextAttemptAt: now, lastError: 'Intento interrumpido; se conserva la clave de envío.',
        failureKind: job.firstProviderAttemptAt ? 'ambiguous' : 'temporary',
      }, { status: 'queued', now, nextAttemptAt: now }, actor);
    } else {
      unresolved++;
      continue;
    }
    recovered++;
  }
  return { recovered, unresolved };
}

export function emailReservationRef(db: Firestore, job: QueuedEmailJob) {
  return typeof job.reservationId === 'string' && job.reservationId && !job.reservationId.includes('/')
    ? db.collection('reservas').doc(job.reservationId)
    : null;
}

export function updateReservationEmailDelivery(
  tx: Transaction,
  reservation: DocumentSnapshot | undefined,
  jobId: string,
  job: QueuedEmailJob,
  update: { status: 'queued' | 'sent' | 'failed' | 'cancelled'; now: Timestamp; error?: string; providerMessageId?: string | null; nextAttemptAt?: Timestamp },
) {
  const data = reservation?.data();
  if (!reservation || !data || !['cliente_cancelacion', 'cliente_confirmacion_compra', 'cliente_voucher_48hs', 'cliente_confirmacion', 'admin_aviso', 'vendedor_aviso'].includes(job.type)) return;
  const path = emailDeliveryPathForJobType(job.type);
  const current = reservation.get(path);
  if (current?.jobId && current.jobId !== jobId) return;
  if (job.type.startsWith('cliente_') && (data.statusLinkVersion ?? null) !== (job.statusLinkVersion ?? null)) return;
  const voucher = path === 'emailDelivery.customerVoucher';
  tx.update(reservation.ref, {
    [path]: buildEmailDeliveryState({ ...update, jobId }),
    ...(voucher && update.status === 'sent' ? { voucherSent: true, voucherSentAt: update.now } : {}),
    ...(voucher && update.status === 'cancelled' ? { voucherScheduledAt: null } : {}),
    ...(voucher && update.status === 'queued' && update.nextAttemptAt ? { voucherScheduledAt: update.nextAttemptAt } : {}),
    updatedAt: update.now,
  });
}

export async function finishEmailJob(
  db: Firestore, jobId: string, job: QueuedEmailJob, fields: DocumentData,
  delivery: Parameters<typeof updateReservationEmailDelivery>[4] | null,
  actor?: AuditActor,
) {
  const ref = db.collection('emailJobs').doc(jobId);
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.get('status') !== 'sending' || job.claimId && job.claimId !== current.get('claimId')) throw new Error('El estado del correo cambió durante el envío.');
    const reservationRef = delivery ? emailReservationRef(db, job) : null;
    const reservation = reservationRef ? await tx.get(reservationRef) : undefined;
    tx.update(ref, { ...fields, updatedAt: delivery?.now ?? Timestamp.now() });
    if (delivery) updateReservationEmailDelivery(tx, reservation, jobId, job, delivery);
    if (actor) appendAuditEvent(db, tx, actor, {
      module: 'emails', action: fields.status === 'cancelled' ? 'cancel' : fields.status === 'pending' ? 'update' : 'send',
      recordId: jobId, label: String(reservation?.get('reservationCode') || job.reservationId || jobId),
      before: { status: current.get('status') }, after: { status: fields.status, recipient: job.to, type: job.type,
        reservationId: job.reservationId, sender: fields.lastAttemptFrom ?? null, providerMessageId: fields.providerMessageId ?? null,
        reason: delivery?.error ?? fields.lastError ?? null, nextAttemptAt: fields.nextAttemptAt ?? null },
    });
  });
}

export async function cancelQueuedEmails(db: Firestore, jobIds: string[], cancelledBy: string, actor?: AuditActor) {
  const ids = [...new Set(jobIds)];
  let cancelled = 0;
  let failed = 0;
  for (let start = 0; start < ids.length; start += 50) {
    const refs = ids.slice(start, start + 50).map((id) => db.collection('emailJobs').doc(id));
    try {
      cancelled += await db.runTransaction(async (tx) => {
        const snapshots = await tx.getAll(...refs);
        const candidates = snapshots.flatMap((snap) => {
          const job = snap.data() as QueuedEmailJob | undefined;
          return job && canCancelEmailJob(job.status) ? [{ snap, job, reservationRef: emailReservationRef(db, job) }] : [];
        });
        const reservationRefs = new Map(candidates.flatMap(({ reservationRef }) => reservationRef ? [[reservationRef.path, reservationRef] as const] : []));
        const reservations = reservationRefs.size ? await tx.getAll(...reservationRefs.values()) : [];
        const byPath = new Map(reservations.map((snap) => [snap.ref.path, snap]));
        const now = Timestamp.now();
        for (const { snap, job, reservationRef } of candidates) {
          tx.update(snap.ref, {
            status: 'cancelled', cancelledBy, cancelledAt: now, updatedAt: now, nextAttemptAt: null,
            lastError: administratorCancellationReason,
          });
          if (reservationRef) updateReservationEmailDelivery(tx, byPath.get(reservationRef.path), snap.id, job, {
            status: 'cancelled', now, error: administratorCancellationReason,
          });
          if (actor) appendAuditEvent(db, tx, actor, {
            module: 'emails', action: 'cancel', recordId: snap.id,
            label: String((reservationRef && byPath.get(reservationRef.path)?.get('reservationCode')) || job.reservationId || snap.id),
            before: { status: job.status }, after: { status: 'cancelled', recipient: job.to, type: job.type, reservationId: job.reservationId },
          });
        }
        return candidates.length;
      });
    } catch (error) {
      console.error('[emails] No se pudo cancelar el lote', error);
      failed += refs.length;
    }
  }
  return { cancelled, skipped: ids.length - cancelled - failed, failed };
}

export async function retryFailedEmail(db: Firestore, jobId: string, actor?: AuditActor) {
  const ref = db.collection('emailJobs').doc(jobId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return 'missing';
    const job = snap.data() as QueuedEmailJob;
    if (job.status !== 'failed') return 'not_failed';
    const reservationRef = emailReservationRef(db, job);
    const reservation = reservationRef ? await tx.get(reservationRef) : undefined;
    const now = Timestamp.now();
    tx.update(ref, { status: 'pending', retryAttempts: 0, nextAttemptAt: now, lastError: null, updatedAt: now });
    updateReservationEmailDelivery(tx, reservation, jobId, job, { status: 'queued', now, nextAttemptAt: now });
    if (actor) appendAuditEvent(db, tx, actor, {
      module: 'emails', action: 'update', recordId: jobId, label: String(reservation?.get('reservationCode') || job.reservationId || jobId),
      before: { status: 'failed' }, after: { status: 'pending', recipient: job.to, type: job.type, reservationId: job.reservationId },
    });
    return 'queued';
  });
}
