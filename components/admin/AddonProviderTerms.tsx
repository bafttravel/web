'use client';

import { useState } from 'react';
import { ArrowRight, ChevronDown, Info, Truck } from 'lucide-react';
import type { PackageFormProps } from './PackageForm';
import type { AddonFormItem } from '@/lib/packages/package-addons';
import { EMPTY_PACKAGE_OPERATIONS } from '@/lib/operations/types';
import { providerRuleForCurrency } from '@/lib/operations/provider-terms';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';
import { providerSplit } from '@/lib/operations/calculations';
import AdminCatalogSelect from './AdminCatalogSelect';
import { LinkedAddonTerms } from './ExcursionGlobalAddons';

export function AddonProviderList({ form, disabled }: { form: PackageFormProps; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const { directory, directoryError: failed, retryDirectory: retry } = form;
  const terms = form.watch('operations')?.addonProviders ?? [];
  if (form.addons.length < 2) return null;
  const assigned = form.addons.filter(item => terms.some(term => term.addonId === item.id && term.providerId)).length;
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
      <p>Para cada servicio elegí si lo presta el proveedor principal o una empresa independiente.</p>
      <a className="text-indigo-700 underline" href="#editor-operations">Ir a Operación y costos</a>
      {failed && !directory ? <p role="alert">No se pudo cargar el directorio. <button type="button" onClick={retry}>Reintentar</button></p>
        : !directory ? <p role="status">Cargando proveedores…</p>
        : form.addons.map((item, index) => <AddonProviderTerms key={item.id} form={form}
          item={item} readOnly={disabled} rowTitle={`${index + 1}. ${item.title.trim() || 'Adicional sin título'}`} />)}
      <p className="text-xs">Los cambios se aplican al guardar la excursión, incluidas las reservas anteriores.</p>
    </div>}
  </div>;
}

export default function AddonProviderTerms({ form, item, readOnly = false, rowTitle }: {
  form: PackageFormProps; item: AddonFormItem; readOnly?: boolean; rowTitle?: string;
}) {
  const { directory, directoryError: failed, retryDirectory: retry } = form;
  const operations = form.watch('operations') ?? EMPTY_PACKAGE_OPERATIONS;
  const link = operations.addonLinks?.find(row => row.addonId === item.id);
  if (link) return <LinkedAddonTerms form={form} item={item} link={link} readOnly={readOnly} rowTitle={rowTitle} />;
  const terms = operations.addonProviders ?? [];
  const custom = terms.filter(row => row.addonId === item.id);
  const linked = new Set(operations.providers.map(row => row.providerId).filter(Boolean));
  const independent = custom.some(row => row.independent);
  const active = directory?.filter(row => row.kind === 'provider' && row.active) ?? [];
  const providers = active.filter(row => independent ? custom.some(t => t.providerId === row.id) : linked.has(row.id));
  const replace = (rows: typeof custom) => {
    const next = terms.filter(row => row.addonId !== item.id && form.addons.some(addon => addon.id === row.addonId));
    form.setValue('operations', { ...operations, addonProviders: [...next, ...rows] }, { shouldDirty: true, shouldValidate: true });
  };
  const save = (providerId: string, percent?: number) => {
    const next = custom.filter(row => row.providerId && row.providerId !== providerId);
    if (percent !== undefined) next.push({ addonId: item.id, providerId, percent, ...(independent && { independent: true }) });
    if (independent && !next.length) next.push({ addonId: item.id, independent: true, providerId: '', percent: 100 });
    replace(next);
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
    {readOnly ? <strong>{independent ? 'Proveedor independiente' : 'Proveedor de la excursión'}</strong> :
      <label className="grid gap-1 font-medium">¿Quién presta este servicio?
        <select className="min-h-10 w-full min-w-0 rounded-lg border bg-white px-2" value={independent ? 'independent' : 'main'}
          onChange={event => {
            if (custom.some(t => t.providerId) && !window.confirm('Al cambiar la modalidad se reemplazarán las tarifas de este adicional al guardar. ¿Continuar?')) return;
            replace(event.target.value === 'independent' ? [{ addonId: item.id, independent: true, providerId: '', percent: 100 }] : []);
          }}>
          <option value="main">Proveedor de la excursión</option>
          <option value="independent">Proveedor independiente</option>
        </select>
      </label>}
    <p className="text-xs leading-relaxed text-slate-600">{independent
      ? 'Con una sola opción se asigna automáticamente. Si agregás más, se elige una al reservar, incluso al importar el servicio.'
      : 'Se aplica la tarifa del proveedor elegido para la excursión. La habitual incluye el adicional en la base de la excursión.'}</p>
    {independent && !readOnly && directory && <div className="space-y-1">
      <AdminCatalogSelect label="Agregar proveedor independiente" value="" placeholder="Buscar en todos los proveedores…" disabled={custom.length >= 30}
        options={active.filter(p => !custom.some(t => t.providerId === p.id)).map(p => ({ value: p.id, label: p.name, detail: p.taxId }))}
        onValueChange={id => { if (id) save(id, 100); }} />
      {!custom.some(t => t.providerId) && <p className="text-xs text-amber-800">Agregá al menos un proveedor activo para guardar.</p>}
      {custom.length >= 30 && <p className="text-xs text-slate-600">Llegaste al máximo de 30 proveedores para este servicio.</p>}
    </div>}
    {failed && <p role="alert">No se pudo actualizar el directorio. <button type="button" className="underline" onClick={retry}>Reintentar</button></p>}
    {!directory ? !failed && <p role="status">Cargando proveedores…</p>
      : !providers.length ? !independent && <p>{linked.size ? 'No hay proveedores activos vinculados.' : 'Todavía no hay proveedores vinculados a esta excursión.'}</p>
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
            {independent ? !readOnly && <button type="button" className="text-xs text-rose-700 underline" onClick={() => save(id)}>Quitar proveedor</button>
              : readOnly ? <span>{term ? 'Personalizada' : 'Habitual'}</span> :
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
    {directory && custom.filter(t => t.providerId && !providers.some(p => p.id === t.providerId)).map(t =>
      <p key={t.providerId} role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">
        {directory.find(p => p.id === t.providerId)?.name ?? 'Proveedor guardado'} no disponible ({t.percent}%).
        {!readOnly && <button type="button" className="underline" onClick={() => save(t.providerId)}>Quitar tarifa</button>}
      </p>)}
    {!readOnly && !rowTitle && !independent && manage}
    {!readOnly && !rowTitle && <div className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
        <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
        <p>El porcentaje se aplica también a reservas anteriores. Los descuentos se reparten proporcionalmente.</p>
      </div>}
  </section>;
}
