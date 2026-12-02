import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebaseAdmin';
import { completeDueServices } from '@/lib/operations/complete-services';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  if (!adminDb) return NextResponse.json({ error: 'Firebase Admin no está configurado' }, { status: 503 });

  try {
    const result = await completeDueServices(adminDb);
    return NextResponse.json({ ok: result.failed === 0, ...result }, { status: result.failed ? 503 : 200 });
  } catch (error) {
    console.error('[servicios-realizados] No se pudo procesar la cola', error);
    return NextResponse.json({ error: 'No se pudo actualizar el estado de los servicios' }, { status: 503 });
  }
}
