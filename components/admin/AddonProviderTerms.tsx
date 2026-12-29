'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, Info, Truck } from 'lucide-react';
import type { PackageFormProps } from './PackageForm';
import type { AddonFormItem } from '@/lib/packages/package-addons';
import { EMPTY_PACKAGE_OPERATIONS, type Counterparty } from '@/lib/operations/types';
import { operationsFetch } from '@/lib/operations/client';
import AdminCatalogSelect from './AdminCatalogSelect';
import { useCatalogRefresh } from './useCatalogRefresh';

function useDirectory(form: PackageFormProps, enabled = true) {
  const [loaded, setLoaded] = useState<Counterparty[]>();
  const directory = form.directory ?? loaded;
  const [failed, setFailed] = useState(false);
  const { attempt, retry } = useCatalogRefresh(enabled && !form.directory);
  useEffect(() => {
    if (!enabled || form.directory) return;
    const controller = new AbortController();
    operationsFetch<{ counterparties: Counterparty[] }>('/api/admin/counterparties', { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) { setLoaded(result.counterparties); setFailed(false); }
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [form.directory, attempt, enabled]);
  return { directory, failed, retry };
}

export function AddonProviderList({ form, disabled }: { form: PackageFormProps; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const { directory, failed, retry } = useDirectory(form, open && form.addons.length > 1);
  const terms = form.watch('operations')?.addonProviders ?? [];
  if (form.addons.length < 2) return null;
  const assigned = form.addons.filter(item => terms.some(term => term.addonId === item.id)).length;
  return <div className="my-3 min-w-0 rounded-xl border border-indigo-200 bg-indigo-50/50">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="flex w-full items-center gap-2 p-3 text-left text-sm text-indigo-950">
      <Truck size={18} aria-hidden="true" />
      <span className="flex-1"><strong>Configurar proveedores por adicional</strong>
        <span className="block text-xs">{assigned} de {form.addons.length} con proveedor propio</span>
      </span>
      <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
    </button>
    {open && <div className="space-y-2 px-3 pb-3 text-sm">
      <p>Elegí un proveedor y un porcentaje por servicio. Podés repetir proveedor o elegir uno distinto en cada fila.</p>
      <a className="text-indigo-700 underline" href="#editor-operations">Ir a Operación y costos</a>
      {failed ? <p role="alert">No se pudo cargar el directorio. <button type="button" onClick={retry}>Reintentar</button></p>
        : !directory ? <p role="status">Cargando proveedores…</p>
        : form.addons.map((item, index) => <AddonProviderTerms key={item.id} form={{ ...form, directory }}
          item={item} readOnly={disabled} rowTitle={`${index + 1}. ${item.title.trim() || 'Adicional sin título'}`} />)}
      <p className="text-xs">Los cambios se aplican al guardar la excursión, incluidas las reservas anteriores.</p>
    </div>}
  </div>;
}

export default function AddonProviderTerms({ form, item, readOnly = false, rowTitle }: {
  form: PackageFormProps; item: AddonFormItem; readOnly?: boolean; rowTitle?: string;
}) {
  const { directory, failed, retry } = useDirectory(form);
  const operations = form.watch('operations') ?? EMPTY_PACKAGE_OPERATIONS;
  const terms = operations.addonProviders ?? [];
  const term = terms.find(row => row.addonId === item.id);
  const linked = new Set(operations.providers.map(row => row.providerId).filter(Boolean));
  const providers = directory?.filter(row => row.kind === 'provider' && row.active && linked.has(row.id)) ?? [];
  const selected = providers.find(row => row.id === term?.providerId);
  const savedName = directory?.find(row => row.kind === 'provider' && row.id === term?.providerId)?.name;
  const save = (providerId: string, percent: number) => {
    const next = terms.filter(row => row.addonId !== item.id && form.addons.some(addon => addon.id === row.addonId));
    if (providerId) next.push({ addonId: item.id, providerId, percent });
    form.setValue('operations', { ...operations, addonProviders: next }, { shouldDirty: true, shouldValidate: true });
  };
  const price = Math.round(item.price * 100);
  const points = Math.round((term?.percent ?? 0) * 100);
  const valid = !!term && points >= 0 && points <= 10000 && points / 100 === term.percent;
  const cost = Math.floor(price / 10000) * points + Math.round((price % 10000) * points / 10000);
  const currency = form.watch('moneda') || 'ARS';
  const money = (amount: number) => `${currency} ${(amount / 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;
  const percent = (n: number) => `${(n / 100).toLocaleString('es-AR')}%`;
  const empty = directory && !providers.length && !term;
  const manage = <a href="#editor-operations" className="inline-flex items-center gap-1 font-medium text-indigo-700 underline underline-offset-2">
    Ir a Operación y costos <ArrowRight size={14} aria-hidden="true" />
  </a>;
  return <section aria-label={rowTitle || 'Configuración del proveedor'} className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-900">
    <div className="flex items-center gap-2 font-semibold break-words">{rowTitle || <><Truck size={18} aria-hidden="true" />Proveedor del adicional</>}</div>
    {failed ? <p role="alert">No se pudo cargar el directorio. <button type="button" className="underline" onClick={retry}>Reintentar</button></p>
      : !directory ? <p role="status">Cargando proveedores…</p>
      : readOnly ? <strong>{term ? savedName ?? 'Proveedor no disponible' : 'Sin proveedor propio'}</strong>
      : empty ? <div className="space-y-2 text-slate-600">
        <p>{linked.size ? 'No hay proveedores activos vinculados.' : 'Todavía no hay proveedores vinculados a esta excursión.'} Agregá uno para asignarle este servicio.</p>
        {!rowTitle && manage}
      </div> : <>
        <AdminCatalogSelect label="Proveedor del adicional" value={term?.providerId ?? ''}
          valueLabel={savedName ?? 'Proveedor no disponible'}
          options={[{ value: '', label: 'Sin proveedor propio', detail: 'Se incluye en la base de la excursión' },
            ...providers.map(row => ({ value: row.id, label: row.name, detail: row.taxId }))]}
          onValueChange={id => save(id, term?.percent ?? 100)} />
        {!rowTitle && <p className="text-xs text-slate-600">Solo proveedores activos de esta excursión. {manage}</p>}
      </>}
    {term && directory && !selected && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">
      {savedName ?? 'El proveedor guardado'} ya no está disponible para esta excursión. Revisá la vinculación o elegí otra opción antes de guardar.
    </p>}
    {term ? <>
      {!readOnly && <label className="grid gap-1.5 font-medium">Porcentaje a pagar al proveedor
        <span className="relative block">
          <input aria-label="Porcentaje a pagar al proveedor (%)" aria-invalid={!valid} inputMode="decimal"
            className="block min-h-10 w-full rounded-lg border border-slate-300 px-3 pr-10 tabular-nums" type="number" min={0} max={100} step="0.01" required
            value={Number.isFinite(term.percent) ? term.percent : ''}
            onChange={event => save(term.providerId, event.currentTarget.valueAsNumber)} />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-500">%</span>
        </span>
      </label>}
      {valid && rowTitle ? <p className="text-xs tabular-nums">Pago: <strong>{money(cost)}</strong> · Ganancia BAFT: <strong>{money(price - cost)}</strong></p>
      : valid ? <div className="space-y-2 rounded-lg bg-slate-50 p-3 tabular-nums">
        <div className="flex flex-wrap justify-between gap-1"><span>Precio de venta</span><strong>{money(price)}</strong></div>
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-emerald-600">
          <div className="h-full bg-indigo-600" style={{ width: `${term.percent}%` }} />
        </div>
        <div className="flex flex-wrap justify-between gap-1 text-indigo-800"><span>Proveedor · {percent(points)}</span><strong>{money(cost)}</strong></div>
        <div className="flex flex-wrap justify-between gap-1 text-emerald-800"><span>Ganancia BAFT · {percent(10000 - points)}</span><strong>{money(price - cost)}</strong></div>
      </div> : <p role="alert" className="text-red-700">Ingresá un porcentaje de 0 a 100 con hasta dos decimales.</p>}
      {!readOnly && !rowTitle && <div className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
        <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
        <p>El porcentaje se aplica también a reservas anteriores. Los descuentos se reparten proporcionalmente.</p>
      </div>}
    </> : !empty && <p className="text-sm text-slate-600">Este adicional se incluye en el cálculo de la excursión.</p>}
  </section>;
}
