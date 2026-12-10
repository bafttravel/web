import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardAdmin } from '@/lib/vendor-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { appendAuditEvent, auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';

const schema = z.object({
  reservationIds: z.array(z.string().regex(/^[\w-]{1,128}$/)).min(1).max(200),
});

export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 });
  }
  const { db } = guard;
  const refs = [...new Set(parsed.data.reservationIds)].map((id) => db.collection('reservas').doc(id));
  try {
    await db.runTransaction(async (tx) => {
      const snapshots = await tx.getAll(...refs);
      const now = Timestamp.now();
      for (const reservation of snapshots) {
        const data = reservation.data();
        const referred = data?.referredBy;
        if (!referred || referred.payoutStatus === 'paid') continue;
        tx.update(reservation.ref, {
          'referredBy.payoutStatus': 'paid',
          'referredBy.payoutAt': now,
          updatedAt: now,
        });
        appendAuditEvent(db, tx, auditActor(request, guard.user), {
          module: 'commissions', action: 'payment', recordId: reservation.id, label: data?.reservationCode || reservation.id,
          before: { status: referred.payoutStatus }, after: { status: 'paid', vendorId: referred.vendorId, amount: referred.commissionAmount },
        });
      }
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'No se pudo actualizar' }, { status: 500 });
  }
}
