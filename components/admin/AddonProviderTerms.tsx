'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, Info, Truck } from 'lucide-react';
import type { PackageFormProps } from './PackageForm';
import type { AddonFormItem } from '@/lib/packages/package-addons';
import { EMPTY_PACKAGE_OPERATIONS, type Counterparty } from '@/lib/operations/types';
import { operationsFetch } from '@/lib/operations/client';
import { providerRuleForCurrency } from '@/lib/operations/provider-terms';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';
import { providerSplit } from '@/lib/operations/calculations';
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
        <span className="block text-xs">{assigned} de {form.addons.length} con tarifas personalizadas</span>
      </span>
      <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
    </button>
    {open && <div className="space-y-2 px-3 pb-3 text-sm">
      <p>En cada reserva se aplica solo la tarifa del proveedor elegido. Los demás importes son alternativas.</p>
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
  const custom = terms.filter(row => row.addonId === item.id);
  const linked = new Set(operations.providers.map(row => row.providerId).filter(Boolean));
  const providers = directory?.filter(row => row.kind === 'provider' && row.active && linked.has(row.id)) ?? [];
  const save = (providerId: string, percent?: number) => {
    const next = terms.filter(row => (row.addonId !== item.id || row.providerId !== providerId) && form.addons.some(addon => addon.id === row.addonId));
    if (percent !== undefined) next.push({ addonId: item.id, providerId, percent });
    form.setValue('operations', { ...operations, addonProviders: next }, { shouldDirty: true, shouldValidate: true });
  };
  const price = Math.round(item.price * 100);
  const currency = form.watch('moneda') || 'ARS';
  const money = (amount: number) => `${currency} ${(amount / 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;
  const percent = (n: number) => `${(n / 100).toLocaleString('es-AR')}%`;
  const manage = <a href="#editor-operations" className="inline-flex items-center gap-1 font-medium text-indigo-700 underline underline-offset-2">
    Ir a Operación y costos <ArrowRight size={14} aria-hidden="true" />
  </a>;
  return <section aria-label={rowTitle || 'Configuración del proveedor'} className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
      <span className="flex items-center gap-2 break-words">{rowTitle || <><Truck size={18} aria-hidden="true" />Tarifas por proveedor</>}</span>
      <span className="text-xs text-slate-600">Venta: {money(price)}</span>
    </div>
    {!rowTitle && <p className="text-xs leading-relaxed text-slate-600">Se aplica solo la tarifa del proveedor elegido en la reserva. La tarifa habitual incluye el adicional en el cálculo de la excursión.</p>}
    {failed ? <p role="alert">No se pudo cargar el directorio. <button type="button" className="underline" onClick={retry}>Reintentar</button></p>
      : !directory ? <p role="status">Cargando proveedores…</p>
      : !providers.length ? <p>{linked.size ? 'No hay proveedores activos vinculados.' : 'Todavía no hay proveedores vinculados a esta excursión.'}</p>
      : providers.map(({ id, name }) => {
        const term = custom.find(row => row.providerId === id);
        const rule = providerRuleForCurrency(operations.providers.find(row => row.providerId === id), currency);
        const usual = rule?.type === 'percent' ? providerSplit(rule, price, 1, currency).amount : null;
        const points = Math.round((term ? term.percent : rule?.type === 'percent' ? 100 - rule.value : 100) * 100);
        const valid = points >= 0 && points <= 10000 && (!term || points / 100 === term.percent);
        const cost = term ? Math.floor(price / 10000) * points + Math.round((price % 10000) * points / 10000) : usual;
        return <div key={id} role="group" aria-label={name} className="space-y-2 border-t border-slate-200 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="break-words">{name}</strong>
            {readOnly ? <span>{term ? 'Personalizada' : 'Habitual'}</span> :
              <select className="max-w-full rounded-lg border border-slate-300 px-2 py-2 text-sm" aria-label={`Tarifa de ${name}`}
                value={term ? 'custom' : 'usual'} onChange={e => save(id, e.target.value === 'custom' ? points / 100 : undefined)}>
                <option value="usual">Tarifa habitual</option>
                <option value="custom">Personalizada</option>
              </select>}
          </div>
      {term && !readOnly && <label className="grid gap-1.5 font-medium">Porcentaje a pagar al proveedor
        <span className="relative block">
          <input aria-label="Porcentaje a pagar al proveedor (%)" aria-invalid={!valid} inputMode="decimal"
            className="block min-h-10 w-full rounded-lg border border-slate-300 px-3 pr-10 tabular-nums" type="number" min={0} max={100} step="0.01" required
            value={Number.isFinite(term.percent) ? term.percent : ''}
            onChange={event => save(term.providerId, event.currentTarget.valueAsNumber)} />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-500">%</span>
        </span>
      </label>}
      {cost === null ? <p className="text-xs text-slate-600">{rule ? `Comisión BAFT: ${providerRuleLabel(rule)}. Se calcula una vez sobre la reserva.` : `Falta configurar la tarifa en ${currency}.`}</p>
      : valid && rowTitle ? <p className="text-xs tabular-nums">Pago ({percent(points)}): <strong>{money(cost)}</strong> · Ganancia BAFT: <strong>{money(price - cost)}</strong></p>
      : valid ? <div className="space-y-2 rounded-lg bg-slate-50 p-3 tabular-nums">
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-emerald-600">
          <div className="h-full bg-indigo-600" style={{ width: `${points / 100}%` }} />
        </div>
        <div className="flex flex-wrap justify-between gap-1 text-indigo-800"><span>Proveedor · {percent(points)}</span><strong>{money(cost)}</strong></div>
        <div className="flex flex-wrap justify-between gap-1 text-emerald-800"><span>Ganancia BAFT · {percent(10000 - points)}</span><strong>{money(price - cost)}</strong></div>
      </div> : <p role="alert" className="text-red-700">Ingresá un porcentaje de 0 a 100 con hasta dos decimales.</p>}
        </div>;
      })}
    {directory && custom.filter(t => !providers.some(p => p.id === t.providerId)).map(t =>
      <p key={t.providerId} role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">
        {directory.find(p => p.id === t.providerId)?.name ?? 'Proveedor guardado'} no disponible ({t.percent}%).
        {!readOnly && <button type="button" className="underline" onClick={() => save(t.providerId)}>Quitar tarifa</button>}
      </p>)}
    {!readOnly && !rowTitle && manage}
    {!readOnly && !rowTitle && <div className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
        <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
        <p>El porcentaje se aplica también a reservas anteriores. Los descuentos se reparten proporcionalmente.</p>
      </div>}
  </section>;
}
