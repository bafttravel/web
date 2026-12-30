'use client';

import { useState } from 'react';
import { ChevronDown, Link2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { addonName, type AddonAssignment, type GlobalAddonInput } from '@/lib/operations/global-addons';
import { MAX_PACKAGE_ADDONS } from '@/lib/packages/package-addons';
import { normalizeCatalogSearch } from './AdminCatalogSelect';
import { amounts, getDestinations, localOrigin, localService, salePrice, scopeLabel, type LocalEntry } from './addon-catalog';
import type { DirectoryState } from './ReservationAddonServices';

type Exceptions = Pick<AddonAssignment, 'price' | 'overrides'>;
export function LinkExceptions({ service, directory, terms, change }: {
  service: GlobalAddonInput; directory: DirectoryState; terms: Exceptions; change: (patch: Partial<Exceptions>) => void;
}) {
  const price = terms.price ?? service.price;
  return <div className="space-y-3 border-t border-slate-200 pt-3">
    <p className="text-xs text-slate-600">Desmarcá una excepción para volver al valor global.</p>
    <label className="flex items-center gap-2"><input type="checkbox" checked={terms.price !== undefined}
      onChange={e => change({ price: e.target.checked ? service.price : undefined })} />
      Precio propio · Global: {salePrice(service.price, service.currency)}</label>
    {terms.price !== undefined && <Input aria-label="Precio propio de la excursión" type="number" inputMode="decimal"
      min="0.01" max={999999999} step="0.01" value={terms.price || ''} required onChange={e => change({ price: Number(e.target.value) })} />}
    {service.providers.map(({ providerId, percent }) => {
      const saved = terms.overrides.find(t => t.providerId === providerId);
      const name = directory.parties.get(providerId)?.name || 'Proveedor';
      const override = (value?: number) => change({ overrides: [...terms.overrides.filter(t => t.providerId !== providerId),
        ...(value !== undefined ? [{ providerId, percent: value }] : [])] });
      const rate = saved?.percent ?? percent;
      const { cost, profit } = amounts(price, rate, service.currency);
      return <div key={providerId} className="space-y-2">
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!saved}
          onChange={e => override(e.target.checked ? percent : undefined)} />Porcentaje propio de {name} · Global: {percent}%</label>
        {saved && <Input type="number" aria-label={`Porcentaje propio de ${name}`} inputMode="decimal" min={0} max={100}
          step="0.01" required value={Number.isFinite(saved.percent) ? saved.percent : ''} onChange={e => override(e.target.valueAsNumber)} />}
        {rate >= 0 && rate <= 100 && price > 0 && <p className="text-xs text-indigo-950">Proveedor: {cost} · Ganancia bruta BAFT: {profit}</p>}
      </div>;
    })}
  </div>;
}

export default function AddonAssignments({ service, directory, selected, change, convert }: {
  service: GlobalAddonInput; directory: DirectoryState; selected: Map<string, AddonAssignment>;
  change: (items: Map<string, AddonAssignment>) => void; convert?: LocalEntry;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const sameName = new Map<string, LocalEntry[]>();
  const name = addonName(service.title);
  for (const entry of directory.entries) if (name && addonName(entry.addon.title) === name)
    sameName.set(entry.packageId, [...sameName.get(entry.packageId) ?? [], entry]);
  const options = getDestinations(directory).filter(pkg => pkg.id !== convert?.packageId).map(pkg => {
    const matches = sameName.get(pkg.id) ?? [];
    const saved = !!selected.get(pkg.id)?.expected;
    const local = !saved && pkg.currency === service.currency && matches.length === 1 &&
      !directory.excursions.get(pkg.id)?.addonLinks?.some(t => t.addonId === matches[0].addon.id) ? matches[0] : undefined;
    const reason = saved ? '' : pkg.currency !== service.currency ? `Moneda ${pkg.currency}` :
      matches.length ? 'Ya existe ese nombre' : pkg.count >= MAX_PACKAGE_ADDONS ? 'Sin espacio · 20 adicionales' : '';
    return { ...pkg, reason, local };
  });
  const compatible = options.filter(t => !t.reason);
  const filtered = options.filter(t => (!onlySelected || selected.has(t.id)) &&
    normalizeCatalogSearch(`${t.title} ${t.currency}`).includes(normalizeCatalogSearch(query)));
  const update = (id: string, patch?: Partial<AddonAssignment>) => {
    const next = new Map(selected);
    if (patch) next.set(id, { packageId: id, enabled: true, overrides: [], ...selected.get(id), ...patch });
    else next.delete(id);
    change(next);
  };
  const saved = [...selected.values()].filter(t => t.expected);
  return <section className="min-w-0 space-y-3 border-t border-slate-200 pt-5">
    <div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><Link2 size={17} />Excursiones vinculadas</h3>
      <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-900">{selected.size + Number(!!convert)}</span></div>
    {convert && <p className="rounded-lg bg-indigo-50 p-3 text-xs text-indigo-950">Se vinculará a su excursión de origen: <b>{convert.packageTitle}</b>.</p>}
    <p className="text-xs text-slate-600">{saved.length ? 'Los vínculos guardados conservan el historial. En Condiciones podés ocultar el servicio de la web.'
      : convert ? 'También podés ofrecerlo en otras excursiones.' : 'Podés guardar sin vincular y elegir las excursiones más adelante.'}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" disabled={!compatible.some(t => !selected.has(t.id))}
        onClick={() => {
          const next = new Map(selected);
          for (const { id } of compatible) if (!next.has(id)) next.set(id, { packageId: id, enabled: true, overrides: [] });
          change(next);
        }}>Todas las compatibles ({compatible.length})</Button>
      <Button type="button" size="sm" variant="ghost" disabled={saved.length === selected.size}
        onClick={() => { change(new Map(saved.map(row => [row.packageId, row]))); setOnlySelected(false); }}>
        {saved.length || convert ? 'Quitar nuevas' : 'Sin vincular'}</Button>
    </div>
    <div className="relative"><Search className="pointer-events-none absolute left-3 top-3 text-slate-400" size={16} />
      <Input aria-label="Buscar excursiones para vincular" placeholder="Buscar excursiones…" style={{ paddingLeft: 36 }}
        value={query} onChange={e => setQuery(e.target.value)} /></div>
    <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={onlySelected}
      onChange={e => setOnlySelected(e.target.checked)} />Solo seleccionadas ({selected.size})</label>
    <div className="max-h-[min(52dvh,30rem)] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
      {filtered.map(pkg => {
        const row = selected.get(pkg.id);
        const open = expanded === pkg.id;
        const local = pkg.local;
        const current = local && localService(local, directory);
        const missing = current?.providers.filter(t => !service.providers.some(p => p.providerId === t.providerId)) ?? [];
        return <div key={pkg.id} className={`space-y-3 p-3 ${row ? 'bg-indigo-50/50' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input type="checkbox" aria-label={`Vincular ${pkg.title}`} checked={!!row} disabled={!!row?.expected || !!pkg.reason && !row}
                onChange={e => update(pkg.id, e.target.checked ? {} : undefined)} />
              <span className="min-w-0 break-words">{pkg.title}<small className="block text-xs font-normal text-slate-600">
                {row ? `${salePrice(row.price ?? service.price, service.currency)} · ${row.enabled ? 'Visible' : 'Oculto'} en web` : pkg.reason || pkg.currency}
                {pkg.visible === false && ' · Excursión oculta'}
                {row && (row.price !== undefined || row.overrides.length > 0) && ' · Personalizado'}
              </small></span>
            </label>
            {row && <Button type="button" size="sm" variant="ghost" aria-expanded={open}
              aria-label={`Condiciones de ${pkg.title}`} onClick={() => setExpanded(open ? '' : pkg.id)}>
              Condiciones<ChevronDown className={open ? 'rotate-180' : ''} size={14} /></Button>}
          </div>
          {current && local && <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-950">
            <p><b>Existente: {current.title}</b> · {salePrice(current.price, current.currency)} · {scopeLabel(current.scope)}</p>
            <p>{current.providers.map(t => `${directory.parties.get(t.providerId)?.name ?? 'Proveedor'} ${t.percent}%`).join(' · ') || 'Tarifa habitual de la excursión'}</p>
            <p>Al vincularlo conserva su identidad, imagen e historial. Usará la aplicación y los proveedores globales. Las diferencias de precio y porcentaje se proponen como excepciones.</p>
            {missing.length > 0 && <p>Agregá al global: {missing.map(t => directory.parties.get(t.providerId)?.name || t.providerId).join(', ')}.</p>}
            {!row && <Button size="sm" type="button" variant="outline" disabled={!!missing.length} onClick={() => {
              const origin = localOrigin(local, directory);
              update(pkg.id, { adopt: { addonId: origin.addonId, expected: origin.expected }, enabled: current.active,
                ...(current.price > 0 && current.price !== service.price && { price: current.price }),
                overrides: current.providers.filter(rate => service.providers.find(t => t.providerId === rate.providerId)?.percent !== rate.percent) });
              setExpanded(pkg.id);
            }}>Vincular el existente</Button>}
          </div>}
          {row && open && <>
            <label className="flex items-center gap-2"><input type="checkbox" checked={row.enabled}
              onChange={e => update(pkg.id, { enabled: e.target.checked })} />Mostrar en la web de esta excursión</label>
            <LinkExceptions directory={directory} service={service} terms={row} change={patch => update(pkg.id, patch)} />
          </>}
        </div>;
      })}
      {!filtered.length && <p className="p-4 text-sm text-slate-600">No hay excursiones para mostrar con esta selección.</p>}
    </div>
    <p className="text-xs text-slate-500">Las nuevas vinculaciones se ofrecen en la web al guardar si el servicio y la excursión están activos.</p>
  </section>;
}
