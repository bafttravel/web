'use client';
import { useCallback, useEffect, useState } from 'react';
import { adminResource } from '@/lib/admin/session-cache';
import { operationsFetch } from '@/lib/operations/client';
import type { Counterparty } from '@/lib/operations/types';

const directory = adminResource<Counterparty[]>(30_000);
const load = () => directory.read(async () =>
  (await operationsFetch<{ counterparties: Counterparty[] }>('/api/admin/counterparties', {
    signal: AbortSignal.timeout(12_000),
  })).counterparties);

export function preloadPackageDirectory() {
  void load().catch(() => { /* The editor handles retries. */ });
}

export function usePackageDirectory() {
  const [parties, setParties] = useState(directory.peek);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      load().then(rows => {
        if (active) { setParties(rows); setFailed(false); }
      }).catch(() => { if (active) setFailed(true); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [attempt]);
  return { directory: parties, directoryError: failed, retryDirectory: retry };
}
