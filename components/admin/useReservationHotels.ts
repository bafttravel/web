'use client';

import { useEffect, useState } from 'react';
import { operationsFetch } from '@/lib/operations/client';
import type { Counterparty } from '@/lib/operations/types';
import { useCatalogRefresh } from './useCatalogRefresh';

export const loadReservationHotels = (getToken?: () => Promise<string>) =>
  operationsFetch<{ counterparties: Counterparty[] }>('/api/admin/counterparties', undefined, getToken);

export function useReservationHotels(loader = loadReservationHotels, getToken?: () => Promise<string>) {
  const [hotels, setHotels] = useState<Counterparty[]>();
  const [error, setError] = useState(false);
  const { attempt, retry } = useCatalogRefresh();

  useEffect(() => {
    let active = true;
    loader(getToken).then(({ counterparties }) => {
      if (!active) return;
      setHotels(counterparties.filter((party) => party.kind === 'hotel').sort((a, b) => a.name.localeCompare(b.name, 'es')));
      setError(false);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt, getToken, loader]);

  return { hotels, error, retry };
}
