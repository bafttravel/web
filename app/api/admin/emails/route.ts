import { FieldPath, type DocumentData, type DocumentSnapshot, type Firestore, type Query } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { adminCreationTime } from '@/lib/admin/dates';
import { emailQueueTabs, type EmailQueueJob, type EmailQueueList, type EmailQueueView } from '@/lib/admin/email-queue';
import { requireAdminToken } from '@/lib/adminAuth';
import { adminDb } from '@/lib/firebaseAdmin';
import { isResendConfigured } from '@/lib/resend';
import { canCancelEmailJob } from '@/lib/sales/email-jobs';
import { EMAIL_DISPATCH_ALERT_MS, emailDispatchHealthJob } from '@/lib/sales/email-batch';
import { cancelQueuedEmails, retryFailedEmail } from '@/lib/sales/email-queue-server';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';

export const runtime = 'nodejs';

const docId = z.string().min(1).max(350).refine((value) => !value.includes('/') && value !== '.' && value !== '..');
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel'), jobIds: z.array(docId).min(1).max(1000) }),
  z.object({ action: z.literal('retry'), jobId: docId }),
  z.object({ action: z.literal('sendNow'), jobId: docId }),
]);
const pageSize = 30;
const jobFields = [
  'status', 'type', 'subject', 'to', 'reservationId', 'nextAttemptAt', 'sentAt', 'cancelledAt',
  'updatedAt', 'createdAt', 'cancelledBy', 'attempts', 'lastError', 'providerMessageId', 'sentMoneyLines',
];

function isoDate(value: unknown) {
  const millis = adminCreationTime(value);
  return millis === undefined ? null : new Date(millis).toISOString();
}

async function emailPage(scope: Query, view: EmailQueueView, cursor: DocumentSnapshot | null, fallback: boolean, searching: boolean) {
  const statuses: readonly string[] = emailQueueTabs.find((tab) => tab.id === view)!.statuses;
  const filtered = scope.where('status', 'in', [...statuses]);
  if (!fallback) {
    const sorted = view === 'queue' ? filtered.orderBy('nextAttemptAt') : filtered.orderBy('updatedAt', 'desc');
    try {
      const candidates = (await (cursor ? sorted.startAfter(cursor) : sorted).limit(pageSize + 1).select(...jobFields).get()).docs;
      const docs = candidates.slice(0, pageSize);
      return { docs, nextCursor: candidates.length > pageSize ? `date:${docs.at(-1)!.id}` : null };
    } catch (error) {
      if ((error as { code?: number }).code !== 9) throw error;
    }
  }

  // Without a composite index, still page through the relevant collection without silently capping results.
  const sorted = (searching ? scope : filtered).orderBy(FieldPath.documentId());
  let after = cursor;
  const docs: DocumentSnapshot[] = [];
  for (let batch = 0; batch < 5; batch++) {
    const page = await (after ? sorted.startAfter(after) : sorted).limit(60).select(...jobFields).get();
    for (const doc of page.docs) {
      if (!statuses.includes(doc.get('status'))) continue;
      if (docs.length === pageSize) return { docs, nextCursor: `id:${docs.at(-1)!.id}` };
      docs.push(doc);
    }
    if (page.size < 60) return { docs, nextCursor: null };
    after = page.docs.at(-1)!;
  }
  return { docs, nextCursor: after ? `id:${after.id}` : null };
}

function readJob(doc: DocumentSnapshot, reservationCodes: ReadonlyMap<string, string>): EmailQueueJob {
  const data = doc.data()!;
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
  const reservationId = text(data.reservationId);
  return {
    id: doc.id, status: text(data.status) ?? '', type: text(data.type) ?? '',
    subject: text(data.subject) ?? '', to: text(data.to) ?? '',
    reservationId, reservationCode: reservationId ? reservationCodes.get(reservationId) ?? null : null,
    updatedAt: isoDate(data.updatedAt), createdAt: isoDate(data.createdAt), sentAt: isoDate(data.sentAt),
    nextAttemptAt: isoDate(data.nextAttemptAt), cancelledAt: isoDate(data.cancelledAt),
    cancelledBy: text(data.cancelledBy), lastError: text(data.lastError), providerMessageId: text(data.providerMessageId),
    sentMoneyLines: Array.isArray(data.sentMoneyLines) ? data.sentMoneyLines.filter((line: unknown): line is string => typeof line === 'string') : undefined,
    attempts: Number(data.attempts) || 0,
  };
}

async function reservationCodes(db: Firestore, docs: DocumentSnapshot[], reservation: DocumentSnapshot | null) {
  const ids = [...new Set(docs.map((doc) => doc.get('reservationId')).filter((id): id is string => docId.safeParse(id).success))];
  const refs = ids.filter((id) => id !== reservation?.id).map((id) => db.collection('reservas').doc(id));
  const snapshots = refs.length ? await db.getAll(...refs) : [];
  if (reservation) snapshots.push(reservation);
  return new Map(snapshots.flatMap((snap) => {
    const code = snap.get('reservationCode');
    return typeof code === 'string' && code ? [[snap.id, code] as const] : [];
  }));
}

function privateJson(payload: EmailQueueList) {
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(request: Request) {
  try { await requireAdminToken(request); } catch {
    return NextResponse.json({ error: 'Necesitás iniciar sesión como administrador.' }, { status: 401 });
  }
  if (!adminDb) return NextResponse.json({ error: 'El servicio de correo no está disponible.' }, { status: 503 });
  const db = adminDb;
  const params = new URL(request.url).searchParams;
  const view = emailQueueTabs.find((tab) => tab.id === params.get('view'))?.id ?? 'queue';
  const search = (params.get('q') ?? params.get('email') ?? '').trim().replace(/^#\s*/, '');
  const reservationId = params.get('reservationId');
  const cursorParam = params.get('cursor');
  const cursorMatch = cursorParam?.match(/^(date|id):(.+)$/);
  if (search.length > 254 || reservationId && !docId.safeParse(reservationId).success ||
      cursorParam && (!cursorMatch || !docId.safeParse(cursorMatch[2]).success)) {
    return NextResponse.json({ error: 'La búsqueda o la página no son válidas.' }, { status: 400 });
  }

  try {
    const sendingAvailable = isResendConfigured();
    const emailAddress = !reservationId && search.includes('@');
    const reservations = db.collection('reservas');
    const reservation = reservationId ? await reservations.doc(reservationId).get()
      : search && !emailAddress ? (await reservations.where('reservationCode', '==', search).limit(1).get()).docs[0] ?? null
      : null;
    if (reservation && !reservation.exists || search && !emailAddress && !reservation) {
      return privateJson({ jobs: [], nextCursor: null, reservation: null, sendingAvailable });
    }

    const jobs = db.collection('emailJobs');
    let scope: Query = jobs;
    if (reservation) scope = jobs.where('reservationId', '==', reservation.id);
    else if (emailAddress) {
      const addresses = [...new Set([search, search.toLowerCase()])];
      scope = addresses.length === 1 ? jobs.where('to', '==', addresses[0]) : jobs.where('to', 'in', addresses);
    }
    const cursor = cursorMatch ? await jobs.doc(cursorMatch[2]).get() : null;
    if (cursor && !cursor.exists) return NextResponse.json({ error: 'La lista cambió. Actualizala para continuar.' }, { status: 409 });
    const [{ docs, nextCursor }, reservationJobs, health] = await Promise.all([
      emailPage(scope, view, cursor, cursorMatch?.[1] === 'id', !!(reservation || emailAddress)),
      reservation ? scope.select('status').get() : null,
      !reservationId && !search ? db.collection('systemJobs').doc(emailDispatchHealthJob).get() : null,
    ]);
    const codes = await reservationCodes(db, docs, reservation);
    const info: DocumentData | undefined = reservation?.data();
    return privateJson({
      jobs: docs.map((doc) => readJob(doc, codes)), nextCursor, sendingAvailable,
      ...(health && { dispatch: {
        checkedAt: isoDate(health.get('checkedAt')),
        delayed: Date.now() - (adminCreationTime(health.get('checkedAt')) ?? 0) >= EMAIL_DISPATCH_ALERT_MS || health.get('overdue') === true,
        failed: health.get('success') === false,
        indexFallback: health.get('indexFallback') === true,
        stuckSendingSeen: Number(health.get('stuckSendingSeen')) || 0,
      } }),
      reservation: reservation ? {
        id: reservation.id, code: codes.get(reservation.id) || search,
        excursion: String(info?.packageTitle ?? info?.experienceTitle ?? 'Reserva'),
        cancellableJobIds: reservationJobs?.docs.filter((doc) => canCancelEmailJob(doc.get('status'))).map(({ id }) => id) ?? [],
      } : null,
    });
  } catch (error) {
    console.error('[emails] No se pudo consultar el listado', error);
    return NextResponse.json({ error: 'No se pudo consultar el listado de correos.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let actor: { email?: string };
  try { actor = await requireAdminToken(request); } catch {
    return NextResponse.json({ error: 'Necesitás iniciar sesión como administrador.' }, { status: 401 });
  }
  if (!adminDb) return NextResponse.json({ error: 'El servicio de correo no está disponible.' }, { status: 503 });
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Seleccioná los correos para completar la acción.' }, { status: 400 });
  const input = parsed.data;
  try {
    if (input.action === 'cancel') {
      return NextResponse.json(await cancelQueuedEmails(adminDb, input.jobIds, actor.email || 'admin'));
    }
    if (input.action === 'retry') {
      const result = await retryFailedEmail(adminDb, input.jobId);
      if (result === 'missing') return NextResponse.json({ error: 'No encontramos ese correo.' }, { status: 404 });
      if (result !== 'queued') return NextResponse.json({ error: 'Solo se pueden reintentar correos con un problema de envío.' }, { status: 409 });
      return NextResponse.json({ ok: true, queued: true });
    }
    const result = await sendEmailJobNow(input.jobId);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json('deferred' in result ? { ok: true, deferred: true } : { ok: true, sent: true });
  } catch (error) {
    console.error('[emails] No se pudo completar la acción', error);
    return NextResponse.json({ error: 'No se pudo completar la acción. Actualizá la lista y verificá el estado del correo.' }, { status: 500 });
  }
}
