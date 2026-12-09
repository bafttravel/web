import { NextResponse } from 'next/server';
import { verifyWeTravelSignature } from '@/lib/wetravel-webhook-signature';
import { collection, doc, getDocs, query, setDoc, Timestamp, updateDoc, where } from 'firebase/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase';
import { adminDb } from '@/lib/firebaseAdmin';
import { normalizeWeTravelEvent } from '@/lib/wetravel-events';
import { finalizeWeTravelPaidCheckout, flagWeTravelProcessingError, releaseWeTravelHold, updateWeTravelPending } from '@/lib/wetravel-finalize';

export const runtime = 'nodejs';

async function findIntent(event: ReturnType<typeof normalizeWeTravelEvent>) {
  if (event.externalId) {
    const snap = await getDocs(query(collection(db, 'checkoutIntents'), where('externalReference', '==', event.externalId)));
    if (!snap.empty) return snap.docs[0];
  }
  if (event.paymentLinkId) {
    const snap = await getDocs(query(collection(db, 'checkoutIntents'), where('wetravelPaymentLinkId', '==', event.paymentLinkId)));
    if (!snap.empty) return snap.docs[0];
  }
  return null;
}

export async function POST(request: Request) {
  const raw = await request.text();
  const secret = String(process.env.WETRAVEL_WEBHOOK_SECRET || '').trim();
  if (!secret) return NextResponse.json({ error: 'Webhook no configurado.' }, { status: 503 });
  if (!verifyWeTravelSignature(raw, request.headers, secret)) return NextResponse.json({ error: 'Firma inválida o ausente.' }, { status: 401 });
  let payload: any;
  try {
    payload = JSON.parse(raw || '{}');
  } catch {
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }

  const event = normalizeWeTravelEvent(payload);
  // Delivery identity is authenticated by Svix, not a nested buyer/participant ID.
  event.eventId = request.headers.get('svix-id')!;
  const { raw: _rawEvent, ...normalizedEvent } = event;
  const eventId = event.eventId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 150);
  const eventRef = doc(db, 'wetravelEvents', eventId);
  const existing = await getDocs(query(collection(db, 'wetravelEvents'), where('eventId', '==', event.eventId)));
  if (!existing.empty && String(existing.docs[0].data()?.processingStatus || '') === 'processed') {
    return NextResponse.json({ received: true, duplicate: true });
  }
  await setDoc(eventRef, {
    provider: 'wetravel', eventId: event.eventId, eventType: event.eventType,
    normalized: normalizedEvent, payload, processingStatus: 'received', receivedAt: Timestamp.now(),
  }, { merge: true });

  const intentSnap = await findIntent(event);
  if (!intentSnap) {
    await updateDoc(eventRef, { processingStatus: 'unmatched', processedAt: Timestamp.now(), processingMessage: 'No se encontró checkoutIntent.' });
    return NextResponse.json({ received: true, processed: false, reason: 'unmatched' }, { status: 202 });
  }
  const intentId = intentSnap.id;
  const intentData: any = intentSnap.data();

  try {
    if (['completed', 'paid'].includes(String(intentData.status || '')) && event.status !== 'refunded' && event.status !== 'disputed') {
      await updateDoc(eventRef, { processingStatus: 'ignored', processingResult: 'stale_after_completion', processedAt: Timestamp.now(), intentId });
      return NextResponse.json({ received: true, processed: false, reason: 'stale_after_completion' });
    }
    if (event.status === 'paid') {
      if (String(intentData.provider || '') !== 'wetravel') throw new Error('El intent no pertenece a WeeTravel.');
      const result = await finalizeWeTravelPaidCheckout({ intentId, intentData, event });
      await updateDoc(eventRef, { processingStatus: 'processed', processingResult: result, processedAt: Timestamp.now(), intentId });
      return NextResponse.json({ received: true, processed: true, intentId, ...result });
    }
    if (event.status === 'failed') {
      await releaseWeTravelHold(intentId, intentData, 'failed');
      await updateDoc(eventRef, { processingStatus: 'processed', processingResult: 'failed', processedAt: Timestamp.now(), intentId });
      return NextResponse.json({ received: true, processed: true, intentId, status: 'failed' });
    }
    if (event.status === 'pending') {
      await updateWeTravelPending(intentId);
      await updateDoc(eventRef, { processingStatus: 'processed', processingResult: 'pending', processedAt: Timestamp.now(), intentId });
      return NextResponse.json({ received: true, processed: true, intentId, status: 'pending' });
    }
    if (event.status === 'refunded' || event.status === 'disputed') {
      if (!adminDb) throw new Error('Firebase Admin no está configurado');
      const admin = adminDb;
      await admin.runTransaction(async (tx) => {
        const intentRef = admin.collection('checkoutIntents').doc(intentId);
        const current = (await tx.get(intentRef)).data();
        if (current?.provider !== 'wetravel' || current.wetravelStatus === event.status) return;
        const reservationId = String(current.reservationId || '').trim();
        const reservationRef = reservationId ? admin.collection('reservas').doc(reservationId) : null;
        const reservation = reservationRef ? await tx.get(reservationRef) : null;
        if (reservationRef && reservation?.exists) {
          const payments = await tx.get(reservationRef.collection('payments').where('method', '==', 'wetravel'));
          const status = event.status === 'refunded' || reservation.data()?.status === 'cancelled' ? 'cancelled' : 'pending';
          const now = new Date();
          for (const payment of payments.docs) {
            if (!payment.data().movementType || payment.data().movementType === 'payment') {
              tx.update(payment.ref, { status: event.status, updatedAt: now });
            }
          }
          tx.update(reservationRef, {
            status, wetravelStatus: event.status, updatedAt: now, financeVersion: FieldValue.increment(1),
            statusHistory: FieldValue.arrayUnion({ status, actor: 'system', note: `WeTravel informó ${event.status}.`, createdAt: now }),
          });
        }
        tx.update(intentRef, { status: 'needs_review', wetravelStatus: event.status, updatedAt: new Date() });
      });
      await updateDoc(eventRef, { processingStatus: 'processed', processingResult: event.status, processedAt: Timestamp.now(), intentId });
      return NextResponse.json({ received: true, processed: true, intentId, status: event.status });
    }
    await updateDoc(eventRef, { processingStatus: 'ignored', processingResult: 'unknown_status', processedAt: Timestamp.now(), intentId });
    return NextResponse.json({ received: true, processed: false, reason: 'unknown_status' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updateDoc(eventRef, { processingStatus: 'failed', processingMessage: message.slice(0, 500), intentId, updatedAt: Timestamp.now() });
    await flagWeTravelProcessingError(intentId, message).catch(() => {});
    return NextResponse.json({ error: 'No se pudo procesar el evento WeeTravel.', intentId }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({ status: 'ok', provider: 'wetravel' });
}
