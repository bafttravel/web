import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { readCommercialPage } from './operations/server.ts';
import { reservationFinancials, type BusinessReservation } from './operations/calculations.ts';
import { effectiveLedger, liquidationVendor } from './operations/finance.ts';
import type { PaymentRecord } from './operations/types';
import type { VendorReservationRow } from './vendor-client';
export type { VendorReservationRow } from './vendor-client';

type Commission = ReturnType<typeof liquidationVendor>;

/** Keep reads scoped to the reservations the caller is allowed to see. */
export async function referralBalances(db: Firestore, docs: FirebaseFirestore.DocumentSnapshot[]) {
  const balances = new Map<string, Commission>();
  for (let offset = 0; offset < docs.length; offset += 30) {
    const rows = docs.slice(offset, offset + 30).map(doc => ({ ...doc.data(), id: doc.id } as BusinessReservation));
    const page = await db.runTransaction(async tx => {
      const sales = await readCommercialPage(db, tx, rows);
      return Promise.all(sales.map(async ({ current, ledger }) => {
        const payments = await tx.get(db.collection('reservas').doc(current.id).collection('payments'));
        const records = payments.docs.map(doc => ({ ...doc.data(), id: doc.id, reservationId: current.id } as PaymentRecord));
        return liquidationVendor(current, reservationFinancials(current, records, ledger), effectiveLedger(ledger));
      }));
    }, { readOnly: true });
    rows.forEach((row, index) => balances.set(row.id, page[index]));
  }
  return balances;
}

function iso(value: any): string | null {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  return typeof value === 'string' ? value : null;
}

export function isManualReservation(r: any): boolean {
  return r?.referredBy?.channel === 'manual' || r?.createdByAdmin === true || r?.paymentMethod === 'admin' || Boolean(r?.createdByVendorId);
}

export function toVendorRow(d: FirebaseFirestore.DocumentSnapshot, commission: Commission): VendorReservationRow {
  const r = d.data() as any;
  const rb = r.referredBy ?? {};
  const manual = isManualReservation(r);
  const status = String(r.status ?? '');
  return {
    id: d.id,
    reservationCode: r.reservationCode ?? null,
    createdAt: iso(r.createdAt),
    date: r.date ?? null,
    experienceTitle: String(r.packageTitle ?? r.experienceTitle ?? ''),
    packageId: r.packageId ?? r.experienceId ?? null,
    customerName: String(r.customerName ?? ''),
    customerEmail: String(r.customerEmail ?? ''),
    people: Number(r.people) || 0,
    amountTotal: Number(r.amountTotal) || 0,
    currency: String(r.currency ?? '').toLowerCase(),
    status,
    source: manual ? 'manual' : 'online',
    canEdit: manual && (status === 'pending' || status === 'reserved'),
    referredBy: {
      code: rb.code ?? null,
      commissionAmount: commission?.amount ?? null,
      baseCommission: commission?.baseCommission ?? null,
      bonusAmount: commission?.bonusAmount ?? null,
      bonusPercent: commission?.bonusPercent ?? 0,
      paid: commission?.paid ?? null,
      payable: commission?.payable ?? null,
      commissionCurrency: rb.commissionCurrency ? String(rb.commissionCurrency).toLowerCase() : String(r.currency ?? '').toLowerCase() || null,
      payoutStatus: rb.payoutStatus === 'cancelled' ? 'cancelled'
        : commission?.status === 'partial' || commission?.status === 'review' ? commission.status : rb.payoutStatus ?? 'pending',
    },
  };
}

/** Todas las ventas del vendedor (manuales y online), sin depender de índices ni reglas. */
export async function loadVendorReservations(db: Firestore, vendorId: string): Promise<VendorReservationRow[]> {
  const linksSnap = await db.collection('referralLinks').where('vendorId', '==', vendorId).get();
  const codes = Array.from(new Set(linksSnap.docs.map((d) => String((d.data() as any).code ?? '')).filter(Boolean)));

  const byId = new Map<string, QueryDocumentSnapshot>();
  const own = await db.collection('reservas').where('referredBy.vendorId', '==', vendorId).get();
  own.docs.forEach((d) => byId.set(d.id, d));
  for (let i = 0; i < codes.length; i += 30) {
    const snap = await db.collection('reservas').where('referredBy.code', 'in', codes.slice(i, i + 30)).get();
    snap.docs.forEach((d) => {
      const rb = (d.data() as any).referredBy;
      if (!rb?.vendorId || rb.vendorId === vendorId) byId.set(d.id, d);
    });
  }
  const docs = Array.from(byId.values());
  const balances = await referralBalances(db, docs);
  return docs
    .map(doc => toVendorRow(doc, balances.get(doc.id) ?? null))
    .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
}
