import { NextResponse } from 'next/server';
import type { Reservation } from '@/components/landing-reserva/types';
import { requireAdminToken } from '@/lib/adminAuth';
import { normalizeSalesReservationCode, salesReservationCodeValues } from '@/lib/admin/sales-search';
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
    if (!adminDb) throw new Error('Firebase Admin no está configurado');
    const db = adminDb;
    const rawCode = new URL(request.url).searchParams.get('code');
    const code = rawCode === null ? null : normalizeSalesReservationCode(rawCode);
    if (rawCode !== null && !code) {
      return NextResponse.json({ error: 'Código de reserva inválido' }, { status: 400 });
    }

    const [reservas, orders] = await Promise.all([
      code
        ? db.collection('reservas').where('reservationCode', 'in', salesReservationCodeValues(code)).get().then((snapshot) =>
            snapshot.docs.map((doc) => serializeFirestoreData<Reservation>({ ...doc.data(), id: doc.id })))
        : getReservas({ limit: 300 }),
      code ? [] : getOrders({ limit: 300 }),
    ]);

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
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'No se pudieron cargar las ventas' },
      { status: 500 }
    );
  }
}
