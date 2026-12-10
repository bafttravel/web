import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { hotelPaymentBatchSchema } from '@/lib/operations/payment-schemas';
import { recordSettlementBatch, SettlementConflict } from '@/lib/operations/settlement-batch-server';
import { auditActor } from '@/lib/admin/audit-server';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = hotelPaymentBatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Revisá las reservas, los importes, la fecha y el medio del movimiento.' }, { status: 400 });
  const { counterpartyId, items, ...input } = parsed.data;
  if (Date.parse(input.occurredAt) > Date.now() + 60000) {
    return NextResponse.json({ error: 'No se pueden registrar movimientos futuros.' }, { status: 400 });
  }

  try {
    const user = await guard.auth.verifyIdToken((request.headers.get('authorization') ?? '').slice(7));
    await recordSettlementBatch(guard.db, user.email ?? user.uid, {
      ...input, items: items.map((item) => ({ ...item, counterpartyId })),
    }, parsed.data, auditActor(request, guard.user));
    return NextResponse.json({ id: input.requestId, count: items.length });
  } catch (error) {
    if (error instanceof SettlementConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[pagos-hoteles]', error);
    return NextResponse.json({ error: 'No se pudo confirmar el registro. Reintentá con la misma selección o actualizá los saldos.' }, { status: 500 });
  }
}
