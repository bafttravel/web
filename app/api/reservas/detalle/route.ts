import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebaseAdmin';
import { paymentMethodLabel } from '@/lib/operations/labels';
import { reservationBusinessStatus, reservationStatusLabels } from '@/lib/reservas/business-status';
import { reservationPassengerSummaries } from '@/lib/reservas/passengers';
import { isShortReservationStatusToken, matchesReservationRecipient, readReservationStatusToken, readShortReservationStatusToken } from '@/lib/reservas/status-link';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBreakdown, reservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { legacyBaseUnitAmountAt, reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { buildReservationVoucher } from '@/lib/vouchers/server';
import { reservationCustomerName, voucherData, type VoucherSource } from '@/lib/vouchers/model';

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
    const access = isShortReservationStatusToken(body.token)
      ? await readShortReservationStatusToken(adminDb, body.token)
      : readReservationStatusToken(body.token);
    if (!access) return unavailable(404);
    if (!adminDb) return unavailable(503);
    const snapshot = await adminDb.collection('reservas').doc(access.id).get();
    const reservation = snapshot.data();
    if (!reservation || !matchesReservationRecipient(access.recipient, reservation.customerEmail, reservation.statusLinkVersion)) {
      return unavailable(404);
    }

    const [payments, legacyBaseUnitAmount] = await Promise.all([reservationPaymentsAt(snapshot), legacyBaseUnitAmountAt(snapshot)]);
    const finance = computeVentaFinance(reservation as Parameters<typeof computeVentaFinance>[0], payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
    const breakdown = reservationBreakdown({ ...reservation, legacyBaseUnitAmount }, finance);
    const status = reservationBusinessStatus({ status: reservation.status, complimentary: reservation.complimentary }, finance);
    const op = reservation.operations;
    const voucherSource: VoucherSource = {
      reservationCode: reservation.reservationCode, customerName: reservation.customerName,
      packageTitle: reservation.packageTitle, experienceTitle: reservation.experienceTitle,
      date: reservation.date, people: reservation.people, peopleAdults: reservation.peopleAdults,
      peopleMinors: reservation.peopleMinors, selectedSeats: reservation.selectedSeats, selectedExtras: reservation.selectedExtras,
      serviceStartTime: reservation.serviceStartTime, departureTime: reservation.departureTime,
      paymentMethod: reservation.paymentMethod, customerHotel: reservation.customerHotel,
      pickupPoint: reservation.pickupPoint, pickupPointTime: reservation.pickupPointTime,
      displayStatus: reservationStatusLabels[status],
      operations: { pickupHotelName: op?.pickupHotelName, pickupAddress: op?.pickupAddress, pickupTime: op?.pickupTime },
    };
    const voucherAvailable = status === 'completed';
    if (body.voucher === true) {
      if (!voucherAvailable) return unavailable(404);
      const voucher = await buildReservationVoucher(voucherSource, reservationMoneyDetails(breakdown));
      return new Response(new Uint8Array(voucher.bytes), { headers: {
        ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${voucher.filename}"`,
      } });
    }
    const display = voucherData(voucherSource);
    return NextResponse.json({
      ok: true,
      reservation: {
        code: display.code === 'Sin código' ? '' : display.code,
        status,
        statusLabel: reservationStatusLabels[status],
        title: display.service,
        customerName: reservationCustomerName(display),
        date: reservation.date ?? '',
        dateFormatted: display.date,
        departureTime: display.departureTime,
        pickup: display.pickup, pickupTime: display.pickupTime,
        people: display.people === 'Sin informar' ? null : Number(display.people),
        passengers: reservationPassengerSummaries(reservation.passengerDetails),
        seats: display.seats,
        extras: display.extras,
        paymentMethods: [...new Set(finance.accreditedPaymentMethods.map(paymentMethodLabel))],
        moneyDetails: reservationMoneyDetails(breakdown, 'symbol'),
        total: finance.billedTotal,
        paid: Math.max(0, finance.totalPaid),
        balance: finance.balance,
        complimentary: reservation.complimentary === true && finance.billedTotal === 0,
        currency: reservation.currency ?? '',
        voucherAvailable,
      },
    }, { headers });
  } catch (error) {
    console.error('[reservas/detalle] No se pudo cargar el detalle', error);
    return unavailable(503);
  }
}
