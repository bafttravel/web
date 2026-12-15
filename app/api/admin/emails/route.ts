import { FieldPath, Timestamp, type DocumentData, type DocumentSnapshot, type Firestore, type Query } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { auditActor } from '@/lib/admin/audit-server';
import { z } from 'zod';
import { adminCreationTime, dateOnly } from '@/lib/admin/dates';
import { contactRevision } from '@/lib/sales/email-review';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { emailQueueTabs, type EmailQueueJob, type EmailQueueList, type EmailQueueView } from '@/lib/admin/email-queue';
import { requireAdminToken } from '@/lib/adminAuth';
import { adminDb } from '@/lib/firebaseAdmin';
import { isResendConfigured } from '@/lib/resend';
import { canCancelEmailJob } from '@/lib/sales/email-jobs';
import { cancelQueuedEmails, retryFailedEmail } from '@/lib/sales/email-queue-server';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';
import { reservationEmailKinds, selectReservationEmail, type ReservationCommunication } from '@/lib/admin/reservation-communication';
import { emailReceiptCollection, isProviderEmailId, type EmailReceipt } from '@/lib/sales/email-receipts';
import { INTERNAL_NOTIFICATIONS_EMAIL } from '@/lib/constants';
import { reservationBusinessStatus, reservationServiceExecuted } from '@/lib/reservas/business-status';
import { computeVentaFinance } from '@/lib/sales/finance';
import { calculateVoucherReminderSchedule } from '@/lib/vouchers/schedule';

export const runtime = 'nodejs';

const docId = z.string().min(1).max(350).refine((value) => !value.includes('/') && value !== '.' && value !== '..');
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel'), jobIds: z.array(docId).min(1).max(1000) }),
  z.object({ action: z.literal('retry'), jobId: docId }),
  z.object({ action: z.literal('sendNow'), jobId: docId }),
]);
const pageSize = 100;
const jobFields = [
  'status', 'type', 'subject', 'to', 'reservationId', 'nextAttemptAt', 'sentAt', 'cancelledAt',
  'updatedAt', 'createdAt', 'cancelledBy', 'attempts', 'lastError', 'lastAttemptFrom', 'providerMessageId', 'sentMoneyLines',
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
    revision: doc.updateTime && contactRevision(doc.updateTime),
    subject: text(data.subject) ?? '', to: text(data.to) ?? '',
    reservationId, reservationCode: reservationId ? reservationCodes.get(reservationId) ?? null : null,
    updatedAt: isoDate(data.updatedAt), createdAt: isoDate(data.createdAt), sentAt: isoDate(data.sentAt),
    nextAttemptAt: isoDate(data.nextAttemptAt), cancelledAt: isoDate(data.cancelledAt),
    cancelledBy: text(data.cancelledBy), lastError: text(data.lastError), providerMessageId: text(data.providerMessageId),
    lastAttemptFrom: text(data.lastAttemptFrom),
    sentMoneyLines: Array.isArray(data.sentMoneyLines) ? data.sentMoneyLines.filter((line: unknown): line is string => typeof line === 'string') : undefined,
    attempts: Number(data.attempts) || 0,
  };
}

async function readEmailReceipts(db: Firestore, jobs: (EmailQueueJob | null)[]) {
  const ids = [...new Set(jobs.flatMap((job) => job?.status === 'sent' && isProviderEmailId(job.providerMessageId) ? [job.providerMessageId] : []))];
  if (!ids.length) return;
  const receipts = await db.getAll(...ids.map((id) => db.collection(emailReceiptCollection).doc(id)));
  const byId = new Map(receipts.map((doc) => [doc.id, doc.data() as EmailReceipt | undefined]));
  for (const job of jobs) {
    const receipt = job?.providerMessageId ? byId.get(job.providerMessageId) : undefined;
    if (job && receipt) job.receipt = receipt;
  }
}

async function readReservationCommunication(db: Firestore, reservation: DocumentSnapshot, sendingAvailable: boolean): Promise<ReservationCommunication> {
  const data = reservation.data()!;
  const now = Date.now();
  const cancelled = data.status === 'cancelled';
  const customerEmail = typeof data.customerEmail === 'string' ? data.customerEmail.trim() : '';
  const query = db.collection('emailJobs').where('reservationId', '==', reservation.id)
    .select(...jobFields.filter((field) => field !== 'sentMoneyLines'), 'statusLinkVersion');
  const [jobs, payments] = await db.runTransaction((tx) => Promise.all([
    tx.get(query), !cancelled && customerEmail ? tx.get(reservation.ref.collection('payments')) : null,
  ]), { readOnly: true, readTime: reservation.readTime });
  const byId = new Map(jobs.docs.map((doc) => [doc.id, doc]));
  const codes = new Map([[reservation.id, String(data.reservationCode ?? '')]]);
  const history = jobs.docs.map((doc) => readJob(doc, codes));
  const finance = computeVentaFinance(data as Parameters<typeof computeVentaFinance>[0],
    (payments?.docs.map((doc) => doc.data()) ?? []) as Parameters<typeof computeVentaFinance>[1]);
  const voucherSchedule = calculateVoucherReminderSchedule({
    date: data.date, departureTime: data.operations?.pickupTime || data.pickupPointTime || data.serviceStartTime || data.departureTime, timeZone: data.timeZone ?? data.timezone, nowMs: now,
  });
  const voucherBlock = reservationServiceExecuted({ ...data, status: data.status })
    ? 'El servicio ya se realizó.'
    : !['reserved', 'completed'].includes(data.status) ||
      reservationBusinessStatus({ status: data.status, complimentary: data.complimentary }, finance) !== 'completed'
      ? 'Falta confirmar el pago de la reserva.'
      : voucherSchedule.kind === 'scheduled' ? null : ({
        missing_departure_date: 'La reserva todavía no tiene fecha de salida.',
        invalid_departure_date: 'La fecha de salida no es válida.',
        departure_already_passed: 'La salida ya ocurrió.',
      })[voucherSchedule.reason];

  const rows: ReservationCommunication['rows'] = reservationEmailKinds.map(({ id: kind, types, deliveryKey }) => {
    const delivery = data.emailDelivery?.[deliveryKey];
    const { job, previousSentAt } = selectReservationEmail(history.filter((entry) => types.some((type) => entry.type === type)), delivery?.jobId);
    const expectedRecipient = (kind === 'internal' ? INTERNAL_NOTIFICATIONS_EMAIL : customerEmail) || null;
    const recipientChanged = !!job && kind !== 'internal' && (
      job.to.trim().toLowerCase() !== customerEmail.toLowerCase() ||
      (byId.get(job.id)?.get('statusLinkVersion') ?? null) !== (data.statusLinkVersion ?? null)
    );
    const historicalSend = !job && (delivery?.status === 'sent' || kind === 'voucher' && data.voucherSent === true)
      ? { sentAt: isoDate(delivery?.sentAt ?? (kind === 'voucher' ? data.voucherSentAt : null)) }
      : null;
    const blocked = cancelled ? 'La reserva está cancelada.'
      : kind !== 'internal' && data.whatsappOnly ? 'Solo WhatsApp. Compartí la documentación manualmente.'
      : !expectedRecipient ? (kind === 'internal' ? 'No hay destinatario para el aviso interno.' : 'Falta el email del titular.')
      : kind === 'voucher' ? voucherBlock : null;

    return {
      kind, job, previousSentAt, historicalSend, expectedRecipient, recipientChanged, blocked,
      ...(kind === 'voucher' && !blocked && !historicalSend && voucherSchedule.kind === 'scheduled' && (!job || job.status === 'cancelled' || recipientChanged)
        ? { voucherScheduledFor: new Date(voucherSchedule.nextAttemptAtMs).toISOString() } : {}),
    };
  });
  await readEmailReceipts(db, rows.map(({ job }) => job));
  const tracksDelivery = Boolean(process.env.RESEND_WEBHOOK_SECRET?.trim());
  return {
    checkedAt: new Date(now).toISOString(), sendingAvailable, rows,
    refreshWhileVisible: rows.some(({ job, recipientChanged }) => job && !recipientChanged && (
      job.status === 'pending' || job.status === 'sending' || job.status === 'failed' && job.nextAttemptAt ||
      tracksDelivery && job.status === 'sent' && !job.receipt && job.sentAt && now - Date.parse(job.sentAt) < 3_600_000
    )),
  };
}

async function reservationSummaries(db: Firestore, docs: DocumentSnapshot[], reservation: DocumentSnapshot | null) {
  const ids = [...new Set(docs.map((doc) => doc.get('reservationId')).filter((id): id is string => docId.safeParse(id).success))];
  const refs = ids.filter((id) => id !== reservation?.id).map((id) => db.collection('reservas').doc(id));
  const snapshots = refs.length ? await db.getAll(...refs, { fieldMask: ['reservationCode', 'customerName', 'customerEmail',
    'customerPhone', 'packageTitle', 'experienceTitle', 'date', 'createdAt', 'createdByVendorId', 'createdByAdmin',
    'operations.channel', 'referredBy.vendorId', 'vendorId', 'paymentMethod'] }) : [];
  if (reservation) snapshots.push(reservation);
  return new Map(snapshots.filter(s => s.exists).map(s => {
    const r = s.data()!;
    const passenger: EmailQueueJob['passenger'] = {
      name: String(r.customerName || ''), email: String(r.customerEmail || ''), phone: String(r.customerPhone || ''),
      departure: String(r.date || ''), excursion: String(r.packageTitle || r.experienceTitle || ''),
      purchased: isoDate(r.createdAt), channel: salesChannelLabel(r.operations?.channel ?? ''),
      origin: r.createdByVendorId || r.referredBy?.vendorId || r.vendorId ? 'Vendedor' : r.createdByAdmin || r.paymentMethod === 'admin' ? 'Manual' : 'Web',
    };
    return [s.id, { code: String(r.reservationCode || ''), passenger }] as const;
  }));
}

// The calendar includes scheduled retries. A range is half-open in Argentine time.
async function rangePage(scope: Query, cursor: DocumentSnapshot | null, field: string, from: string, until: string) {
  const base = field === 'nextAttemptAt' ? scope.where('status', 'in', ['pending', 'failed']) : scope;
  const sorted = base.where(field, '>=', Timestamp.fromMillis(adminCreationTime(from)!))
    .where(field, '<', Timestamp.fromMillis(adminCreationTime(until)!)).orderBy(field, field === 'sentAt' ? 'desc' : 'asc');
  const page = await (cursor ? sorted.startAfter(cursor) : sorted).limit(pageSize + 1).select(...jobFields).get();
  const docs = page.docs.slice(0, pageSize);
  return { docs, nextCursor: page.size > pageSize ? `date:${docs.at(-1)!.id}` : null };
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
  const communication = params.get('summary') === '1';
  const cursorParam = params.get('cursor');
  const cursorMatch = cursorParam?.match(/^(date|id):(.+)$/);
  const field = params.get('range');
  const from = params.get('from') ?? '', until = params.get('until') ?? '';
  if (field && (reservationId || search || !['nextAttemptAt', 'sentAt'].includes(field) || !dateOnly(from) ||
    !dateOnly(until) || until <= from || Date.parse(until) - Date.parse(from) > 42 * 86_400_000)) {
    return NextResponse.json({ error: 'El intervalo no es válido.' }, { status: 400 });
  }
  if (search.length > 254 || reservationId && !docId.safeParse(reservationId).success ||
      cursorParam && (!cursorMatch || !docId.safeParse(cursorMatch[2]).success) || communication && !reservationId) {
    return NextResponse.json({ error: 'La búsqueda o la página no son válidas.' }, { status: 400 });
  }

  try {
    const sendingAvailable = isResendConfigured();
    const emailAddress = !reservationId && search.includes('@');
    const reservations = db.collection('reservas');
    const reservation = reservationId ? await reservations.doc(reservationId).get()
      : search && !emailAddress ? (await reservations.where('reservationCode', '==', search).limit(1).get()).docs[0] ?? null
      : null;
    if (communication) {
      if (!reservation?.exists) return NextResponse.json({ error: 'No encontramos la reserva.' }, { status: 404 });
      return NextResponse.json(await readReservationCommunication(db, reservation, sendingAvailable), {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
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
    const [{ docs, nextCursor }, reservationJobs] = await Promise.all([
      field ? rangePage(scope, cursor, field, from, until) : emailPage(scope, view, cursor, cursorMatch?.[1] === 'id', !!(reservation || emailAddress)),
      reservation ? scope.select('status').get() : null,
    ]);
    const summaries = await reservationSummaries(db, docs, reservation);
    const codes = new Map([...summaries].map(([id, data]) => [id, data.code]));
    const pageJobs = docs.map(doc => {
      const job = readJob(doc, codes);
      return { ...job, passenger: summaries.get(job.reservationId || '')?.passenger };
    });
    await readEmailReceipts(db, pageJobs);
    const info: DocumentData | undefined = reservation?.data();
    return privateJson({
      jobs: pageJobs, nextCursor, sendingAvailable,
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
  let actor: Awaited<ReturnType<typeof requireAdminToken>>;
  try { actor = await requireAdminToken(request); } catch {
    return NextResponse.json({ error: 'Necesitás iniciar sesión como administrador.' }, { status: 401 });
  }
  if (!adminDb) return NextResponse.json({ error: 'El servicio de correo no está disponible.' }, { status: 503 });
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Seleccioná los correos para completar la acción.' }, { status: 400 });
  const input = parsed.data;
  const audit = auditActor(request, actor);
  try {
    if (input.action === 'cancel') {
      return NextResponse.json(await cancelQueuedEmails(adminDb, input.jobIds, actor.email || 'admin', audit));
    }
    if (input.action === 'retry') {
      if (!isResendConfigured()) return NextResponse.json({ error: 'Resend no está configurado.' }, { status: 503 });
      const result = await retryFailedEmail(adminDb, input.jobId, audit);
      if (result === 'missing') return NextResponse.json({ error: 'No encontramos ese correo.' }, { status: 404 });
      if (result !== 'queued') return NextResponse.json({ error: 'Solo se pueden reintentar correos con un problema de envío.' }, { status: 409 });
    }
    const result = await sendEmailJobNow(input.jobId, { actor: audit });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json('deferred' in result ? { ok: true, deferred: true } : { ok: true, sent: true });
  } catch (error) {
    console.error('[emails] No se pudo completar la acción', error);
    return NextResponse.json({ error: 'No se pudo completar la acción. Actualizá la lista y verificá el estado del correo.' }, { status: 500 });
  }
}
