import type { Firestore } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { requireAdminToken } from '@/lib/adminAuth';
import type { SalesDaySummary } from '@/lib/admin/sales-page';
import { readSalesPage, readSalesWorkspace, saleFinance, verifiedTotal } from '@/lib/admin/sales-list-server';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { adminDb } from '@/lib/firebaseAdmin';
import { currentSales } from '@/lib/operations/server';
import { argentinaDateKey } from '@/lib/admin/dates';

export const runtime = 'nodejs';
export const maxDuration = 60;

const batchSize = 24;

async function daySummary(db: Firestore): Promise<SalesDaySummary> {
  const date = argentinaDateKey();
  const { docs } = await db.collection('reservas').where('date', '==', date).get();
  const active = docs.filter((doc) => doc.get('status') !== 'cancelled');
  const amounts = new Map<string, number>();
  let hasUnverifiedAmount = false;
  for (let i = 0; i < active.length; i += batchSize) {
    const values = await Promise.all(active.slice(i, i + batchSize).map(async (doc) => {
      const finance = await saleFinance(doc);
      return { currency: finance.currency.toUpperCase(), total: verifiedTotal(doc.get('amountTotal'), finance) };
    }));
    for (const { currency, total } of values) {
      const amount = (amounts.get(currency) ?? 0) + (total ?? 0);
      if (total !== null && Number.isSafeInteger(amount)) {
        amounts.set(currency, amount);
      } else {
        hasUnverifiedAmount = true;
      }
    }
  }
  return { date, count: active.length, people: active.reduce((sum, doc) => sum + (Number(doc.get('people')) || 0), 0),
    amounts: Array.from(amounts, ([currency, amount]) => ({ currency, amount })), hasUnverifiedAmount };
}

export async function GET(request: Request) {
  try {
    await requireAdminToken(request);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Autenticación inválida' }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  try {
    if (!adminDb) throw new Error('Firebase Admin no está configurado');
    const headers = { 'Cache-Control': 'private, no-store' };
    if (params.get('summary') === '1') return NextResponse.json(await daySummary(adminDb), { headers });
    if (params.get('workspace') === '1') {
      const db = adminDb;
      if (['reservas', 'orders'].some(key => params.get(key)?.includes('/'))) {
        return NextResponse.json({ error: 'Cursor de ventas inválido' }, { status: 400, headers });
      }
      const batch = await readSalesWorkspace(db, reservations => currentSales(db, reservations), params);
      return NextResponse.json(batch, { headers });
    }
    const page = await readSalesPage(adminDb, params);
    if ('error' in page) return NextResponse.json({ error: page.error }, { status: 400, headers });
    return NextResponse.json(serializeFirestoreData({
      ok: true, ...page, reservas: await currentSales(adminDb, page.reservas),
    }), { headers });
  } catch (error) {
    console.error('[Ventas] No se pudo cargar la página', error);
    return NextResponse.json({ error: 'No se pudieron cargar las ventas' }, { status: 500 });
  }
}
