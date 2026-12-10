import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebaseAdmin';
import { getFromEmail } from '@/lib/resend';
import { emailReceiptCollection, isNewerEmailReceipt, readSignedResendReceipt, type EmailReceipt } from '@/lib/sales/email-receipts';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret || !adminDb) return NextResponse.json({ error: 'Webhook no disponible.' }, { status: 503 });
  const parsed = readSignedResendReceipt(await request.text(), request.headers, secret);
  if (parsed.error === 'signature') {
    return NextResponse.json({ error: 'Firma inválida.' }, { status: 401 });
  }
  if (parsed.error === 'payload') {
    return NextResponse.json({ error: 'Evento inválido.' }, { status: 400 });
  }
  const event = parsed.event;
  if (!event) return NextResponse.json({ ok: true });

  try {
    const db = adminDb;
    const sender = (event.from.match(/<([^<>]+)>\s*$/)?.[1] ?? event.from).trim().toLowerCase();
    if (sender !== getFromEmail(false).toLowerCase()) {
      const jobs = await db.collection('emailJobs').where('providerMessageId', '==', event.id).limit(1).select().get();
      if (jobs.empty) return NextResponse.json({ ok: true });
    }
    // Keep provider events by message ID so even a callback arriving before the send is recorded can be joined later.
    const ref = db.collection(emailReceiptCollection).doc(event.id);
    const actor = auditActor(request, { uid: 'resend' }, 'system');
    await db.runTransaction(async (tx) => {
      const previous = (await tx.get(ref)).data() as EmailReceipt | undefined;
      if (!isNewerEmailReceipt(previous, event.receipt)) return;
      tx.set(ref, event.receipt);
      appendAuditEvent(db, tx, actor, {
        module: 'emails', action: 'update', recordId: event.id, label: `Entrega de correo · ${event.id}`,
        before: previous, after: event.receipt,
      });
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[resend] No se pudo registrar el resultado de entrega', error);
    return NextResponse.json({ error: 'No se pudo registrar el evento.' }, { status: 500 });
  }
}
