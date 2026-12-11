import { NextResponse } from 'next/server';
import { AccessError, bootstrapAdmin, findVendorProfile, isAbsoluteAdmin, isSuperAdmin, isSuperAdminEmail, verifyAccount } from '@/lib/auth/access-server';
import type { AccountAccess } from '@/lib/auth/access';

export const runtime = 'nodejs';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  try {
    const { auth, db, account } = await verifyAccount(request);
    const current = await bootstrapAdmin(auth, db, account, request);
    const [admin, profile] = await Promise.all([isAbsoluteAdmin(db, current), findVendorProfile(db, current)]);
    const vendor = profile?.get('active') === true;
    const superAdmin = await isSuperAdmin(db, current, admin);
    const access: AccountAccess = {
      uid: current.uid, admin, vendor, superAdmin,
      needsSuperAdminVerification: !superAdmin && isSuperAdminEmail(current.email) && !current.emailVerified,
      passwordChangeVendorId: vendor && profile?.get('mustChangePassword') === true ? profile.id : null,
    };
    return NextResponse.json(access, { headers });
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    console.error('[roles] No se pudo consultar el acceso', error);
    return NextResponse.json({ error: 'No se pudieron consultar tus accesos.' }, { status: 500, headers });
  }
}
