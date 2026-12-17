import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { referralBalances } from '@/lib/vendor-reservations';
import { sortFinanceRecordsByCreation } from '@/lib/operations/finance';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request) {
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { db } = guard;
  const [vendors, reservations] = await Promise.all([
    db.collection('vendors').orderBy('name').select('name').get(),
    db.collection('reservas').where('referredBy', '!=', null).get(),
  ]);
  const balances = await referralBalances(db, reservations.docs);
  const rows = reservations.docs.map(doc => {
    const { createdAt, packageTitle, experienceTitle, customerName, customerEmail, amountTotal, currency,
      reservationCode, people, date, referredBy } = doc.data();
    return { id: doc.id, createdAt, packageTitle, experienceTitle, customerName, customerEmail, amountTotal,
      currency, reservationCode, people, date, referredBy, vendor: balances.get(doc.id) };
  });
  return NextResponse.json({
    vendors: vendors.docs.map(doc => ({ id: doc.id, name: doc.data().name })),
    rows: sortFinanceRecordsByCreation(rows),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
