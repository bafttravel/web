import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { auditActor } from '@/lib/admin/audit-server';
import { vendorPaymentBatchSchema } from '@/lib/operations/payment-schemas';
import { recordSettlementBatch, SettlementConflict } from '@/lib/operations/settlement-batch-server';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const parsed = vendorPaymentBatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || Date.parse(parsed.data.occurredAt) > Date.now() + 60000) {
    return NextResponse.json({ error: 'Revisá la fecha, los importes y los medios de pago.' }, { status: 400 });
  }
  const input = parsed.data;
  try {
    await recordSettlementBatch(guard.db, guard.user.email ?? guard.user.uid,
      { ...input, kind: 'vendor_payment', receiptUrl: input.receiptUrl ?? '' }, input, auditActor(request, guard.user));
    return NextResponse.json({ ok: true, id: input.requestId, count: input.items.length });
  } catch (error) {
    if (error instanceof SettlementConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[pagos-vendedores]', error);
    return NextResponse.json({ error: 'No se pudo registrar el pago. Actualizá los saldos.' }, { status: 500 });
  }
}
