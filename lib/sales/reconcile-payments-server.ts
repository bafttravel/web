import { createHash, randomUUID } from 'node:crypto';
import { FieldPath, Timestamp, type DocumentSnapshot, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { getPayment, searchPayments } from '@/lib/mercadopago';
import { getWeTravelCheckoutBookings } from '@/lib/wetravel';
import { finalizeWeTravelPaidCheckout } from '@/lib/wetravel-finalize';
import {
  completedCheckoutStatuses, decideMercadoPagoReconciliation, decideWeTravelReconciliation, mercadoPagoEvidence,
  pendingCheckoutStatuses, type CheckoutEvidence, type Gateway,
  type GatewayPayment, type ReconciliationReason,
} from './payment-reconciliation';

type ApplyMercadoPago = (intentId: string, paymentId: string) => Promise<boolean>;
const timeoutMs = 8_000;
const leaseMs = 150_000;

async function recordReview(db: Firestore, snapshot: DocumentSnapshot, provider: Gateway, reason: ReconciliationReason, payment: GatewayPayment | null) {
  const checkout = snapshot.data() as CheckoutEvidence;
  const review = db.collection('paymentReconciliationReviews').doc(snapshot.id);
  const fingerprint = createHash('sha256').update(JSON.stringify([provider, reason, payment?.id, payment?.status, payment?.amount,
    payment?.refunded, payment?.currency, payment?.reference, checkout.amountTotal, checkout.currency, checkout.externalReference])).digest('hex');
  return db.runTransaction(async (tx) => {
    const [current, previous] = await tx.getAll(snapshot.ref, review);
    if (!current.updateTime?.isEqual(snapshot.updateTime!) || previous.get('fingerprint') === fingerprint) return false;
    tx.set(review, {
      provider, reason, payment, fingerprint, status: 'open', updatedAt: Timestamp.now(),
      expectedAmount: typeof checkout.amountTotal === 'number' ? checkout.amountTotal : null,
      expectedCurrency: String(checkout.currency ?? '').toUpperCase(), orderId: checkout.orderId || null,
      reservationId: checkout.reservationId || (provider === 'mercadopago' && checkout.mercadoPagoPaymentId && !checkout.orderId
        ? `mp_${checkout.mercadoPagoPaymentId}` : null),
    });
    return true;
  });
}

async function closeReview(db: Firestore, intentId: string) {
  const ref = db.collection('paymentReconciliationReviews').doc(intentId);
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.get('status') === 'open' && current.get('reason') !== 'reversal') {
      tx.update(ref, { status: 'resolved', updatedAt: Timestamp.now() });
    }
  });
}

async function inspectCheckout(db: Firestore, provider: Gateway, snapshot: QueryDocumentSnapshot, applyMercadoPago?: ApplyMercadoPago) {
  const checkout = snapshot.data() as CheckoutEvidence;
  let decision;
  let buyer: { email?: string; full_name?: string } | null = null;
  if (provider === 'mercadopago') {
    const reference = String(checkout.externalReference ?? '');
    if (!reference) return 'skipped';
    const response = await searchPayments(reference, { limit: 20, timeoutMs });
    const evidence = response.results?.map(mercadoPagoEvidence) ?? [];
    const truncated = (response.paging?.total ?? 0) > evidence.length;
    // Search indexes can lag or omit a settled payment; verify it directly before raising an alert.
    const savedId = String(checkout.mercadoPagoPaymentId ?? '');
    if (!truncated && savedId && !evidence.some(({ id }) => id === savedId)) {
      try {
        evidence.push(mercadoPagoEvidence(await getPayment(savedId, timeoutMs)));
      } catch (error) {
        if (Number((error as { status?: unknown }).status) !== 404) throw error;
        return (await recordReview(db, snapshot, provider, 'missingEvidence', null)) ? 'opened' : 'skipped';
      }
    }
    decision = decideMercadoPagoReconciliation(checkout, evidence, truncated);
  } else {
    const linkId = String(checkout.wetravelPaymentLinkId ?? '');
    if (!linkId) return 'skipped';
    const bookings = await getWeTravelCheckoutBookings(linkId);
    if (!bookings) return (await recordReview(db, snapshot, provider, 'missingEvidence', null)) ? 'opened' : 'skipped';
    buyer = bookings.multiple ? null : bookings.buyer;
    decision = decideWeTravelReconciliation(checkout, bookings.multiple ? [] : bookings.orders, bookings.multiple);
  }
  if (decision.action === 'skip') return 'skipped';
  if (decision.action === 'review') return (await recordReview(db, snapshot, provider, decision.reason, decision.payment)) ? 'opened' : 'skipped';
  if (process.env.PAYMENT_RECONCILIATION_OBSERVE_ONLY === '1') return 'verified';
  let applied = false;
  if (provider === 'mercadopago' && applyMercadoPago) {
    applied = await applyMercadoPago(snapshot.id, decision.payment.id);
  } else if (provider === 'wetravel') {
    if (!snapshot.get('customerEmail') && !buyer?.email) {
      return (await recordReview(db, snapshot, provider, 'missingEvidence', decision.payment)) ? 'opened' : 'skipped';
    }
    await finalizeWeTravelPaidCheckout({
      intentId: snapshot.id, intentData: snapshot.data(), event: {
        eventId: `reconcile-booking-${decision.payment.id}`, eventType: 'booking.reconciled', status: 'paid',
        amountMinor: decision.payment.amount, currency: decision.payment.currency.toLowerCase(),
        externalId: decision.payment.reference, paymentId: '', bookingId: decision.payment.id,
        paymentLinkId: String(checkout.wetravelPaymentLinkId), customerEmail: String(buyer?.email ?? ''),
        customerName: String(buyer?.full_name ?? ''), raw: null,
      },
    });
    applied = true;
  }
  if (applied) {
    await closeReview(db, snapshot.id);
    return 'applied';
  }
  return (await recordReview(db, snapshot, provider, 'notApplied', decision.payment)) ? 'opened' : 'skipped';
}

async function readLane(db: Firestore, provider: Gateway, statuses: string[], limit: number, cursor: unknown) {
  const ordered = db.collection('checkoutIntents').where('provider', '==', provider).orderBy(FieldPath.documentId());
  const page = (query: typeof ordered) => (typeof cursor === 'string' && cursor ? query.startAfter(cursor) : query).limit(limit).get();
  try {
    const snapshot = await page(ordered.where('status', 'in', statuses));
    return { docs: snapshot.docs, next: snapshot.size === limit ? snapshot.docs.at(-1)!.id : null };
  } catch (error) {
    if ((error as { code?: number }).code !== 9) throw error;
    const snapshot = await page(ordered);
    return { docs: snapshot.docs.filter((doc) => statuses.includes(doc.get('status'))),
      next: snapshot.size === limit ? snapshot.docs.at(-1)!.id : null };
  }
}

export async function reconcileCheckoutPayments(db: Firestore, provider: Gateway, applyMercadoPago?: ApplyMercadoPago) {
  const stateRef = db.collection('systemJobs').doc(`payment-reconciliation-${provider}`);
  const runId = randomUUID();
  const previous = await db.runTransaction(async (tx) => {
    const state = await tx.get(stateRef);
    const leaseUntil = state.get('leaseUntil') as Timestamp | undefined;
    if (leaseUntil && leaseUntil.toMillis() > Date.now()) return null;
    tx.set(stateRef, { runId, leaseUntil: Timestamp.fromMillis(Date.now() + leaseMs) }, { merge: true });
    return { pending: state.get('pendingCursor'), completed: state.get('completedCursor') };
  });
  if (!previous) return { busy: true, inspected: 0, applied: 0, opened: 0, verified: 0, skipped: 0, errors: 0 };

  const stats = { busy: false, inspected: 0, applied: 0, opened: 0, verified: 0, skipped: 0, errors: 0 };
  const progress: Record<string, string | null> = {};
  const startedAt = Date.now();
  try {
    const [pending, completed] = await Promise.all([
      readLane(db, provider, pendingCheckoutStatuses, 16, previous.pending),
      readLane(db, provider, completedCheckoutStatuses, 4, previous.completed),
    ]);
    // Run the small settled-payment lane first so reversals are still checked if checkout recovery is slow.
    for (const [field, lane] of [['completedCursor', completed], ['pendingCursor', pending]] as const) {
      let inspected = 0;
      while (inspected < lane.docs.length && Date.now() - startedAt < 75_000) {
        const batch = lane.docs.slice(inspected, inspected + 4);
        const results = await Promise.allSettled(batch.map((doc) => inspectCheckout(db, provider, doc, applyMercadoPago)));
        inspected += batch.length;
        stats.inspected += batch.length;
        progress[field] = batch.at(-1)!.id;
        for (const result of results) {
          if (result.status === 'fulfilled') stats[result.value]++;
          else {
            stats.errors++;
            console.error('[Reconciliación]', provider, result.reason instanceof Error ? result.reason.message : 'Error de pasarela');
          }
        }
      }
      if (inspected === lane.docs.length) progress[field] = lane.next;
    }
    return stats;
  } finally {
    await db.runTransaction(async (tx) => {
      const state = await tx.get(stateRef);
      if (state.get('runId') === runId) tx.update(stateRef, { ...progress, leaseUntil: null, lastRunAt: Timestamp.now(), lastRun: stats });
    });
  }
}
