import { NextResponse } from 'next/server';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { auditActor, auditCollection } from '@/lib/admin/audit-server';
import { adminCreationTime, argentinaDateKey } from '@/lib/admin/dates';
import type { EmailOverview } from '@/lib/admin/email-monitor';
import { getFromEmail, isResendConfigured } from '@/lib/resend';
import { EMAIL_DISPATCH_ALERT_MS, pickReadyEmails } from '@/lib/sales/email-batch';
import { emailReceiptCollection, isProviderEmailId } from '@/lib/sales/email-receipts';
import { verifyEmailDelivery } from '@/lib/sales/email-delivery';
import { reviewEmails } from '@/lib/sales/email-review';
import { recoverSending } from '@/lib/sales/email-queue-server';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';
import { currentReservationEmail } from '@/lib/operations/email-content';
import { DEFAULT_VOUCHER_TIME_ZONE, wallClockToEpoch } from '@/lib/vouchers/schedule';

export const runtime = 'nodejs';
export const maxDuration = 60;
const id = z.string().min(1).max(350).refine(s => !s.includes('/') && s !== '.' && s !== '..');
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('verify'), jobId: id }),
  z.object({ action: z.literal('recover') }),
  z.object({ action: z.literal('dispatch') }),
]);
const response = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const dueJobs = (db: Firestore, now: number) => db.collection('emailJobs').where('status', 'in', ['pending', 'failed'])
  .where('nextAttemptAt', '>=', Timestamp.fromMillis(0)).where('nextAttemptAt', '<=', Timestamp.fromMillis(now));

async function overview(db: Firestore): Promise<EmailOverview> {
  const jobs = db.collection('emailJobs');
  const now = Date.now();
  const start = Timestamp.fromMillis(wallClockToEpoch(argentinaDateKey(), '00:00', DEFAULT_VOUCHER_TIME_ZONE)!);
  const [pending, failed, due, delayed, urgent, next, sent] = await Promise.all([
    jobs.where('status', '==', 'pending').count().get(),
    jobs.where('status', '==', 'failed').count().get(),
    dueJobs(db, now).count().get(), dueJobs(db, now - EMAIL_DISPATCH_ALERT_MS).count().get(),
    dueJobs(db, now).where('scheduledDepartureAtMs', '>=', now).where('scheduledDepartureAtMs', '<=', now + 172_800_000)
      .orderBy('scheduledDepartureAtMs').orderBy('nextAttemptAt').count().get(),
    jobs.where('status', 'in', ['pending', 'failed']).where('nextAttemptAt', '>', Timestamp.fromMillis(now))
      .orderBy('nextAttemptAt').limit(1).select('nextAttemptAt').get(),
    jobs.where('sentAt', '>=', start).orderBy('sentAt', 'desc').select('providerMessageId').limit(501).get(),
  ]);
  const ids = sent.docs.slice(0, 500).map(d => d.get('providerMessageId')).filter(isProviderEmailId);
  const receipts = ids.length ? await db.getAll(...ids.map(key => db.collection(emailReceiptCollection).doc(key))) : [];
  const count = (status: string) => receipts.filter(snap => snap.get('status') === status).length;
  const sender = getFromEmail(false);
  const nextTime = adminCreationTime(next.docs[0]?.get('nextAttemptAt'));
  return {
    sender, aligned: /@(?:[\w-]+\.)*baftravel\.com$/i.test(sender), webhook: !!process.env.RESEND_WEBHOOK_SECRET?.trim(),
    pending: pending.data().count, failed: failed.data().count, due: due.data().count, delayed: delayed.data().count,
    urgent: urgent.data().count, next: nextTime ? new Date(nextTime).toISOString() : null,
    partial: sent.size > 500, sent: Math.min(sent.size, 500), delivered: count('delivered'), bounced: count('bounced'),
    complained: count('complained'), suppressed: count('suppressed'), deliveryFailed: count('failed'), deferred: count('delayed'),
    unconfirmed: Math.min(sent.size, 500) - receipts.filter(r => r.exists).length,
  };
}

async function preview(db: Firestore, jobId: string) {
  const job = (await db.collection('emailJobs').doc(jobId).get()).data();
  if (!job) return response({ error: 'No se encontró el correo.' }, 404);
  const events = await db.collection(auditCollection).where('recordId', '==', jobId).select('recordedAt', 'module', 'changes').get();
  const history = events.docs.filter(d => d.get('module') === 'emails').map(d => {
    const changes = d.get('changes') as { field: string; after: unknown }[];
    const field = (name: string) => String(changes.find(c => c.field === name)?.after ?? '');
    return { at: new Date(adminCreationTime(d.get('recordedAt')) ?? 0).toISOString(), status: field('status'), reason: field('reason') };
  }).sort((a, b) => b.at.localeCompare(a.at));
  let text = job.text ?? '';
  if (job.reservationId && ['pending', 'failed'].includes(job.status)) {
    const content = await currentReservationEmail(job.reservationId, job.type, job.to, Date.now(), job.statusLinkVersion, jobId);
    text = content.suppressed ? 'Este envío ya no corresponde.' : content.voucherDecision?.action === 'cancel'
      ? content.voucherDecision.reason : content.text ?? text;
  }
  // Private passenger links are never returned to the browser in the preview.
  return response({ text: String(text).replace(/https?:\/\/\S+/g, '[enlace]'), history });
}

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const params = new URL(request.url).searchParams;
  const cursor = params.get('cursor');
  const job = params.get('job');
  const reservation = params.get('reservation');
  if (cursor && reservation || [cursor, job, reservation].some(s => s !== null && !id.safeParse(s).success)) return response({ error: 'Identificador inválido.' }, 400);
  try {
    if (job) return await preview(guard.db, job);
    if (!params.has('review')) return response(await overview(guard.db));
    const page = await reviewEmails(guard.db, cursor ? { id: cursor } : null, false, Date.now(), reservation ?? undefined);
    return response({ ...page, cursor: page.cursor?.id ?? null });
  } catch (error) {
    console.error('[emails] Monitor', error);
    return response({ error: 'No se pudo consultar el estado de los envíos.' }, 500);
  }
}

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return response({ error: 'Acción inválida.' }, 400);
  const actor = auditActor(request, guard.user);
  const db = guard.db;
  try {
    if (parsed.data.action === 'recover') return response(await recoverSending(db, actor));
    if (!isResendConfigured()) return response({ error: 'Resend no está configurado.' }, 503);
    if (parsed.data.action === 'verify') return response({ receipt: await verifyEmailDelivery(db, parsed.data.jobId, actor) });
    const now = Date.now();
    const due = dueJobs(db, now);
    const [ready, urgent] = await Promise.all([
      due.orderBy('nextAttemptAt').limit(8).select('nextAttemptAt', 'scheduledDepartureAtMs').get(),
      due.where('scheduledDepartureAtMs', '>=', now).where('scheduledDepartureAtMs', '<=', now + 172_800_000)
        .orderBy('scheduledDepartureAtMs').orderBy('nextAttemptAt').limit(8).select('nextAttemptAt', 'scheduledDepartureAtMs').get(),
    ]);
    const rows = (page: typeof ready) => page.docs.map(d => ({
      id: d.id, due: adminCreationTime(d.get('nextAttemptAt'))!, departure: d.get('scheduledDepartureAtMs') ?? null,
    }));
    let sent = 0, failed = 0, skipped = 0;
    for (const job of pickReadyEmails(rows(ready), rows(urgent), 8)) {
      if (Date.now() - now > 40_000) break;
      const result = await sendEmailJobNow(job.id, { scheduled: true, actor });
      if (result.ok && 'providerMessageId' in result) sent++;
      else if (result.ok || result.outcome === 'skipped' || result.outcome === 'cancelled') skipped++;
      else {
        failed++;
        if (result.outcome === 'configuration') break;
      }
    }
    return response({ sent, failed, skipped });
  } catch (error) {
    console.error('[emails] Control de envíos', error);
    return response({ error: 'No se pudo completar la operación. Actualizá para consultar el resultado.' }, 502);
  }
}
