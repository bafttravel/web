'use client';

import type { User } from 'firebase/auth';
import type { AccountAccess } from './access';
import { vendorFetch } from '@/lib/vendor-client';

export async function loadAccountAccess(user: User) {
  const access = await vendorFetch<AccountAccess>(user, '/api/auth/access');
  const token = await user.getIdTokenResult();
  if ((token.claims.baftAdmin === true) !== access.admin ||
      (token.claims.baftSuperAdmin === true) !== (access.superAdmin === true)) {
    await user.getIdToken(true);
  }
  return access;
}
