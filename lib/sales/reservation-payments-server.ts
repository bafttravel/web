import type { DocumentSnapshot } from 'firebase-admin/firestore';

/** Read movements at the same instant as the reservation, including during a concurrent edit. */
export function reservationPaymentsAt(snapshot: DocumentSnapshot) {
  return snapshot.ref.firestore.runTransaction(
    (transaction) => transaction.get(snapshot.ref.collection('payments')),
    { readOnly: true, readTime: snapshot.readTime },
  );
}
