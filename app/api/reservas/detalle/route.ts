import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebaseAdmin';
import { reservationBusinessStatus, reservationStatusLabels } from '@/lib/reservas/business-status';
import { matchesReservationRecipient, readReservationStatusToken } from '@/lib/reservas/status-link';
import { computeVentaFinance } from '@/lib/sales/finance';
import { buildReservationVoucher } from '@/lib/vouchers/server';

export const runtime = 'nodejs';

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

function unavailable(status: number) {
  return NextResponse.json({ ok: false }, { status, headers });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (typeof body?.token !== 'string' || body.token.length > 768) return unavailable(404);
  try {
    const access = readReservationStatusToken(body.token);
    if (!access) return unavailable(404);
    if (!adminDb) return unavailable(503);
    const snapshot = await adminDb.collection('reservas').doc(access.id).get();
    const reservation = snapshot.data();
    if (!reservation || !matchesReservationRecipient(access.recipient, reservation.customerEmail, reservation.statusLinkVersion)) {
      return unavailable(404);
    }

    const payments = await snapshot.ref.collection('payments').get();
    const finance = computeVentaFinance(reservation as Parameters<typeof computeVentaFinance>[0], payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
    const status = reservationBusinessStatus({ status: reservation.status, complimentary: reservation.complimentary }, finance);
    const op = reservation.operations;
    const pickupHotel = op?.pickupHotelName || reservation.customerHotel || '';
    const pickupAddress = op?.pickupAddress || reservation.pickupPoint || '';
    const pickup = [pickupHotel, pickupAddress].filter(Boolean).join(' — ');
    const voucherAvailable = status === 'completed';
    if (body.voucher === true) {
      if (!voucherAvailable) return unavailable(404);
      const voucher = await buildReservationVoucher({
        reservationCode: reservation.reservationCode, customerName: reservation.customerName,
        packageTitle: reservation.packageTitle, experienceTitle: reservation.experienceTitle,
        date: reservation.date, people: reservation.people, peopleAdults: reservation.peopleAdults,
        peopleMinors: reservation.peopleMinors, selectedSeats: reservation.selectedSeats,
        status: 'reserved', displayStatus: reservationStatusLabels[status], operations: { pickupHotelName: pickupHotel,
          pickupAddress, pickupTime: op?.pickupTime || reservation.pickupPointTime || reservation.departureTime },
      });
      return new Response(new Uint8Array(voucher.bytes), { headers: {
        ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${voucher.filename}"`,
      } });
    }
    return NextResponse.json({
      ok: true,
      reservation: {
        code: reservation.reservationCode ?? '',
        status,
        statusLabel: reservationStatusLabels[status],
        title: reservation.packageTitle || reservation.experienceTitle || 'Excursión',
        date: reservation.date ?? '',
        departureTime: reservation.departureTime || '',
        pickup, pickupTime: op?.pickupTime || reservation.pickupPointTime || '',
        people: reservation.people,
        seats: Array.isArray(reservation.selectedSeats) ? reservation.selectedSeats.map(String) : [],
        extras: Array.isArray(reservation.selectedExtras) ? reservation.selectedExtras.map((extra) => String(extra?.label ?? '')).filter(Boolean) : [],
        total: finance.billedTotal,
        paid: Math.max(0, finance.totalPaid),
        balance: finance.balance,
        currency: reservation.currency ?? '',
        voucherAvailable,
      },
    }, { headers });
  } catch (error) {
    console.error('[reservas/detalle] No se pudo cargar el detalle', error);
    return unavailable(503);
  }
}
