import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebaseAdmin';
import { adminCreationTime } from '@/lib/admin/dates';
import { isResendConfigured } from '@/lib/resend';
import { sendEmailJobNow } from '@/lib/sales/send-email-job';
import { migrateVoucherSchedule } from '@/lib/sales/migrate-voucher-schedule';

export const runtime = 'nodejs';

async function fetchPendingJobIds() {
  if (!adminDb) return [];
  const now = Timestamp.now();
  const queue = adminDb.collection('emailJobs').where('status', 'in', ['pending', 'failed']);
  try {
    const snapshot = await queue.where('nextAttemptAt', '<=', now).orderBy('nextAttemptAt').limit(25).select().get();
    return snapshot.docs.map(({ id }) => id);
  } catch (error) {
    if ((error as { code?: number }).code !== 9) throw error;
    const snapshot = await queue.select('nextAttemptAt').get();
    return snapshot.docs.map((doc) => ({ id: doc.id, due: adminCreationTime(doc.get('nextAttemptAt')) ?? 0 }))
      .filter(({ due }) => due <= now.toMillis())
      .sort((a, b) => a.due - b.due)
      .slice(0, 25).map(({ id }) => id);
  }
}

export async function POST(request: Request) {
  return GET(request);
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  if (!adminDb || !isResendConfigured()) return NextResponse.json({ error: 'El servicio de correo no está disponible.' }, { status: 503 });

  const counts = { sent: 0, failed: 0, deferred: 0, cancelled: 0 };
  const processed: string[] = [];
  try {
    await migrateVoucherSchedule(adminDb).catch((error) => console.error('[emails] No se pudo actualizar el horario de los vouchers pendientes', error));
    for (const id of await fetchPendingJobIds()) {
      try {
        const result = await sendEmailJobNow(id, { scheduled: true });
        if (!result.ok && result.outcome === 'skipped') continue;
        processed.push(id);
        if (!result.ok) counts[result.outcome === 'cancelled' ? 'cancelled' : 'failed']++;
        else counts['deferred' in result ? 'deferred' : 'sent']++;
      } catch (error) {
        console.error('[emails] No se pudo procesar el correo', id, error);
        processed.push(id);
        counts.failed++;
      }
    }
    return NextResponse.json({ ok: true, processed: processed.length, ...counts, ids: processed });
  } catch (error) {
    console.error('[emails] No se pudo consultar la cola', error);
    return NextResponse.json({ error: 'No se pudo consultar la cola de correos.' }, { status: 500 });
  }
}
