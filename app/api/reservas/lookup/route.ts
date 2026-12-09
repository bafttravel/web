import { NextResponse } from 'next/server';
import { z } from 'zod';
import { adminDb } from '@/lib/firebaseAdmin';
import { normalizeDigits, normalizeEmail } from '@/lib/reservas/code';
import { buildVentaStatuses } from '@/lib/sales/status';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBreakdown, reservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { legacyBaseUnitAmountAt, reservationPaymentsAt } from '@/lib/sales/reservation-payments-server';
import { reservationBusinessStatus, reservationStatusLabels } from '@/lib/reservas/business-status';
import { voucherData } from '@/lib/vouchers/model';

export const runtime = 'nodejs';

const schema = z.object({
  code: z.string().trim().regex(/^[\w-]{1,80}$/),
  email: z.string().email().optional(),
  document: z.string().min(3).max(40).optional(),
});

type RateState = { count: number; resetAt: number };

function getRateMap(): Map<string, RateState> {
  const g = globalThis as any;
  if (!g.__exploarg_res_lookup_rate) g.__exploarg_res_lookup_rate = new Map<string, RateState>();
  return g.__exploarg_res_lookup_rate as Map<string, RateState>;
}

function getClientKey(request: Request): string {
  const xf = request.headers.get('x-forwarded-for') ?? '';
  const ip = xf.split(',')[0]?.trim();
  if (ip) return ip;
  const real = request.headers.get('x-real-ip') ?? '';
  if (real) return real.trim();
  return 'unknown';
}

function allowRequest(request: Request): boolean {
  const key = getClientKey(request);
  const map = getRateMap();
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const limit = 12;
  const current = map.get(key);
  if (!current || current.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  map.set(key, current);
  return true;
}

function maskEmail(email: string): string {
  const e = String(email ?? '').trim();
  const parts = e.split('@');
  if (parts.length !== 2) return '***';
  const [u, d] = parts;
  const u2 = u.length <= 2 ? `${u[0] ?? '*'}*` : `${u.slice(0, 2)}***`;
  const dParts = d.split('.');
  const d0 = dParts[0] ?? '';
  const dMasked = d0.length <= 2 ? `${d0[0] ?? '*'}*` : `${d0.slice(0, 2)}***`;
  return `${u2}@${dMasked}.${dParts.slice(1).join('.') || '*'}`;
}

function maskName(name: string): string {
  const n = String(name ?? '').trim();
  if (!n) return '—';
  const parts = n.split(/\s+/).filter(Boolean);
  const first = parts[0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1] : '';
  const f = first ? `${first[0]}***` : '***';
  const l = last ? `${last[0]}***` : '';
  return l ? `${f} ${l}` : f;
}

function normalizeCode(input: string): string {
  return String(input ?? '').trim().toUpperCase();
}

async function findReservationByCodeOrId(raw: string) {
  const code = String(raw ?? '').trim();
  if (!code) return null;
  const codeUp = normalizeCode(code);

  if (!adminDb) return null;
  const col = adminDb.collection('reservas');
  const direct = await col.doc(code).get();
  if (direct.exists) return direct;
  for (const [field, value] of [['reservationCode', codeUp], ['orderId', code], ['mercadoPagoPaymentId', code]]) {
    const match = await col.where(field, '==', value).limit(1).get();
    if (!match.empty) return match.docs[0];
  }
  return null;
}

export async function POST(request: Request) {
  if (!allowRequest(request)) {
    return NextResponse.json({ ok: false, error: 'No pudimos verificar la reserva. Revisá los datos.' }, { status: 429 });
  }

  const payload = await request.json().catch(() => null);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'No pudimos verificar la reserva. Revisá los datos.' }, { status: 400 });
  }

  const code = parsed.data.code.trim();
  const email = normalizeEmail(parsed.data.email);
  const docDigits = normalizeDigits(parsed.data.document);

  if (!email && !docDigits) {
    return NextResponse.json({ ok: false, error: 'No pudimos verificar la reserva. Revisá los datos.' }, { status: 400 });
  }

  const snapshot = await findReservationByCodeOrId(code);
  const reserva = snapshot?.data();
  if (!snapshot || !reserva) {
    return NextResponse.json({ ok: false, error: 'No pudimos verificar la reserva. Revisá los datos.' }, { status: 200 });
  }

  const emailLower = normalizeEmail(reserva.customerEmailLower ?? reserva.customerEmail);
  const documentNormalized = normalizeDigits(reserva.customerDocumentNormalized ?? reserva.customerDocument);
  const emailOk = email ? emailLower === email : false;
  const docOk = docDigits ? documentNormalized === docDigits : false;
  if (!emailOk && !docOk) {
    return NextResponse.json({ ok: false, error: 'No pudimos verificar la reserva. Revisá los datos.' }, { status: 200 });
  }

  const codeOut = String(reserva.reservationCode ?? '').trim() || null;
  const reservationId = snapshot.id;
  const packageTitle = String(reserva.packageTitle ?? reserva.experienceTitle ?? 'Paquete');
  const departureDate = String(reserva.date ?? 'sin-fecha');
  const people = Number(reserva.people ?? 0);
  const display = voucherData(reserva);
  const currency = String(reserva.currency ?? 'ARS').toUpperCase();
  const ventaStatuses = buildVentaStatuses(reserva as any);
  const [payments, legacyBaseUnitAmount] = await Promise.all([reservationPaymentsAt(snapshot), legacyBaseUnitAmountAt(snapshot)]);
  const finance = computeVentaFinance(reserva as Parameters<typeof computeVentaFinance>[0], payments.docs.map((doc) => doc.data()) as Parameters<typeof computeVentaFinance>[1]);
  const status = reservationBusinessStatus({ status: reserva.status, complimentary: reserva.complimentary }, finance);
  const statusLabel = reservationStatusLabels[status];

  return NextResponse.json({
    ok: true,
    reservation: {
      code: codeOut || reservationId,
      status,
      paymentStatus: ventaStatuses.paymentStatus,
      paymentStatusLabel: ventaStatuses.paymentStatusLabel,
      commercialStatus: ventaStatuses.commercialStatus,
      commercialStatusLabel: statusLabel,
      operationalStatus: ventaStatuses.operationalStatus,
      operationalStatusLabel: ventaStatuses.operationalStatusLabel,
      voucherStatus: ventaStatuses.voucherStatus,
      customerEmailStatus: ventaStatuses.customerEmailStatus,
      publicState: { tone: status === 'cancelled' ? 'error' : status === 'completed' ? 'success' : 'pending',
        title: statusLabel, description: 'Este es el estado actual de tu reserva.' },
      packageTitle,
      departureDate,
      departureTime: display.departureTime,
      pickupTime: display.pickupTime,
      pickup: display.pickup,
      people,
      selectedSeats: Array.isArray(reserva.selectedSeats) ? display.seats : null,
      selectedExtras: Array.isArray(reserva.selectedExtras)
        ? reserva.selectedExtras.map((item) => ({
            code: String(item?.code ?? ''),
            label: typeof item?.label === 'string' ? item.label : '',
            amount: Number(item?.amount ?? 0),
            scope: item?.scope === 'per_person' || item?.scope === 'per_booking' ? item.scope : null,
            perPerson: typeof item?.perPerson === 'boolean' ? item.perPerson : null,
          }))
        : [],
      amountTotal: finance.billedTotal,
      moneyDetails: reservationMoneyDetails(reservationBreakdown({ ...reserva, legacyBaseUnitAmount }, finance), 'symbol'),
      currency,
      customerMasked: {
        name: maskName(String(reserva.customerName ?? '')),
        email: maskEmail(String(reserva.customerEmail ?? '')),
      },
      orderId: reserva.orderId ? String(reserva.orderId) : null,
      createdAt: reserva.createdAt ?? null,
    },
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
