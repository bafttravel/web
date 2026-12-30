'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { operationsFetch } from '@/lib/operations/client';
import type { ReservationCatalog, ReservationOperations } from '@/lib/operations/types';
import AdminCatalogSelect from './AdminCatalogSelect';
import { useCatalogRefresh } from './useCatalogRefresh';

export type ReservationCatalogState = ReservationCatalog & { status: 'loading' | 'ready' | 'error'; retry: () => void };

export function useReservationCatalog(packageId: string, getToken?: () => Promise<string>, currency = ''): ReservationCatalogState {
  const [result, setResult] = useState<{ key: string; catalog?: ReservationCatalog }>();
  const key = new URLSearchParams({ packageId, currency }).toString();
  const { attempt, retry } = useCatalogRefresh(Boolean(packageId));
  useEffect(() => {
    if (!packageId) return;
    const controller = new AbortController();
    operationsFetch<ReservationCatalog>(`/api/admin/reservation-operations?${key}`, { signal: controller.signal }, getToken)
      .then((catalog) => {
        if (!Array.isArray(catalog.providers) || (catalog.sellerHotelIds !== null && !Array.isArray(catalog.sellerHotelIds))) {
          throw new Error('Catálogo de la excursión inválido.');
        }
        if (!controller.signal.aborted) setResult({ key, catalog });
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ key }); });
    return () => controller.abort();
  }, [key, packageId, attempt, getToken]);
  const current = result?.key === key ? result : undefined;
  return {
    providers: current?.catalog?.providers ?? [],
    addonProviders: current?.catalog?.addonProviders,
    hotels: current?.catalog?.hotels,
    sellerHotelIds: current?.catalog?.sellerHotelIds ?? null,
    status: !packageId ? 'ready' : !current ? 'loading' : current.catalog ? 'ready' : 'error',
    retry,
  };
}

export default function ReservationProviderField({ catalog, value, onChange, existing, disabled = false }: {
  catalog: ReservationCatalogState;
  value?: string;
  onChange: (id?: string) => void;
  /** Undefined when creating; an empty array means an existing reservation has no assigned provider. */
  existing?: ReservationOperations['providers'];
  disabled?: boolean;
}) {
  const { providers, status, retry } = catalog;
  const assigned = existing?.map((provider) => provider.name || 'Proveedor sin nombre').join(', ');
  const single = providers.length === 1 ? providers[0] : undefined;
  const selected = value || (existing?.length === 1 && providers.some((provider) => provider.id === existing[0].providerId)
    ? existing[0].providerId : '');

  return <fieldset className="space-y-2 rounded-xl border border-slate-200 p-4">
    <legend className="px-1 text-sm font-semibold text-slate-900">Proveedor de la excursión</legend>
    {existing && <p className="text-sm">Asignado: <strong>{assigned || 'Sin asignar'}</strong></p>}
    {status === 'loading' && <p role="status" className="text-sm">Cargando proveedores…</p>}
    {status === 'error' && <p role="alert" className="text-sm text-rose-700">No se pudieron cargar los proveedores.{' '}
      <button type="button" onClick={retry} disabled={disabled} className="underline">Reintentar</button>
    </p>}
    {status === 'ready' && !providers.length && <p className="text-sm">No hay proveedores activos configurados para esta excursión.</p>}
    {single && !existing && <p className="text-sm"><strong>{single.name}</strong> · Se asigna automáticamente.</p>}
    {single && existing && (existing.length !== 1 || existing[0]?.providerId !== single.id) && <Button type="button" size="sm" variant="outline"
      disabled={disabled} onClick={() => onChange(value ? undefined : single.id)}>
      {value ? `Deshacer asignación de ${single.name}` : `Asignar a ${single.name}`}
    </Button>}
    {providers.length > 1 && <AdminCatalogSelect label="Proveedor de la excursión" value={selected}
      placeholder="Seleccioná un proveedor…" required={!existing} disabled={disabled}
      options={providers.map(({ id, name }) => ({ value: id, label: name }))}
      onValueChange={(id) => onChange(id || undefined)} />}
    {existing && value && providers.length > 1 && <Button type="button" size="sm" variant="outline" disabled={disabled}
      onClick={() => onChange(undefined)}>Conservar la asignación actual</Button>}
  </fieldset>;
}
