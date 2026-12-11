import { AccessError, bootstrapAdmin, isAbsoluteAdmin, isSuperAdmin, verifyAccount } from '@/lib/auth/access-server';

export async function requireAdminToken(request: Request) {
  const { auth, db, account, user } = await verifyAccount(request);
  const current = await bootstrapAdmin(auth, db, account, request);
  if (!await isAbsoluteAdmin(db, current)) throw new AccessError('Acceso denegado.', 403);
  const role: 'superAdmin' | 'admin' = await isSuperAdmin(db, current, true) ? 'superAdmin' : 'admin';
  return { ...user, role };
}
