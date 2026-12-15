import type { Firestore } from 'firebase-admin/firestore';
import { reviewEmails } from '@/lib/sales/email-review';
import { prepareReservationOperations } from './lifecycle';

export async function reconcileRecentEmails(db: Firestore) {
  const ref = db.collection('systemJobs').doc('email-review');
  const state = await ref.get();
  const now = Date.now();
  if (state.get('nextCheck') > now) return;
  const page = await reviewEmails(db, state.get('cursor') ?? null, true, now);
  const missing = page.rows.filter(row => row.repair);
  // Keep recovery bounded and leave old/ambiguous reservations for manual review.
  const batch = missing.slice(0, 5);
  await Promise.all(batch.map(({ id }) => prepareReservationOperations(id, true, 'repair')));
  await ref.set({ cursor: page.cursor, checkedAt: now, scanned: page.scanned, findings: page.rows.length,
    nextCheck: page.cursor || missing.length > batch.length ? 0 : now + 15 * 60_000 });
}
