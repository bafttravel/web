'use client';

import { useEffect, useState } from 'react';
import type { PackageFormProps } from './PackageForm';
import type { AddonFormItem } from '@/lib/packages/package-addons';
import { EMPTY_PACKAGE_OPERATIONS, type Counterparty } from '@/lib/operations/types';
import { operationsFetch } from '@/lib/operations/client';
import AdminCatalogSelect from './AdminCatalogSelect';

export default function AddonProviderTerms({ form, item, readOnly = false }: {
  form: PackageFormProps; item: AddonFormItem; readOnly?: boolean;
}) {
  const [directory, setDirectory] = useState(form.directory);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (directory || failed) return;
    const controller = new AbortController();
    operationsFetch<{ counterparties: Counterparty[] }>('/api/admin/counterparties', { signal: controller.signal })
      .then(result => setDirectory(result.counterparties))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [directory, failed]);
  const operations = form.watch('operations') ?? EMPTY_PACKAGE_OPERATIONS;
  const terms = operations.addonProviders ?? [];
  const term = terms.find(row => row.addonId === item.id);
  const providers = directory?.filter(row => row.kind === 'provider' && row.active) ?? [];
  const selected = providers.find(row => row.id === term?.providerId);
  const save = (providerId: string, percent: number) => {
    const next = terms.filter(row => row.addonId !== item.id && form.addons.some(addon => addon.id === row.addonId));
    if (providerId) next.push({ addonId: item.id, providerId, percent });
    form.setValue('operations', { ...operations, addonProviders: next }, { shouldDirty: true, shouldValidate: true });
  };
  const price = Math.round(item.price * 100);
  const cost = term ? Math.round(price * term.percent / 100) : 0;
  const money = (amount: number) => (amount / 100).toLocaleString('es-AR', { maximumFractionDigits: 2 });
  const currency = form.watch('moneda');
  if (failed) return <p role="alert">No se pudo cargar el directorio. <button type="button" onClick={() => setFailed(false)}>Reintentar</button></p>;
  return <div className="space-y-2 rounded-lg border p-3 text-sm">
    {readOnly ? <strong>Proveedor: {term ? selected?.name ?? term.providerId : 'Sin proveedor propio'}</strong> :
      <label>Proveedor del adicional
        <AdminCatalogSelect label="Proveedor del adicional" disabled={!directory} value={term?.providerId ?? ''}
          valueLabel={directory ? 'Proveedor no disponible' : 'Cargando…'}
          options={[{ value: '', label: 'Sin proveedor propio' }, ...providers.map(row => ({ value: row.id, label: row.name }))]}
          onValueChange={id => save(id, term?.percent ?? 100)} />
      </label>}
    {term ? <>
      {readOnly ? <p>Porcentaje a pagar: {term.percent}%</p> :
        <label>Porcentaje a pagar al proveedor (%)
          <input className="block w-full rounded-md border p-2" type="number" min={0} max={100} step="0.01" required
            value={Number.isFinite(term.percent) ? term.percent : ''}
            onChange={event => save(term.providerId, event.currentTarget.valueAsNumber)} />
        </label>}
      {Number.isFinite(term.percent) && term.percent >= 0 && term.percent <= 100 && Math.round(term.percent * 100) / 100 === term.percent
        ? <p>Proveedor: {currency} {money(cost)} · Ganancia BAFT: {currency} {money(price - cost)}</p>
        : <p role="alert">Ingresá un porcentaje de 0 a 100 con hasta dos decimales.</p>}
      {!readOnly && <p>Se aplica a todas las reservas, incluidas las anteriores. Los descuentos se distribuyen proporcionalmente.</p>}
    </> : <p>Se mantiene el cálculo habitual de la excursión.</p>}
  </div>;
}
