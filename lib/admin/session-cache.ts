'use client';
import { firebaseEnabled, getAuthInstance } from '@/lib/firebase';
import { SessionResource } from './session-resource';

const entries = new Set<{ clear(): void }>();
let watching = false;

export function invalidateAdminData() {
  for (const entry of entries) entry.clear();
}

export function adminSession() {
  if (typeof window === 'undefined' || !firebaseEnabled) return null;
  const auth = getAuthInstance();
  if (!watching) {
    watching = true;
    let previous = auth.currentUser;
    auth.onAuthStateChanged(user => {
      if (user !== previous) invalidateAdminData();
      previous = user;
    });
  }
  return auth.currentUser;
}

export function adminResource<T>(freshMs: number) {
  const entry = new SessionResource<T>(freshMs);
  entries.add(entry);
  return {
    peek: () => entry.peek(adminSession()),
    fresh: () => entry.peek(adminSession(), freshMs),
    read: (fetcher: () => Promise<T>, force = false) => entry.read(adminSession(), fetcher, force),
    clear: () => entry.clear(),
  };
}
