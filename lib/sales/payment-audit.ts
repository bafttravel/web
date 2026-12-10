import { createHash } from 'node:crypto';
import { adminDb } from '@/lib/firebaseAdmin';
import { appendAuditEvent, auditActor, auditCollection } from '@/lib/admin/audit-server';
import type { AuditActor, AuditEventInput } from '@/lib/admin/audit';

type GatewayReservation = { id: string; code: string };

// Legacy checkout transactions read the live document first. If it is missing,
// use Admin to check the private archive before any attempt to recreate it.
export async function findGatewayReservationArchive(reservationId: string) {
  return adminDb?.collection('reservationDeletionArchives').doc(reservationId).get();
}

export async function auditGatewayPayment(provider: 'mercadopago' | 'wetravel', input: {
  paymentId: string; status: string; amount: number | null; currency: string; code?: string;
  reservationId?: string; orderId?: string; newReservations?: GatewayReservation[];
}, request?: Request) {
  const db = adminDb;
  if (!db || !input.paymentId) return;
  const key = createHash('sha256').update(`${provider}:${input.paymentId}:${input.status}`).digest('hex');
  const marker = db.collection(auditCollection).doc(key);
  const actor: AuditActor = request ? auditActor(request, { uid: provider }, 'system')
    : { role: 'system', uid: provider, email: null, ip: null, browser: null };
  const { newReservations = [], ...after } = input;
  const movement: AuditEventInput = {
    module: 'payments',
    action: ['approved', 'paid'].includes(input.status) ? 'payment' : ['refunded', 'charged_back'].includes(input.status) ? 'reversal' : 'update',
    recordId: input.paymentId, label: input.code || input.orderId || input.reservationId || input.paymentId, after: { ...after, provider },
  };
  try {
    await db.runTransaction(async (tx) => {
      if ((await tx.get(marker)).exists) return;
      appendAuditEvent(db, tx, actor, movement, key);
      for (const { id, code } of newReservations) appendAuditEvent(db, tx, actor, {
        module: 'reservations', action: 'create', recordId: id,
        label: code || id,
        after: { provider, paymentId: input.paymentId, orderId: input.orderId },
      });
    });
  } catch (error) {
    console.error('[auditoria] No se pudo registrar el pago de la integración', provider, input.paymentId, error);
  }
}
