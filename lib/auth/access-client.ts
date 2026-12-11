'use client';

import type { User } from 'firebase/auth';
import { useEffect, useSyncExternalStore } from 'react';
import { logout } from '@/hooks/useAuth';
import { getAuthInstance } from '@/lib/firebase';
import type { AccountAccess } from './access';
import { vendorFetch, VendorApiError } from '@/lib/vendor-client';

type AccessState = { access: AccountAccess | null; error: Error | null; loading: boolean };
type AccessEntry = {
  getState: () => AccessState;
  subscribe: (listener: () => void) => () => void;
  setState: (state: AccessState) => void;
  checkedAt: number;
  pending?: Promise<AccountAccess>;
};

const initialState: AccessState = { access: null, error: null, loading: false };
const entries = new WeakMap<User, AccessEntry>();
const refreshInterval = 60_000;

function entryFor(user: User) {
  const existing = entries.get(user);
  if (existing) return existing;
  let state = initialState;
  const listeners = new Set<() => void>();
  const entry: AccessEntry = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setState: (next) => {
      state = next;
      for (const listener of listeners) listener();
    },
    checkedAt: 0,
  };
  entries.set(user, entry);
  return entry;
}

async function syncAccessClaims(user: User, access: AccountAccess) {
  const token = await user.getIdTokenResult();
  if ((token.claims.baftAdmin === true) !== access.admin ||
      (token.claims.baftSuperAdmin === true) !== (access.superAdmin === true)) {
    await user.getIdToken(true);
  }
}

export function loadAccountAccess(user: User, { force = false } = {}): Promise<AccountAccess> {
  const entry = entryFor(user);
  if (entry.pending) return entry.pending;
  const previous = entry.getState();
  if (!force && previous.access && !previous.error && Date.now() - entry.checkedAt < refreshInterval) {
    return Promise.resolve(previous.access);
  }

  entry.setState({ ...previous, loading: true });
  entry.pending = vendorFetch<AccountAccess>(user, '/api/auth/access').then(async (access) => {
    if (access?.uid !== user.uid) throw new Error('No se pudieron confirmar los permisos de esta cuenta.');
    if ((previous.access?.admin && !access.admin) || (previous.access?.superAdmin && !access.superAdmin)) {
      // A confirmed revocation takes effect even if Firebase cannot refresh the token.
      entry.setState({ access, error: null, loading: true });
    }
    await syncAccessClaims(user, access);
    entry.checkedAt = Date.now();
    entry.setState({ access, error: null, loading: false });
    return access;
  }).catch((cause: unknown) => {
    const error = cause instanceof Error ? cause : new Error('No se pudo comprobar el acceso.');
    const code = (cause as { code?: string } | null)?.code;
    const ended = (error instanceof VendorApiError && error.status === 401) ||
      code === 'auth/user-token-expired' || code === 'auth/user-disabled' || code === 'auth/invalid-user-token';
    const denied = ended || (error instanceof VendorApiError && error.status === 403);
    entry.setState({ access: denied ? null : entry.getState().access, error, loading: false });
    if (ended && getAuthInstance().currentUser === user) {
      void logout().catch((failure) => console.error('[sesión] No se pudo cerrar una sesión vencida', failure));
    }
    throw error;
  }).finally(() => { entry.pending = undefined; });
  return entry.pending;
}

const getInitialState = () => initialState;
const noSubscription = () => () => {};

export function useAccountAccess(user: User | null) {
  const entry = user ? entryFor(user) : null;
  const state = useSyncExternalStore(entry?.subscribe ?? noSubscription, entry?.getState ?? getInitialState, getInitialState);

  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void loadAccountAccess(user).catch(() => {});
    };
    const reconnect = () => { void loadAccountAccess(user, { force: true }).catch(() => {}); };
    void loadAccountAccess(user).catch(() => {});
    window.addEventListener('focus', refresh);
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, refreshInterval);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [user]);

  return state;
}
