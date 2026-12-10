import { Timestamp } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebaseAdmin';
import { adminCreationTime } from '@/lib/admin/dates';
import { currentReservationEmail } from '@/lib/operations/email-content';
import { prepareReservationOperations } from '@/lib/operations/lifecycle';
import { getFromEmail, isResendSenderConfigurationError, isValidResendSender, resend } from '@/lib/resend';
import { canCancelEmailJob } from './email-jobs';
import { nextEmailRetryAt } from './email-batch';
import { finishEmailJob, type QueuedEmailJob } from './email-queue-server';
import { reservationMoneyTextLines } from './reservation-breakdown';
import { voucherScheduleFields } from '@/lib/vouchers/schedule';
import type { AuditActor } from '@/lib/admin/audit';

export type SendEmailJobResult =
  | { ok: true; jobId: string; providerMessageId: string | null }
  | { ok: true; jobId: string; deferred: true; nextAttemptAt: number }
  | { ok: false; jobId: string; error: string; status: number; outcome?: 'skipped' | 'cancelled' | 'configuration' };

/** A scheduled or manual sender must claim the same job before contacting the mail provider. */
export async function sendEmailJobNow(jobId: string, { scheduled = false, actor }: { scheduled?: boolean; actor?: AuditActor } = {}): Promise<SendEmailJobResult> {
  if (!adminDb || !resend) return { ok: false, jobId, error: 'El servicio de correo no está disponible.', status: 503 };
  const db = adminDb;
  const ref = db.collection('emailJobs').doc(jobId);
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: 'missing' } as const;
    const job = snap.data() as QueuedEmailJob;
    if (!scheduled && job.status === 'sent') return { status: 'sent', providerMessageId: job.providerMessageId ?? null } as const;
    const due = adminCreationTime(job.nextAttemptAt);
    if (!canCancelEmailJob(job.status) || scheduled && (due === undefined || due > Date.now())) {
      return { status: 'unavailable', jobStatus: job.status } as const;
    }
    tx.update(ref, { status: 'sending', updatedAt: Timestamp.now() });
    return { status: 'claimed', job } as const;
  });
  if (claim.status === 'missing') return { ok: false, jobId, outcome: 'skipped', error: 'No encontramos ese correo.', status: 404 };
  if (claim.status === 'sent') return { ok: true, jobId, providerMessageId: claim.providerMessageId };
  if (claim.status === 'unavailable') {
    const error = claim.jobStatus === 'cancelled' ? 'El envío fue cancelado.' : claim.jobStatus === 'sent'
      ? 'El correo ya fue enviado.' : claim.jobStatus === 'sending' ? 'El correo ya se está enviando.'
      : 'El correo no está disponible para enviar ahora.';
    return { ok: false, jobId, outcome: 'skipped', error, status: 409 };
  }

  const { job } = claim;
  const audit = actor ?? { role: 'system', uid: 'email-dispatch', email: null, ip: null, browser: null };
  let providerMessageId: string | null;
  let voucherTiming: ReturnType<typeof voucherScheduleFields> | undefined;
  let sentMoneyLines: string[] | undefined;
  let lastAttemptFrom: string | undefined;
  let configurationIssue = false;
  try {
    const from = getFromEmail();
    if (!isValidResendSender(from)) {
      configurationIssue = true;
      throw new Error('RESEND_FROM_EMAIL debe ser un remitente válido, sin saltos de línea.');
    }
    let attachments: Array<{ filename: string; content: Buffer }> | undefined;
    if (!job.reservationId && job.type.startsWith('cliente_')) {
      throw new Error(job.type === 'cliente_confirmacion_compra' ? 'El correo no tiene una reserva asociada' : 'El recordatorio no tiene una reserva asociada');
    }
    if (job.reservationId) {
      if (scheduled) await prepareReservationOperations(job.reservationId).catch((error) => console.error('[emails] operaciones:', error));
      const issueAt = Math.max(adminCreationTime(job.createdAt) ?? 0, job.scheduledDepartureAtMs ?? 0) || Date.now();
      const content = await currentReservationEmail(job.reservationId, job.type, job.to, issueAt, job.statusLinkVersion, jobId);
      const decision = content.voucherDecision;
      const reason = content.suppressed ? 'La reserva no está activa o cambió el destinatario.'
        : decision?.action === 'cancel' ? decision.reason : null;
      if (reason) {
        await finishEmailJob(db, jobId, job, {
          status: 'cancelled', lastError: reason, nextAttemptAt: null, cancelledAt: Timestamp.now(),
        }, content.recipientChanged ? null : { status: 'cancelled', now: Timestamp.now(), error: reason }, audit);
        return { ok: false, jobId, outcome: 'cancelled', error: reason, status: 409 };
      }
      if (decision?.action === 'defer') {
        const nextAttemptAt = Timestamp.fromMillis(decision.schedule.nextAttemptAtMs);
        await finishEmailJob(db, jobId, job, {
          status: 'pending', nextAttemptAt, ...voucherScheduleFields(decision.schedule), lastError: null,
        }, { status: 'queued', now: Timestamp.now(), nextAttemptAt }, audit);
        return { ok: true, jobId, deferred: true, nextAttemptAt: nextAttemptAt.toMillis() };
      }
      if (decision?.action === 'send') voucherTiming = voucherScheduleFields(decision.schedule);
      job.subject = content.subject ?? job.subject;
      job.replyTo = content.replyTo ?? job.replyTo;
      job.html = content.html ?? job.html;
      job.text = content.text ?? job.text;
      attachments = content.attachments;
      if (content.moneyDetails) sentMoneyLines = reservationMoneyTextLines(content.moneyDetails);
    }
    if (!job.to || !job.subject || !job.html) throw new Error('Falta el destinatario, el asunto o el contenido del correo.');
    lastAttemptFrom = from;
    const { data, error } = await resend.emails.send({
      from,
      to: job.to,
      subject: job.subject,
      html: job.html,
      text: job.text ?? undefined,
      replyTo: job.replyTo ?? undefined,
      attachments,
    }, { idempotencyKey: `baft-email-${jobId}` });
    if (error) {
      const reason = error.message || JSON.stringify(error);
      configurationIssue = isResendSenderConfigurationError(reason);
      throw new Error(reason);
    }
    providerMessageId = data?.id ?? null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = configurationIssue ? `Error de configuración del remitente: ${message}` : message;
    const attempts = (Number(job.attempts) || 0) + 1;
    const retryAttempts = (Number(job.retryAttempts ?? job.attempts) || 0) + 1;
    const now = Timestamp.now();
    const retryAt = configurationIssue ? null : nextEmailRetryAt(retryAttempts, now.toMillis());
    const nextAttemptAt = retryAt === null ? null : Timestamp.fromMillis(retryAt);
    await finishEmailJob(db, jobId, job, {
      status: 'failed', attempts, retryAttempts, nextAttemptAt, lastError: reason,
      ...(lastAttemptFrom && { lastAttemptFrom }),
    }, { status: 'failed', now, error: reason }, audit).catch((failure) => console.error('[emails] No se pudo registrar el problema', failure));
    if (configurationIssue) return { ok: false, jobId, error: reason, status: 503, outcome: 'configuration' };
    return { ok: false, jobId, error: 'No se pudo enviar el correo. Podés consultar el motivo en el detalle.', status: 502 };
  }

  try {
    const now = Timestamp.now();
    await finishEmailJob(db, jobId, job, {
      status: 'sent', attempts: (Number(job.attempts) || 0) + 1, sentAt: now, providerMessageId,
      nextAttemptAt: null, lastError: null, lastAttemptFrom, ...voucherTiming,
      ...(sentMoneyLines ? { sentMoneyLines } : {}),
    }, { status: 'sent', now, providerMessageId }, audit);
  } catch (error) {
    // The provider already accepted the message. Keep the job claimed instead of retrying delivery.
    console.error('[emails] No se pudo registrar el envío aceptado', error);
    return { ok: false, jobId, error: 'El servicio de correo aceptó el envío, pero no se pudo actualizar el estado.', status: 503 };
  }
  return { ok: true, jobId, providerMessageId };
}
