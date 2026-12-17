import { FieldPath, FieldValue, Timestamp, type DocumentReference, type Firestore, type QuerySnapshot } from 'firebase-admin/firestore';
import { canCompleteService, SERVICE_COMPLETION_JOB_ID, serviceCompletionDateBounds, serviceCompletionDueAt } from '../reservas/service-completion.ts';
import { canCancelEmailJob } from '../sales/email-jobs.ts';
import { computeVentaFinance } from '../sales/finance.ts';
import { reservationPaymentsAt } from '../sales/reservation-payments-server.ts';
import type { PackageOperations } from './types';
import type { AuditActor } from '@/lib/admin/audit';
import { appendAuditEvent } from '../admin/audit-server.ts';

type ServiceReservation = Parameters<typeof serviceCompletionDueAt>[0] & {
  packageId?: string;
  experienceId?: string;
  amountTotal?: number;
  currency?: string;
  mercadoPagoStatus?: string;
  wetravelStatus?: string;
  emailDelivery?: { customerVoucher?: { jobId?: string | null } };
};

type DateBounds = ReturnType<typeof serviceCompletionDateBounds>;
type Cursor = { id: string; date?: string };
type Progress = { cursor: Cursor | null; bounds: DateBounds | null; nextRunMs: number };
const systemActor: AuditActor = { role: 'system', uid: SERVICE_COMPLETION_JOB_ID, email: null, ip: null, browser: null };

// Some older sales still say pending after payment in full.
// Only normalize them when the actual movements prove payment, never on a paidAt fallback.
export function canReviewService(reservation: ServiceReservation) {
  if (reservation.status !== 'pending') return canCompleteService(reservation);
  return Number.isSafeInteger(reservation.amountTotal) && Number(reservation.amountTotal) > 0 &&
    !['refunded', 'charged_back', 'cancelled', 'in_mediation'].includes(reservation.mercadoPagoStatus ?? '') &&
    !['refunded', 'disputed'].includes(reservation.wetravelStatus ?? '') &&
    canCompleteService({ ...reservation, status: 'reserved' });
}

export function serviceForCompletion(reservation: ServiceReservation, payments?: QuerySnapshot | null) {
  if (!canReviewService(reservation)) return null;
  if (reservation.status !== 'pending') return reservation;
  if (!payments?.docs.length) return null;
  const finance = computeVentaFinance(reservation as Parameters<typeof computeVentaFinance>[0],
    payments.docs.map(doc => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
  if (!Number.isSafeInteger(finance.billedTotal) || !Number.isSafeInteger(finance.totalPaid) ||
      finance.billedTotal <= 0 || finance.totalPaid < finance.billedTotal) return null;
  return { ...reservation, status: 'reserved' };
}

function packageOperationsRef(db: Firestore, reservation: ServiceReservation) {
  const id = reservation.packageId || reservation.experienceId;
  return typeof id === 'string' && id && !id.includes('/') ? db.collection('packageOperations').doc(id) : null;
}

async function completeService(db: Firestore, ref: DocumentReference, nowMs: number, actor: AuditActor) {
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const current = snapshot.data() as ServiceReservation | undefined;
    if (!current || !canReviewService(current)) return false;
    const pending = current.status === 'pending';
    const service = serviceForCompletion(current, pending ? await tx.get(ref.collection('payments')) : null);
    if (!service) return false;
    const packageRef = packageOperationsRef(db, current);
    const packageOps = packageRef ? (await tx.get(packageRef)).data() as PackageOperations | undefined : undefined;
    const dueAtMs = serviceCompletionDueAt(service, packageOps);
    if (dueAtMs === null || dueAtMs > nowMs) return false;

    const jobId = current.emailDelivery?.customerVoucher?.jobId;
    const jobRef = jobId && !jobId.includes('/') ? db.collection('emailJobs').doc(jobId) : null;
    const job = jobRef ? await tx.get(jobRef) : null;
    const cancelVoucher = !!jobRef && job?.get('reservationId') === ref.id && canCancelEmailJob(job.get('status'));
    const now = Timestamp.fromMillis(nowMs);
    const automatic = actor.role === 'system';
    const note = (automatic ? 'Servicio realizado automáticamente' : 'Servicio realizado por verificación de pendientes') +
      (pending ? '. Reserva pendiente regularizada por cobro total acreditado.' : '');
    tx.update(ref, {
      ...(pending && { status: service.status }),
      serviceExecutedAt: now,
      // serviceExecutedAt is sufficient for legacy records. Never assign today's providers or rates to them.
      ...(current.operations ? { 'operations.serviceExecuted': true } : {}),
      updatedAt: now,
      statusHistory: FieldValue.arrayUnion({ status: service.status, event: 'service_executed', actor: automatic ? 'system' : 'admin', note, createdAt: now }),
      ...(cancelVoucher ? {
        'emailDelivery.customerVoucher.status': 'cancelled',
        'emailDelivery.customerVoucher.error': note,
        voucherScheduledAt: null,
      } : {}),
    });
    if (cancelVoucher && jobRef) {
      tx.update(jobRef, { status: 'cancelled', lastError: note, cancelledAt: now, updatedAt: now, nextAttemptAt: null });
    }
    appendAuditEvent(db, tx, actor, {
      module: 'reservations', action: 'update', recordId: ref.id, label: String(snapshot.get('reservationCode') || ref.id),
      before: { status: current.status, serviceExecuted: false },
      after: { status: service.status, serviceExecuted: true, serviceExecutedAt: now, note },
    });
    return true;
  });
}

export async function applyDueServices(db: Firestore, ids: string[], actor: AuditActor, nowMs = Date.now()) {
  let completed = 0;
  let failed = 0;
  for (let start = 0; start < ids.length; start += 10) {
    const results = await Promise.allSettled(ids.slice(start, start + 10).map(id =>
      completeService(db, db.collection('reservas').doc(id), nowMs, actor)));
    for (const result of results) {
      if (result.status === 'rejected') {
        failed++;
        console.error('[servicios-realizados] No se pudo actualizar una reserva', result.reason);
      } else if (result.value) completed++;
    }
  }
  return { completed, failed, skipped: ids.length - completed - failed };
}

// The historical/manual scan uses document IDs so even records without a date can be reported.
export async function reviewServicePage(db: Firestore, cursor: Cursor | null, bounds: DateBounds | null, nowMs = Date.now(), size = 100) {
  const reservations = db.collection('reservas');
  let query = bounds
    ? reservations.where('date', '>=', bounds.firstDate).where('date', '<=', bounds.lastDate)
        .orderBy('date').orderBy(FieldPath.documentId())
    : reservations.orderBy(FieldPath.documentId());
  if (cursor) query = bounds ? query.startAfter(cursor.date, cursor.id) : query.startAfter(cursor.id);
  const page = await query.select('date', 'status', 'createdByAdmin', 'statusHistory', 'serviceExecutedAt',
    'operations.serviceExecuted', 'operations.pickupTime', 'pickupPointTime', 'cancelledByOperator', 'packageId',
    'experienceId', 'departureTime', 'serviceStartTime', 'timeZone', 'timezone', 'paymentMethod',
    'amountTotal', 'currency', 'mercadoPagoStatus', 'wetravelStatus').limit(size).get();
  const pending: { id: string; reservation: ServiceReservation }[] = [];
  for (let start = 0; start < page.docs.length; start += 10) {
    const batch = await Promise.all(page.docs.slice(start, start + 10).map(async doc => {
      const row = doc.data() as ServiceReservation;
      if (!canReviewService(row)) return null;
      const reservation = row.status === 'pending' ? serviceForCompletion(row, await reservationPaymentsAt(doc)) : row;
      return reservation && { id: doc.id, reservation };
    }));
    for (const item of batch) if (item) pending.push(item);
  }
  const refs = new Map<string, DocumentReference>();
  for (const { reservation } of pending) {
    const ref = packageOperationsRef(db, reservation);
    if (ref) refs.set(ref.id, ref);
  }
  const snapshots = refs.size ? await db.getAll(...refs.values(), { fieldMask: ['serviceStartTime', 'serviceCompletionDelayHours'] }) : [];
  const settings = new Map(snapshots.map(doc => [doc.id, doc.data() as PackageOperations | undefined]));
  const ids: string[] = [];
  let invalid = 0;
  let upcoming = 0;
  for (const { id, reservation } of pending) {
    const due = serviceCompletionDueAt(reservation, settings.get(reservation.packageId || reservation.experienceId || ''));
    if (due === null) invalid++;
    else if (due > nowMs) upcoming++;
    else ids.push(id);
  }
  const last = page.docs.at(-1);
  const next: Cursor | null = last && page.size === size ? { id: last.id, ...(bounds && { date: last.get('date') }) } : null;
  return { ids, scanned: page.size, upcoming, invalid, cursor: next };
}

async function sweepServices(db: Firestore, historical: boolean, nowMs: number, deadline: number) {
  // Independent checkpoints prevent a large backlog from delaying today's departures.
  const ref = db.collection('systemJobs').doc(`${SERVICE_COMPLETION_JOB_ID}-${historical ? 'history' : 'recent'}`);
  const snapshot = await ref.get();
  const state = snapshot.data() as Progress | undefined;
  if (state && state.nextRunMs > nowMs) return { completed: 0, failed: 0, scanned: 0, hasMore: false };
  const bounds = historical ? null : state?.bounds ?? serviceCompletionDateBounds(nowMs);
  let cursor = state?.cursor ?? null;
  let scanned = 0;
  let completed = 0;
  let failed = 0;
  let version = snapshot.updateTime;
  do {
    const page = await reviewServicePage(db, cursor, bounds, nowMs, 40);
    const result = await applyDueServices(db, page.ids, systemActor, nowMs);
    completed += result.completed;
    failed += result.failed;
    scanned += page.scanned;
    cursor = page.cursor;
    const next: Progress = {
      cursor, bounds: cursor ? bounds : null,
      nextRunMs: cursor || failed ? 0 : nowMs + (historical ? 86_400_000 : 60_000),
    };
    // Never overwrite another worker's checkpoint. Each write rechecks eligibility in its own transaction.
    const saved = version ? await ref.update({ ...next }, { lastUpdateTime: version }) : await ref.create(next);
    version = saved.writeTime;
  } while (cursor && Date.now() < deadline);
  return { completed, failed, scanned, hasMore: !!cursor };
}

export async function completeDueServices(db: Firestore) {
  const now = Date.now();
  const recent = await sweepServices(db, false, now, now + 15_000);
  const history = await sweepServices(db, true, now, now + 35_000);
  return {
    completed: recent.completed + history.completed, failed: recent.failed + history.failed,
    hasMore: recent.hasMore || history.hasMore, recent, history,
  };
}
