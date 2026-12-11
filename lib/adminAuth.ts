import { AccessError, bootstrapAdmin, isAbsoluteAdmin, verifyAccount } from '@/lib/auth/access-server';

export async function requireAdminToken(request: Request) {
  const { auth, db, account, user } = await verifyAccount(request);
  if (!await isAbsoluteAdmin(db, await bootstrapAdmin(auth, db, account))) throw new AccessError('Acceso denegado.', 403);
  return user;
}
