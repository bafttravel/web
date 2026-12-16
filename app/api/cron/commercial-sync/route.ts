import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebaseAdmin';
import { runCommercialSync, scheduleHistory } from '@/lib/operations/commercial-sync-server';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  if (!adminDb) return NextResponse.json({ error: 'Firebase Admin no está configurado' }, { status: 503 });
  try {
    await scheduleHistory(adminDb);
    return NextResponse.json({ ok: true, ...await runCommercialSync(adminDb) });
  } catch (error) {
    console.error('[sincronización comercial] No se pudo completar el lote', error);
    return NextResponse.json({ error: 'Quedaron ventas pendientes de sincronización' }, { status: 503 });
  }
}

export const GET = POST;
