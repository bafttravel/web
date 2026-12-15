import { NextResponse } from 'next/server';
import { FieldPath, Timestamp, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebaseAdmin';
import { adminCreationTime } from '@/lib/admin/dates';
import { isResendConfigured } from '@/lib/resend';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';
import { migrateVoucherSchedule } from '@/lib/sales/migrate-voucher-schedule';
import { reconcileRecentEmails } from '@/lib/operations/email-maintenance';
import { reconcileObsoleteVouchers } from '@/lib/sales/obsolete-vouchers';
import { recoverSending } from '@/lib/sales/email-queue-server';
import { reconcileReceipts } from '@/lib/sales/email-delivery';
import { EMAIL_DISPATCH_ALERT_MS, emailDispatchHealthJob, pickReadyEmails, type ReadyEmail } from '@/lib/sales/email-batch';

export const runtime = 'nodejs';
export const maxDuration = 90;

const batchSize = 25;
const urgentWindowMs = 48 * 60 * 60 * 1000;
const voucherTypes = new Set(['cliente_voucher_48hs', 'cliente_confirmacion']);
const queueFields = ['status', 'type', 'nextAttemptAt', 'scheduledDepartureAtMs'];

function readyEmail(doc: QueryDocumentSnapshot, now: number): ReadyEmail[] {
  const status = doc.get('status');
  const due = adminCreationTime(doc.get('nextAttemptAt'));
  if ((status !== 'pending' && status !== 'failed') || due === undefined || due > now) return [];
  const departure = doc.get('scheduledDepartureAtMs');
  return [{ id: doc.id, due, departure: voucherTypes.has(doc.get('type')) && typeof departure === 'number' ? departure : null }];
}

async function fetchEmailBatch(db: Firestore, now: Timestamp) {
  const nowMs = now.toMillis();
  const statuses = db.collection('emailJobs').where('status', 'in', ['pending', 'failed']);
  const due = statuses.where('nextAttemptAt', '>=', Timestamp.fromMillis(0)).where('nextAttemptAt', '<=', now);
  let ready: ReadyEmail[];
  let urgent: ReadyEmail[];
  let indexFallback = false;
  try {
    const [fifo, departures] = await Promise.all([
      due.orderBy('nextAttemptAt').limit(batchSize + 1).select(...queueFields).get(),
      due.where('scheduledDepartureAtMs', '>=', nowMs).where('scheduledDepartureAtMs', '<=', nowMs + urgentWindowMs)
        .orderBy('scheduledDepartureAtMs').orderBy('nextAttemptAt').limit(batchSize).select(...queueFields).get(),
    ]);
    ready = fifo.docs.flatMap((doc) => readyEmail(doc, nowMs));
    urgent = departures.docs.flatMap((doc) => readyEmail(doc, nowMs));
  } catch (error) {
    if ((error as { code?: number }).code !== 9) throw error;
    indexFallback = true;
    // Rotate through only live jobs while the composite indexes are being created.
    const state = db.collection('systemJobs').doc('email-dispatch-scan');
    ready = await db.runTransaction(async (tx) => {
      const cursor = (await tx.get(state)).get('cursor');
      const query = statuses.orderBy(FieldPath.documentId()).limit(batchSize * 6).select(...queueFields);
      const page = await tx.get(typeof cursor === 'string' ? query.startAfter(cursor) : query);
      tx.set(state, { cursor: page.size === batchSize * 6 ? page.docs.at(-1)!.id : null });
      return page.docs.flatMap((doc) => readyEmail(doc, nowMs)).sort((a, b) => a.due - b.due || a.id.localeCompare(b.id));
    });
    urgent = ready.filter(({ departure }) => departure !== null && departure >= nowMs && departure <= nowMs + urgentWindowMs);
  }
  return { jobs: pickReadyEmails(ready, urgent, batchSize), indexFallback, readySeen: new Set([...ready, ...urgent].map(({ id }) => id)).size,
    urgentReadySeen: urgent.length, oldestReadyAgeSeconds: ready[0] ? Math.floor((nowMs - ready[0].due) / 1000) : null };
}

export async function POST(request: Request) {
  return GET(request);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  if (!adminDb || !isResendConfigured()) return NextResponse.json({ error: 'El servicio de correo no está disponible.' }, { status: 503 });

  const started = Date.now();
  const health = adminDb.collection('systemJobs').doc(emailDispatchHealthJob);
  const counts = { sent: 0, failed: 0, deferred: 0, cancelled: 0 };
  const processed: string[] = [];
  try {
    await migrateVoucherSchedule(adminDb).catch((error) => console.error('[emails] No se pudo actualizar el horario de los vouchers pendientes', error));
    const { unresolved: stuckSendingSeen, recovered } = await recoverSending(adminDb,
      { role: 'system', uid: 'email-recovery', email: null, ip: null, browser: null }).catch(error => {
        console.error('[emails] Recuperación de envíos', error);
        return { unresolved: 1, recovered: 0 };
      });
    let queue = { indexFallback: false, readySeen: 0, urgentReadySeen: 0, oldestReadyAgeSeconds: null as number | null };
    const attempted = new Set<string>();
    let configurationIssue = false;
    dispatch: for (let batch = 0; batch < 3 && Date.now() - started < 50_000; batch++) {
      const { jobs, ...metrics } = await fetchEmailBatch(adminDb, Timestamp.now());
      queue = {
        indexFallback: queue.indexFallback || metrics.indexFallback,
        readySeen: Math.max(queue.readySeen, metrics.readySeen),
        urgentReadySeen: Math.max(queue.urgentReadySeen, metrics.urgentReadySeen),
        oldestReadyAgeSeconds: Math.max(queue.oldestReadyAgeSeconds ?? -1, metrics.oldestReadyAgeSeconds ?? -1),
      };
      const pending = jobs.filter(({ id }) => !attempted.has(id));
      if (!pending.length) break;
      for (const { id } of pending) {
        if (Date.now() - started >= 50_000) break;
        attempted.add(id);
        try {
          const result = await sendEmailJobNow(id, { scheduled: true });
          if (!result.ok && result.outcome === 'skipped') continue;
          processed.push(id);
          if (!result.ok) {
            counts[result.outcome === 'cancelled' ? 'cancelled' : 'failed']++;
            if (result.outcome === 'configuration') {
              configurationIssue = true;
              break dispatch;
            }
          } else counts['deferred' in result ? 'deferred' : 'sent']++;
        } catch (error) {
          console.error('[emails] No se pudo procesar el correo', id, error);
          processed.push(id);
          counts.failed++;
        }
      }
      if (metrics.indexFallback || (jobs.length < batchSize && metrics.readySeen <= jobs.length)) break;
    }
    if (Date.now() - started < 40_000) {
      await reconcileRecentEmails(adminDb).catch(error => console.error('[emails] Revisión de salidas', error));
    }
    if (Date.now() - started < 45_000) {
      await reconcileObsoleteVouchers(adminDb).catch(error => console.error('[emails] Revisión de duplicados', error));
    }
    // Alert on the backlog left after processing, not the one we just cleared.
    const remaining = await fetchEmailBatch(adminDb, Timestamp.now());
    if (!remaining.jobs.length && Date.now() - started < 55_000) {
      await reconcileReceipts(adminDb).catch(error => console.error('[emails] Consulta de entregas', error));
    }
    const oldestReadyAgeSeconds = remaining.oldestReadyAgeSeconds;
    const overdue = (oldestReadyAgeSeconds ?? 0) >= EMAIL_DISPATCH_ALERT_MS / 1000;
    await health.set({ checkedAt: Timestamp.now(), success: !configurationIssue, overdue, stuckSendingSeen, indexFallback: queue.indexFallback });
    if (overdue || stuckSendingSeen || queue.indexFallback) {
      console.warn('[emails] Cola requiere seguimiento', { ...queue, overdue, stuckSendingSeen });
    }
    return NextResponse.json({ ok: !configurationIssue, processed: processed.length, ...counts, ids: processed, recovered,
      hasMore: !configurationIssue && remaining.jobs.some(job => !attempted.has(job.id)),
      queue: { ...queue, oldestReadyAgeSeconds, overdue, stuckSendingSeen } });
  } catch (error) {
    console.error('[emails] No se pudo consultar la cola', error);
    await health.set({ checkedAt: Timestamp.now(), success: false }, { merge: true }).catch(console.error);
    return NextResponse.json({ error: 'No se pudo consultar la cola de correos.' }, { status: 500 });
  }
}
