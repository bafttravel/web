import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminToken } from '@/lib/adminAuth';
import { adminDb } from '@/lib/firebaseAdmin';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import type { PaymentReview } from '@/lib/sales/payment-reconciliation';

export const runtime = 'nodejs';

const id = z.string().min(1).max(1500).regex(/^[^/]+$/).refine((value) => value !== '.' && value !== '..');
const body = z.object({ id, revision: z.string().regex(/^[a-f0-9]{64}$/) });
const pageSize = 12;

export async function GET(request: Request) {
  try { await requireAdminToken(request); } catch { return NextResponse.json({ error: 'Acceso denegado' }, { status: 401 }); }
  if (!adminDb) return NextResponse.json({ error: 'Firestore no disponible' }, { status: 503 });
  const cursor = new URL(request.url).searchParams.get('cursor');
  if (cursor !== null && !id.safeParse(cursor).success) return NextResponse.json({ error: 'Página inválida' }, { status: 400 });
  const query = adminDb.collection('paymentReconciliationReviews').where('status', '==', 'open').orderBy(FieldPath.documentId());
  const snapshot = await (cursor ? query.startAfter(cursor) : query).limit(pageSize + 1).get();
  const docs = snapshot.docs.slice(0, pageSize);
  const reviews = docs.map((doc) => {
    const { provider, reason, payment, expectedAmount, expectedCurrency, reservationId, orderId, updatedAt, fingerprint } = doc.data();
    return serializeFirestoreData<PaymentReview>({ id: doc.id, revision: fingerprint, provider, reason, payment,
      expectedAmount, expectedCurrency, reservationId, orderId, updatedAt });
  });
  return NextResponse.json({ reviews, next: snapshot.size > pageSize ? docs.at(-1)!.id : null }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(request: Request) {
  let admin;
  try { admin = await requireAdminToken(request); } catch { return NextResponse.json({ error: 'Acceso denegado' }, { status: 401 }); }
  if (!adminDb) return NextResponse.json({ error: 'Firestore no disponible' }, { status: 503 });
  const action = body.safeParse(await request.json().catch(() => null));
  if (!action.success) return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
  const db = adminDb;
  const review = db.collection('paymentReconciliationReviews').doc(action.data.id);
  const acknowledged = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(review);
    if (snapshot.get('status') !== 'open' || snapshot.get('fingerprint') !== action.data.revision) return false;
    tx.update(review, { status: 'acknowledged', reviewedBy: String(admin.localId ?? admin.email), reviewedAt: Timestamp.now() });
    appendAuditEvent(db, tx, auditActor(request, admin), {
      module: 'payments', action: 'update', recordId: review.id, label: 'Conciliación de pago',
      before: { status: 'open' }, after: { status: 'acknowledged', reservationId: snapshot.get('reservationId') ?? null },
    });
    return true;
  });
  return acknowledged ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'El caso cambió. Actualizá la bandeja.' }, { status: 409 });
}
