import { FieldPath, FieldValue, Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { canCompleteService, SERVICE_COMPLETION_JOB_ID, serviceCompletionDateBounds, serviceCompletionDueAt } from '@/lib/reservas/service-completion';
import { canCancelEmailJob } from '@/lib/sales/email-jobs';
import { snapshotOperations } from './server';
import { EMPTY_RESERVATION_OPERATIONS, type PackageOperations } from './types';
import { appendAuditEvent } from '@/lib/admin/audit-server';

type ServiceReservation = Parameters<typeof serviceCompletionDueAt>[0] & {
  packageId?: string;
  experienceId?: string;
  emailDelivery?: { customerVoucher?: { jobId?: string | null } };
};

type Sweep = {
  lastDate: string;
  closedBefore: string;
  cursor: { date: string; id: string } | null;
  failed: boolean;
};

type Progress = {
  activeSinceMs: number;
  firstDate: string;
  sweep: Sweep | null;
};

const pageSize = 60;

function packageOperationsRef(db: Firestore, reservation: ServiceReservation) {
  const id = reservation.packageId || reservation.experienceId;
  return typeof id === 'string' && id && !id.includes('/') ? db.collection('packageOperations').doc(id) : null;
}

async function completeService(db: Firestore, ref: DocumentReference, activeSinceMs: number, nowMs: number) {
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const current = snapshot.data() as ServiceReservation | undefined;
    if (!current || !canCompleteService(current)) return false;
    const packageRef = packageOperationsRef(db, current);
    const packageOps = packageRef ? (await tx.get(packageRef)).data() as PackageOperations | undefined : undefined;
    const dueAtMs = serviceCompletionDueAt(current, packageOps, activeSinceMs);
    if (dueAtMs === null || dueAtMs > nowMs) return false;

    const jobId = current.emailDelivery?.customerVoucher?.jobId;
    const jobRef = jobId && !jobId.includes('/') ? db.collection('emailJobs').doc(jobId) : null;
    const job = jobRef ? await tx.get(jobRef) : null;
    const cancelVoucher = !!jobRef && job?.get('reservationId') === ref.id && canCancelEmailJob(job.get('status'));
    const operations = current.operations ?? await snapshotOperations({
      ...EMPTY_RESERVATION_OPERATIONS,
      channel: current.createdByAdmin ? 'front' : 'web',
    }, packageOps, { allowInactive: packageOps?.providers?.map(({ providerId }) => providerId), db, tx });

    const now = Timestamp.fromMillis(nowMs);
    const note = 'Servicio realizado automáticamente';
    tx.update(ref, {
      serviceExecutedAt: now,
      ...(current.operations ? { 'operations.serviceExecuted': true } : { operations: { ...operations, serviceExecuted: true } }),
      updatedAt: now,
      statusHistory: FieldValue.arrayUnion({ status: current.status, event: 'service_executed', actor: 'system', note, createdAt: now }),
      ...(cancelVoucher ? {
        'emailDelivery.customerVoucher.status': 'cancelled',
        'emailDelivery.customerVoucher.error': note,
        voucherScheduledAt: null,
      } : {}),
    });
    if (cancelVoucher && jobRef) {
      tx.update(jobRef, { status: 'cancelled', lastError: note, cancelledAt: now, updatedAt: now, nextAttemptAt: null });
    }
    appendAuditEvent(db, tx, { role: 'system', uid: SERVICE_COMPLETION_JOB_ID, email: null, ip: null, browser: null }, {
      module: 'reservations', action: 'update', recordId: ref.id, label: String(snapshot.get('reservationCode') || ref.id),
      before: { serviceExecuted: false }, after: { serviceExecuted: true, serviceExecutedAt: now, note },
    });
    return true;
  });
}

export async function completeDueServices(db: Firestore) {
  const nowMs = Date.now();
  const stateRef = db.collection('systemJobs').doc(SERVICE_COMPLETION_JOB_ID);
  const state = await db.runTransaction(async (tx) => {
    const stored = (await tx.get(stateRef)).data() as Progress | undefined;
    if (stored) return stored;
    const { firstDate } = serviceCompletionDateBounds(nowMs, nowMs);
    const initial: Progress = { activeSinceMs: nowMs, firstDate, sweep: null };
    tx.create(stateRef, initial);
    return initial;
  });
  const bounds = serviceCompletionDateBounds(state.activeSinceMs, nowMs);
  const packages = new Map<string, Promise<PackageOperations | undefined>>();
  let progress = state;
  let completed = 0;
  let failed = 0;
  do {
    const sweep = progress.sweep ?? { lastDate: bounds.lastDate, closedBefore: bounds.closedBefore, cursor: null, failed: false };
    let query = db.collection('reservas').where('date', '>=', progress.firstDate).where('date', '<=', sweep.lastDate)
      .orderBy('date').orderBy(FieldPath.documentId())
      .select('date', 'status', 'createdByAdmin', 'statusHistory', 'serviceExecutedAt', 'operations.serviceExecuted',
        'operations.pickupTime', 'cancelledByOperator', 'packageId', 'experienceId', 'departureTime', 'serviceStartTime',
        'timeZone', 'timezone', 'paymentMethod');
    if (sweep.cursor) query = query.startAfter(sweep.cursor.date, sweep.cursor.id);
    const page = await query.limit(pageSize).get();
    const candidates = page.docs.filter((doc) => canCompleteService(doc.data() as ServiceReservation));
    const errorsBeforePage = failed;
    for (let start = 0; start < candidates.length; start += 10) {
      const results = await Promise.allSettled(candidates.slice(start, start + 10).map(async (doc) => {
        const reservation = doc.data() as ServiceReservation;
        const packageRef = packageOperationsRef(db, reservation);
        if (packageRef && !packages.has(packageRef.id)) {
          packages.set(packageRef.id, packageRef.get().then((snap) => snap.data() as PackageOperations | undefined));
        }
        const settings = packageRef ? await packages.get(packageRef.id) : undefined;
        const dueAtMs = serviceCompletionDueAt(reservation, settings, state.activeSinceMs);
        // Re-read the reservation and its package in the write transaction to catch cancellations or edits.
        return dueAtMs !== null && dueAtMs <= nowMs && completeService(db, doc.ref, state.activeSinceMs, nowMs);
      }));
      for (const result of results) {
        if (result.status === 'rejected') {
          failed++;
          console.error('[servicios-realizados] No se pudo actualizar una reserva', result.reason);
        } else if (result.value) completed++;
      }
    }

    const sweepFailed = sweep.failed || failed > errorsBeforePage;
    const last = page.docs.at(-1);
    const next: Progress = page.size === pageSize && last
      ? { ...progress, sweep: { ...sweep, failed: sweepFailed, cursor: { date: last.get('date'), id: last.id } } }
      : {
          ...progress,
          firstDate: !sweepFailed && sweep.closedBefore > progress.firstDate ? sweep.closedBefore : progress.firstDate,
          sweep: null,
        };
    // Only advance the cursor if this page is still current. A parallel run may have processed it already.
    const advanced = await db.runTransaction(async (tx) => {
      const stored = (await tx.get(stateRef)).data() as Progress;
      if (stored.firstDate !== progress.firstDate || stored.sweep?.cursor?.id !== progress.sweep?.cursor?.id ||
          stored.sweep?.cursor?.date !== progress.sweep?.cursor?.date || stored.sweep?.lastDate !== progress.sweep?.lastDate) return false;
      tx.set(stateRef, next);
      return true;
    });
    if (!advanced) break;
    progress = next;
  } while (progress.sweep && Date.now() - nowMs < 30_000);
  return { completed, failed };
}
