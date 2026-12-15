import { Timestamp } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import { RESERVATIONS_EMAIL } from '@/lib/constants';
import { addressKey, isProviderEmailId } from './email-receipts';
import { adminDb } from '@/lib/firebaseAdmin';
import { adminCreationTime } from '@/lib/admin/dates';
import { currentReservationEmail } from '@/lib/operations/email-content';
import { getFromEmail, isResendSenderConfigurationError, isValidResendSender, resend } from '@/lib/resend';
import { canCancelEmailJob } from './email-jobs';
import { emailFailureKind, nextEmailRetryAt } from './email-batch';
import { finishEmailJob, type QueuedEmailJob } from './email-queue-server';
import { reservationMoneyTextLines } from './reservation-breakdown';
import { voucherScheduleFields } from '@/lib/vouchers/schedule';
import type { AuditActor } from '@/lib/admin/audit';

export type SendEmailJobResult =
  | { ok: true; jobId: string; providerMessageId: string | null }
  | { ok: true; jobId: string; deferred: true; nextAttemptAt: number }
  | { ok: false; jobId: string; error: string; status: number; outcome?: 'skipped' | 'cancelled' | 'configuration' };

/** A scheduled or manual sender must claim the same job before contacting the mail provider. */
export async function sendEmailJobNow(jobId: string, { scheduled = false, actor, reservationId }: { scheduled?: boolean; actor?: AuditActor; reservationId?: string } = {}): Promise<SendEmailJobResult> {
  if (!adminDb || !resend) return { ok: false, jobId, error: 'El servicio de correo no está disponible.', status: 503 };
  const db = adminDb;
  const ref = db.collection('emailJobs').doc(jobId);
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: 'missing' } as const;
    const job = snap.data() as QueuedEmailJob;
    if (reservationId && reservationId !== job.reservationId) return { status: 'missing' } as const;
    if (!scheduled && job.status === 'sent') return { status: 'sent', providerMessageId: job.providerMessageId ?? null } as const;
    const due = adminCreationTime(job.nextAttemptAt);
    if (!canCancelEmailJob(job.status) || scheduled && (due === undefined || due > Date.now())) {
      return { status: 'unavailable', jobStatus: job.status } as const;
    }
    job.claimId = randomUUID();
    job.dispatchKey = createHash('sha256').update(jobId).digest('hex');
    tx.update(ref, { status: 'sending', claimId: job.claimId, dispatchKey: job.dispatchKey, updatedAt: Timestamp.now() });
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
  let permanent = false;
  let reservationVersion: Timestamp | undefined;
  if (job.firstProviderAttemptAt && job.dispatchKey) {
    const ack = await db.collection('emailAcknowledgements').doc(job.dispatchKey).get();
    const accepted = ack.get('providerMessageId');
    if (isProviderEmailId(accepted)) {
      const now = Timestamp.now();
      await finishEmailJob(db, jobId, job, {
        status: 'sent', sentAt: job.firstProviderAttemptAt, nextAttemptAt: null, lastError: null, providerMessageId: accepted,
      }, { status: 'sent', providerMessageId: accepted, now }, audit);
      return { ok: true, jobId, providerMessageId: accepted };
    }
  }
  try {
    const blocked = typeof job.to === 'string' && job.to.trim() && (await db.collection('emailSuppressions').doc(addressKey(job.to)).get()).exists;
    if (blocked || !job.to || !isValidResendSender(job.to) || /[<>]/.test(job.to)) {
      permanent = true;
      throw new Error(blocked ? 'Dirección suprimida por rebote permanente o reporte de spam.' : 'Dirección de destino inválida.');
    }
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
      const issueAt = Math.max(adminCreationTime(job.createdAt) ?? 0, job.scheduledDepartureAtMs ?? 0) || Date.now();
      const content = await currentReservationEmail(job.reservationId, job.type, job.to, issueAt, job.statusLinkVersion, jobId);
      reservationVersion = content.version;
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
    if (!job.subject || !job.html) {
      permanent = true;
      throw new Error('Falta el asunto o el contenido del correo.');
    }
    const firstAttempt = job.firstProviderAttemptAt ?? Timestamp.now();
    if (Date.now() - firstAttempt.toMillis() >= 23 * 3_600_000 && job.failureKind === 'ambiguous') {
      permanent = true;
      throw new Error('Resultado incierto fuera de la ventana de idempotencia. Verificá el envío en Resend.');
    }
    await db.runTransaction(async tx => {
      const current = await tx.get(ref);
      if (current.get('claimId') !== job.claimId || current.get('status') !== 'sending') throw new Error('El intento ya no está activo.');
      if (reservationVersion && job.reservationId) {
        const latest = await tx.get(db.collection('reservas').doc(job.reservationId));
        if (!latest.updateTime?.isEqual(reservationVersion)) throw new Error('La reserva cambió durante la preparación. Se volverá a validar.');
      }
      tx.update(ref, { firstProviderAttemptAt: firstAttempt, updatedAt: Timestamp.now() });
    });
    lastAttemptFrom = from;
    const { data, error } = await resend.emails.send({
      from,
      to: job.to,
      subject: job.subject.replace(/[\r\n]+/g, ' ').trim(),
      html: job.html,
      text: job.text ?? undefined,
      replyTo: RESERVATIONS_EMAIL,
      tags: [{ name: 'baft_job', value: job.dispatchKey! }],
      attachments,
    }, { idempotencyKey: `baft-email-${jobId.length > 220 ? job.dispatchKey : jobId}` });
    if (error) {
      const reason = error.message || JSON.stringify(error);
      const kind = emailFailureKind(error.name, (error as { statusCode?: number }).statusCode);
      configurationIssue = isResendSenderConfigurationError(reason) || kind === 'configuration';
      permanent = kind === 'permanent';
      throw new Error(reason);
    }
    if (!data?.id) throw new Error('Resend no confirmó el identificador del envío.');
    providerMessageId = data.id;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = configurationIssue ? `Error de configuración del remitente: ${message}` : message;
    const attempts = (Number(job.attempts) || 0) + 1;
    const retryAttempts = (Number(job.retryAttempts ?? job.attempts) || 0) + 1;
    const now = Timestamp.now();
    const retryAt = configurationIssue || permanent ? null : nextEmailRetryAt(retryAttempts, now.toMillis());
    const nextAttemptAt = retryAt === null ? null : Timestamp.fromMillis(retryAt);
    await finishEmailJob(db, jobId, job, {
      status: 'failed', attempts, retryAttempts, nextAttemptAt, lastError: reason,
      failureKind: job.failureKind === 'ambiguous' ? 'ambiguous' : configurationIssue ? 'configuration' : permanent ? 'permanent' : lastAttemptFrom ? 'ambiguous' : 'temporary',
      ...(lastAttemptFrom && { lastAttemptFrom }),
    }, { status: 'failed', now, error: reason }, audit).catch((failure) => console.error('[emails] No se pudo registrar el problema', failure));
    if (configurationIssue) return { ok: false, jobId, error: reason, status: 503, outcome: 'configuration' };
    return { ok: false, jobId, error: 'No se pudo enviar el correo. Podés consultar el motivo en el detalle.', status: 502 };
  }

  try {
    const now = Timestamp.now();
    await finishEmailJob(db, jobId, job, {
      status: 'sent', attempts: (Number(job.attempts) || 0) + 1, sentAt: now, providerMessageId,
      nextAttemptAt: null, lastError: null, failureKind: null, lastAttemptFrom, subject: job.subject, ...voucherTiming,
      ...(job.text ? { text: job.text.replace(/https?:\/\/\S+/g, '[enlace]') } : {}),
      ...(sentMoneyLines ? { sentMoneyLines } : {}),
    }, { status: 'sent', now, providerMessageId }, audit);
  } catch (error) {
    // The provider already accepted the message. Keep the job claimed instead of retrying delivery.
    await db.collection('emailAcknowledgements').doc(job.dispatchKey!).set({ providerMessageId, occurredAt: new Date().toISOString() })
      .catch(() => console.error('[emails] No se pudo guardar el acuse', jobId, providerMessageId));
    console.error('[emails] No se pudo registrar el envío aceptado', error);
    return { ok: false, jobId, error: 'El servicio de correo aceptó el envío, pero no se pudo actualizar el estado.', status: 503 };
  }
  return { ok: true, jobId, providerMessageId };
}
