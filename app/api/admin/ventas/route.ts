import { NextResponse } from 'next/server';
import { requireAdminToken } from '@/lib/adminAuth';
import { getReservas } from '@/lib/reservas';
import { getOrders } from '@/lib/orders';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { adminDb } from '@/lib/firebaseAdmin';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBusinessStatus } from '@/lib/reservas/business-status';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    await requireAdminToken(request);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Autenticación inválida' },
      { status: 401 }
    );
  }

  try {
    const [reservas, orders] = await Promise.all([
      getReservas({ limit: 300 }),
      getOrders({ limit: 300 }),
    ]);

    if (!adminDb) throw new Error('Firebase Admin no está configurado');
    const db = adminDb;
    const sales = [];
    for (let start = 0; start < reservas.length; start += 20) {
      sales.push(...await Promise.all(reservas.slice(start, start + 20).map(async (reservation) => {
        const payments = await db.collection('reservas').doc(reservation.id).collection('payments').get();
        const finance = computeVentaFinance(reservation, payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
        return { ...reservation, businessStatus: reservationBusinessStatus(reservation, finance) };
      })));
    }
    return NextResponse.json({
      ok: true,
      reservas: serializeFirestoreData(sales),
      orders: serializeFirestoreData(orders),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'No se pudieron cargar las ventas' },
      { status: 500 }
    );
  }
}
