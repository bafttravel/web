'use client';

import { useSyncExternalStore } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { getAuthInstance } from '@/lib/firebase';
import { SessionManager } from '@/lib/auth/sessionManager';
import { validateAdminDomain } from '@/lib/auth/authConfig';

type AuthState = { user: User | null; loading: boolean; error: string | null };

const initialState: AuthState = { user: null, loading: true, error: null };
const listeners = new Set<() => void>();
const groupStorageKey = 'baft:auth:window-group';
const logoutPrefix = 'baft:auth:closed:';
let state = initialState;
let started = false;

function publish(next: AuthState) {
  state = next;
  for (const listener of listeners) listener();
}

function getLogoutKey() {
  try {
    let group = window.sessionStorage.getItem(groupStorageKey);
    if (!group) {
      group = window.crypto.randomUUID();
      window.sessionStorage.setItem(groupStorageKey, group);
    }
    return `${logoutPrefix}${group}`;
  } catch {
    return null;
  }
}

function forgetWindowGroup() {
  try { window.sessionStorage.removeItem(groupStorageKey); } catch { /* Storage may be disabled. */ }
}

export async function logout() {
  const auth = getAuthInstance();
  const uid = auth.currentUser?.uid;
  const logoutKey = getLogoutKey();
  await signOut(auth);
  forgetWindowGroup();
  if (uid && logoutKey) {
    try { window.localStorage.setItem(logoutKey, uid); } catch { /* Firebase still closes this tab. */ }
  }
  try { SessionManager.getInstance().clearSession(); } catch { /* Session metadata does not control Firebase. */ }
}

function observeAuth() {
  if (!validateAdminDomain()) {
    publish({ user: null, loading: false, error: null });
    return;
  }

  try {
    // An internal tab has already received a copy of sessionStorage when it opens.
    if (window.opener) window.opener = null;
    const auth = getAuthInstance();
    const handleError = () => publish({ user: null, loading: false, error: 'No se pudo restaurar la sesión de BAFT.' });
    const closeLocalSession = () => {
      publish({ user: null, loading: false, error: null });
      void signOut(auth).catch(handleError);
    };
    window.addEventListener('storage', (event) => {
      if (event.key?.startsWith(logoutPrefix) && event.key === getLogoutKey() &&
          auth.currentUser && event.newValue === auth.currentUser.uid) closeLocalSession();
    });
    onAuthStateChanged(auth, (user) => {
      if (!user) forgetWindowGroup();
      else {
        const logoutKey = getLogoutKey();
        let closed = false;
        try { closed = logoutKey !== null && window.localStorage.getItem(logoutKey) === user.uid; }
        catch { /* A blocked storage provider is not an invalid Firebase session. */ }
        if (closed) {
          closeLocalSession();
          return;
        }
      }
      publish({ user, loading: false, error: null });
    }, handleError);
  } catch {
    publish({ user: null, loading: false, error: 'No se pudo iniciar la autenticación de BAFT.' });
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) {
    started = true;
    observeAuth();
  }
  return () => { listeners.delete(listener); };
}

const getState = () => state;
const getInitialState = () => initialState;

export function useAuth() {
  return { ...useSyncExternalStore(subscribe, getState, getInitialState), logout };
}

