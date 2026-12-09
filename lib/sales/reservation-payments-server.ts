import type { DocumentSnapshot } from 'firebase-admin/firestore';

/** Read movements at the same instant as the reservation, including during a concurrent edit. */
export function reservationPaymentsAt(snapshot: DocumentSnapshot) {
  return snapshot.ref.firestore.runTransaction(
    (transaction) => transaction.get(snapshot.ref.collection('payments')),
    { readOnly: true, readTime: snapshot.readTime },
  );
}

/** Older direct Mercado Pago checkouts saved the agreed uniform rate only on the checkout. */
export async function legacyBaseUnitAmountAt(snapshot: DocumentSnapshot) {
  const reservation = snapshot.data();
  if (!reservation || reservation.paymentMethod !== 'mercadopago' || reservation.orderId || reservation.pricingMode ||
      reservation.unitAmountAdults != null || reservation.unitAmountMinors != null ||
      !Number.isSafeInteger(reservation.people) || reservation.people <= 1 ||
      !Number.isSafeInteger(reservation.baseSubtotalAmount) || !reservation.externalReference) return null;

  const id = reservation.checkoutIntentId;
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return null;
  const db = snapshot.ref.firestore;
  try {
    const intent = await db.runTransaction(
      (transaction) => transaction.get(db.collection('checkoutIntents').doc(id)),
      { readOnly: true, readTime: snapshot.readTime },
    );
    const checkout = intent.data();
    if (!checkout || checkout.provider !== 'mercadopago' || checkout.cartId || checkout.items?.length ||
        checkout.pricingMode || checkout.unitAmountAdults != null || checkout.unitAmountMinors != null ||
        checkout.externalReference !== reservation.externalReference ||
        (checkout.packageId || checkout.experienceId) !== (reservation.packageId || reservation.experienceId) ||
        checkout.date !== reservation.date || checkout.people !== reservation.people ||
        checkout.baseSubtotalAmount !== reservation.baseSubtotalAmount ||
        typeof checkout.currency !== 'string' || checkout.currency.toUpperCase() !== String(reservation.currency).toUpperCase()) return null;
    const unit = checkout.unitPrice;
    return typeof unit === 'number' && Number.isSafeInteger(unit) && unit > 0 &&
      unit * reservation.people === reservation.baseSubtotalAmount ? unit : null;
  } catch (error) {
    console.warn('[reservas] No se pudo verificar la tarifa unitaria del checkout', error);
    return null;
  }
}
