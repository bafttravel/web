import type { Firestore } from 'firebase-admin/firestore';
import type { AuditActor } from '../admin/audit';
import { appendAuditEvent } from '../admin/audit-server.ts';
import { resend } from '../resend.ts';
import { emailReceiptCollection, isNewerEmailReceipt, isProviderEmailId, parseResendReceipt, type EmailReceipt } from './email-receipts.ts';

type Event = NonNullable<ReturnType<typeof parseResendReceipt>>;

export async function recordEmailReceipt(db: Firestore, event: Event, actor: AuditActor) {
  const ref = db.collection(emailReceiptCollection).doc(event.id);
  return db.runTransaction(async tx => {
    const previous = (await tx.get(ref)).data() as EmailReceipt | undefined;
    if (!isNewerEmailReceipt(previous, event.receipt)) return previous;
    tx.set(ref, event.receipt);
    if (event.blockedAddress) tx.set(db.collection('emailSuppressions').doc(event.blockedAddress), {
      reason: event.receipt.status, occurredAt: event.receipt.occurredAt, providerMessageId: event.id,
    });
    if (event.dispatchKey) tx.set(db.collection('emailAcknowledgements').doc(event.dispatchKey), {
      providerMessageId: event.id, occurredAt: event.receipt.occurredAt,
    });
    appendAuditEvent(db, tx, actor, {
      module: 'emails', action: 'update', recordId: event.id, label: `Entrega de correo · ${event.id}`,
      before: previous, after: event.receipt,
    });
    return event.receipt;
  });
}

/** Explicit check for messages sent before webhook configuration. Never infer inbox placement. */
export async function verifyEmailDelivery(db: Firestore, jobId: string, actor: AuditActor) {
  const job = await db.collection('emailJobs').doc(jobId).get();
  const id = job.get('providerMessageId');
  if (!resend || job.get('status') !== 'sent' || !isProviderEmailId(id)) throw new Error('No hay un envío identificable.');
  const { data } = await resend.emails.get(id);
  if (!data || data.id !== id || data.to.length !== 1 || data.to[0].toLowerCase() !== String(job.get('to')).trim().toLowerCase()) {
    throw new Error('Resend no pudo verificar el correo.');
  }
  const event = parseResendReceipt({ type: `email.${data.last_event}`, created_at: new Date().toISOString(),
    data: { email_id: id, to: data.to, from: data.from } });
  if (!event) return null;
  event.receipt.source = 'lookup';
  return recordEmailReceipt(db, event, actor);
}

/** Backfill missing notifications from the last 100 provider results, matching local jobs only. */
export async function reconcileReceipts(db: Firestore) {
  if (!process.env.RESEND_API_KEY) return;
  const ref = db.collection('systemJobs').doc('email-receipts');
  const now = Date.now();
  if ((await ref.get()).get('nextCheck') > now) return;
  const response = await fetch('https://api.resend.com/emails?limit=100', {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(5000), cache: 'no-store',
  });
  if (!response.ok) {
    await ref.set({ nextCheck: now + 3_600_000, error: response.status });
    return;
  }
  const { data } = await response.json() as { data: { id: string; last_event: string; from: string; to: string[] }[] };
  const results = data.filter(item => isProviderEmailId(item.id) && item.to?.length === 1);
  const actor: AuditActor = { role: 'system', uid: 'resend-lookup', email: null, browser: null, ip: null };
  for (let start = 0; start < results.length; start += 25) {
    const batch = results.slice(start, start + 25);
    const jobs = await db.collection('emailJobs').where('providerMessageId', 'in', batch.map(item => item.id))
      .select('providerMessageId', 'to', 'status').get();
    const matched = batch.filter(item => jobs.docs.some(doc => doc.get('status') === 'sent' &&
      doc.get('providerMessageId') === item.id && String(doc.get('to')).trim().toLowerCase() === item.to[0].toLowerCase()));
    if (!matched.length) continue;
    const receipts = await db.getAll(...matched.map(item => db.collection(emailReceiptCollection).doc(item.id)));
    await Promise.all(matched.map(async (item, index) => {
      const event = parseResendReceipt({ type: `email.${item.last_event}`, created_at: new Date(now).toISOString(),
        data: { email_id: item.id, from: item.from, to: item.to } });
      if (!event || receipts[index].get('status') === event.receipt.status) return;
      event.receipt.source = 'lookup';
      await recordEmailReceipt(db, event, actor);
    }));
  }
  await ref.set({ nextCheck: now + (process.env.RESEND_WEBHOOK_SECRET ? 3_600_000 : 900_000), checkedAt: now });
}
