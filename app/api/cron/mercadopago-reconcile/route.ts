import { NextResponse } from 'next/server';
import { POST as processPayment } from '@/app/api/mercadopago/webhook/route';
import { adminDb } from '@/lib/firebaseAdmin';
import { mercadopagoEnabled } from '@/lib/mercadopago';
import { reconcileCheckoutPayments } from '@/lib/sales/reconcile-payments-server';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }
  if (!adminDb) return NextResponse.json({ error: 'Firestore no disponible.' }, { status: 503 });
  if (!mercadopagoEnabled) return NextResponse.json({ ok: true, disabled: true });
  const result = await reconcileCheckoutPayments(adminDb, 'mercadopago', async (intentId, paymentId) => {
    const response = await processPayment(new Request(new URL('/api/mercadopago/webhook', request.url), {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'x-checkout-intent': intentId },
      body: JSON.stringify({ id: paymentId, type: 'payment', action: 'payment.updated', data: { id: paymentId } }),
    }));
    if (response.status >= 500) throw new Error('No se pudo procesar el pago en Mercado Pago');
    return response.ok && (await response.json()).processed === true;
  });
  return NextResponse.json({ ok: !result.errors, ...result }, { status: result.errors ? 502 : 200 });
}
