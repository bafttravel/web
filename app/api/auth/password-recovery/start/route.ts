import { NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { ADMIN_EMAIL, SITE_URL } from '@/lib/constants';
import { adminAuth, adminDb } from '@/lib/firebaseAdmin';
import { findVendorAuthUser, sendAccountPasswordLink } from '@/lib/vendor-admin';
import { accessRolesCollection, findVendorProfile, isAbsoluteAdmin, isReservedSuperAdmin } from '@/lib/auth/access-server';

export const runtime = 'nodejs';

const schema = z.object({ role: z.literal('admin').optional(), email: z.string().trim().toLowerCase().email().max(254) });

export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin && origin !== new URL(SITE_URL).origin) {
    return NextResponse.json({ error: 'Origen no autorizado.' }, { status: 403, headers });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Solicitá un enlace de recuperación con el email de tu cuenta.' }, { status: 400, headers });
  }

  const response = NextResponse.json({ ok: true }, { headers });
  const { email } = parsed.data;
  const auth = adminAuth;
  const db = adminDb;
  if (!auth || !db) return response;

  try {
    const account = await findVendorAuthUser(auth, email);
    if (!account || account.disabled) return response;
    let admin = isReservedSuperAdmin(account) || await isAbsoluteAdmin(db, account);
    if (!admin && email === ADMIN_EMAIL && account.customClaims?.baftAdmin !== false) {
      const bootstrap = await db.collection(accessRolesCollection).doc('bootstrap').get();
      admin = !bootstrap.exists || bootstrap.get('uid') === account.uid;
    }
    const vendor = admin ? null : await findVendorProfile(db, account);
    if (!admin && !vendor?.get('active')) return response;

    const limit = db.collection(accessRolesCollection).doc(`password-reset-${account.uid}`);
    const reserved = await db.runTransaction(async (tx) => {
      const prior = (await tx.get(limit)).get('nextRequestAt');
      if (vendor && !(await tx.get(vendor.ref)).get('active')) return false;
      const now = Date.now();
      if (prior instanceof Timestamp && prior.toMillis() > now) return false;
      tx.set(limit, { nextRequestAt: Timestamp.fromMillis(now + 60_000) });
      return true;
    });
    if (reserved) await sendAccountPasswordLink(auth, email, 'reset', admin ? 'admin' : 'vendor');
  } catch (error) {
    console.error('[acceso] No se pudo procesar la recuperación', (error as { code?: string })?.code);
  }
  return response;
}
