'use client';

import { useMemo, useState } from 'react';
import Image from 'next/image';
import { ArrowUpRight, Copy, Filter, Globe2, History, Layers, Link2, Link2Off, MapPin, PauseCircle, Pencil, Plus, RefreshCw, Search, Star, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { operationsFetch } from '@/lib/operations/client';
import type { AddonHistory, ManualHistoryItem } from '@/lib/operations/addon-history';
import { globalAddonSchema, type AddonLink, type GlobalAddon, type GlobalAddonInput } from '@/lib/operations/global-addons';
import AdminCatalogSelect, { normalizeCatalogSearch } from './AdminCatalogSelect';
import { AddonDirectoryStatus, useAddonDirectory, type DirectoryState } from './ReservationAddonServices';
import AddonEditor from './AddonEditor';
import { actionRow, AddonActionDialog, AddonTrash, type CatalogAction } from './AddonActions';
import { amounts, commercialRows, emptyService, getDestinations, localService, salePrice, scopeLabel, type EditorStart, type LocalEntry } from './addon-catalog';

type Row = {
  key: string; service: GlobalAddonInput; global?: GlobalAddon; local?: LocalEntry; manual?: ManualHistoryItem;
  links: { id: string; title: string; price: number; hidden: boolean; link?: AddonLink }[];
  image?: string;
};

function catalogRows(directory: DirectoryState) {
  const globals = new Map<string, Row>(directory.globals.map(item => [item.id, {
    key: `global:${item.id}`, global: item, service: item, links: [],
  }]));
  const locals: Row[] = [];
  for (const entry of directory.entries) {
    const { packageId, packageTitle, addon } = entry;
    const link = directory.excursions.get(packageId)?.addonLinks?.find(t => t.addonId === addon.id);
    const origin = { id: packageId, title: packageTitle, price: addon.price, hidden: addon.enabled === false, link };
    const global = link && globals.get(link.globalId);
    if (global) {
      global.links.push(origin);
      if (!global.image && addon.image) global.image = addon.image;
    }
    else locals.push({ key: `pkg:${packageId}:${addon.id}`, service: localService(entry, directory), local: entry, links: [origin] });
  }
  return [...globals.values(), ...locals].sort((a, b) => Number(b.service.favorite) - Number(a.service.favorite) ||
    (b.global?.uses ?? 0) - (a.global?.uses ?? 0) || a.service.title.localeCompare(b.service.title, 'es'));
}

function historyRow(item: ManualHistoryItem): Row {
  const { title, price, scope, currency, providers } = item;
  return { key: `manual:${item.reservationId}:${item.index}`, manual: item,
    service: { ...emptyService, title, price, scope, currency: globalAddonSchema.shape.currency.safeParse(currency).data ?? 'ARS', providers },
    links: [{ id: item.packageId, title: item.packageTitle, price, hidden: false }] };
}

const metrics = [
  { id: 'all', label: 'Total', icon: Layers, matches: () => true },
  { id: 'global', label: 'Globales', icon: Globe2, matches: (r: Row) => !!r.global },
  { id: 'exclusive', label: 'Exclusivos', icon: MapPin, matches: (r: Row) => !!r.local?.addon.exclusive },
  { id: 'legacy', label: 'Locales', icon: Copy, matches: (r: Row) => !!r.local && !r.local.addon.exclusive },
  { id: 'unlinked', label: 'Sin vincular', icon: Link2Off, matches: (r: Row) => !r.links.length },
  { id: 'inactive', label: 'Inactivos', icon: PauseCircle, matches: (r: Row) => !r.service.active },
];
const noFilters = { status: '', provider: '', excursion: '', currency: '', scope: '' };

function ProviderSummary({ service, providers, manual }: { service: GlobalAddonInput; providers: ReturnType<typeof commercialRows>; manual: boolean }) {
  const { price, currency } = service;
  if (!providers.length) return <span className="text-xs text-slate-500">{manual ? 'Sin tarifa independiente' : 'Tarifa de la excursión'}</span>;
  const detail = ({ id, name, percent, active, usual, usualAmounts }: typeof providers[number]) => {
    const data = usualAmounts ?? (percent !== undefined && amounts(price, percent, currency));
    return <div key={id} className="min-w-0 break-words text-xs">
      <div className="font-medium text-slate-800">{name}{percent !== undefined && <> · <b>{percent}%</b></>}{usual && ' · Habitual'}{!active && ' · Inactivo'}</div>
      {data ? <p className="mt-0.5 tabular-nums text-slate-600">Costo {data.cost} · <span className="font-medium text-emerald-800">BAFT {data.profit}</span></p> :
        <p className="mt-0.5 text-slate-500">Se calcula con la excursión</p>}
    </div>;
  };
  return <div className="space-y-2">{providers.slice(0, 2).map(detail)}
    {providers.length > 2 && <details className="space-y-2">
      <summary className="cursor-pointer text-xs font-medium text-indigo-800">Otros {providers.length - 2} proveedores</summary>
      {providers.slice(2).map(detail)}
    </details>}</div>;
}

export default function GlobalAddonsManager({ getToken }: { getToken?: () => Promise<string> }) {
  const directory = useAddonDirectory(true, getToken);
  const [query, setQuery] = useState('');
  const [metric, setMetric] = useState('all');
  const [filters, setFilters] = useState(noFilters);
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(30);
  const [editor, setEditor] = useState<{ initial?: EditorStart }>();
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<AddonHistory>();
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [view, setView] = useState('catalog');
  const manual = view === 'manual';
  const trash = view === 'trash';
  const [selection, setSelection] = useState<string[]>([]);
  const [action, setAction] = useState<CatalogAction>();
  const catalog = useMemo(() => catalogRows(directory), [directory]);
  const destinations = useMemo(() => getDestinations(directory), [directory]);
  const candidates = catalog.flatMap(r => r.local ? [r.local] : []);
  const source = useMemo(() => (manual ? (history?.manual ?? []).map(historyRow) : catalog).map(row => {
    const { service, links } = row;
    const link = filters.excursion && links.find(t => t.id === filters.excursion)?.link;
    const display = link ? { ...service, price: link.price ?? service.price,
      providers: service.providers.map(p => link.overrides?.find(t => t.providerId === p.providerId) ?? p) } : service;
    const providers = commercialRows(display, directory, row.local);
    const search = normalizeCatalogSearch([service.title, service.description, service.currency, service.price, salePrice(service.price, service.currency),
      ...links.map(t => `${t.title} ${t.price} ${salePrice(t.price, service.currency)}`), ...providers.map(t => t.name), row.manual?.date].join(' '));
    return { ...row, display, providers, search, custom: !!link && (link.price != null || !!link.overrides?.length) };
  }), [manual, history, catalog, directory, filters.excursion]);
  const words = normalizeCatalogSearch(query).split(' ');
  const category = metrics.find(t => t.id === metric) ?? metrics[0];
  const rows = source.filter(row => {
    const { service, links, providers } = row;
    if (!manual && !category.matches(row)) return false;
    if (filters.status && (filters.status === 'favorites' ? !service.favorite : service.active !== (filters.status === 'active'))) return false;
    if (filters.provider && !providers.some(t => t.id === filters.provider)) return false;
    if (filters.excursion && !links.some(t => t.id === filters.excursion)) return false;
    if (filters.currency && service.currency !== filters.currency || filters.scope && service.scope !== filters.scope) return false;
    return words.every(word => row.search.includes(word));
  });
  const filterCount = Object.values(filters).filter(Boolean).length;
  const selected = rows.filter(t => selection.includes(t.key));
  const filter = (patch: Partial<typeof noFilters>) => { setSelection([]); setFilters({ ...filters, ...patch }); setLimit(30); };
  const reset = () => { setSelection([]); setFilters(noFilters); setMetric('all'); setQuery(''); setLimit(30); };
  const act = (type: 'activate' | 'deactivate' | 'trash', items: Row[]) => {
    const affected = items.filter(t => type === 'trash' || t.service.active !== (type === 'activate'));
    setAction({ type, rows: affected.map(t => actionRow(directory, t.global, t.local)) });
  };
  const refresh = () => {
    setAction(undefined); setEditor(undefined); setSelection([]); setHistory(undefined); directory.retry();
  };
  const loadHistory = async () => {
    if (loadingHistory) return;
    setLoadingHistory(true); setHistoryError(false);
    try {
      const data = await operationsFetch<AddonHistory>('/api/admin/reservation-addons?history=1', {}, getToken);
      if (!Array.isArray(data.manual) || !data.uses) throw new Error();
      setHistory(data);
    } catch { setHistoryError(true); }
    finally { setLoadingHistory(false); }
  };
  const open = (initial: EditorStart) => setEditor({ initial });
  const edit = (row: Row, showLinks = false) => open({ original: row.global, local: row.local, service: row.service, showLinks });
  const favorite = async (item: GlobalAddon) => {
    if (busy) return;
    setBusy(true);
    try {
      await operationsFetch('/api/admin/reservation-addons', { method: 'POST', body: JSON.stringify({
        id: item.id, version: item.version, service: { ...globalAddonSchema.parse(item), favorite: !item.favorite },
      }) }, getToken);
      directory.retry();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo actualizar el favorito.'); }
    finally { setBusy(false); }
  };
  const disabled = !directory.ready || busy;
  return <div className="admin-directory addon-directory @container min-w-0 space-y-5">
    <header className="admin-page-heading flex flex-wrap items-center justify-between gap-4">
      <div><p className="admin-eyebrow">Operación · Catálogo de servicios</p><h1>Adicionales</h1>
        <p>Gestioná precios, proveedores y excursiones desde un solo lugar.</p></div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={disabled || !candidates.length} onClick={() => setEditor({})}><ArrowUpRight size={16} />Convertir existente</Button>
        <Button disabled={disabled} onClick={() => open({ service: emptyService })}><Plus size={16} />Nuevo adicional</Button>
      </div>
    </header>
    <div className="grid grid-cols-3 gap-2 @3xl:grid-cols-6" aria-label="Resumen de adicionales">
      {metrics.map(({ id, label, icon: Icon, matches }) => {
        const active = view === 'catalog' && metric === id;
        return <button key={id} type="button" aria-pressed={active}
          onClick={() => {
            setView('catalog'); setSelection([]); setMetric(id); setLimit(30);
            if (id === 'all') reset();
            if (id === 'inactive') filter({ status: '' });
            if (id === 'unlinked') filter({ excursion: '' });
          }}
          className={`min-w-0 cursor-pointer rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-indigo-600 ${
            active ? 'border-[#142757] bg-[#142757] text-white' : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300'}`}>
          <span className="addon-total flex items-center justify-between gap-1 font-semibold tabular-nums">
            {directory.ready ? catalog.filter(matches).length : '—'}<Icon aria-hidden size={16} className={active ? 'text-indigo-200' : 'text-slate-400'} /></span>
          <span className={`mt-1 block text-xs ${active ? 'text-indigo-100' : 'text-slate-600'}`}>{label}</span>
        </button>;
      })}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200">
      <div className="flex min-w-0 items-stretch gap-3 @xl:gap-5">
        {[{ label: 'Catálogo', id: 'catalog', icon: Layers }, { label: 'Historial de manuales', id: 'manual', icon: History },
          { label: 'Papelera', id: 'trash', icon: Trash2 }].map(({ label, id, icon: Icon }) =>
          <button key={id} type="button" aria-pressed={view === id} onClick={() => {
            setView(id); reset(); if (id === 'manual' && !history) void loadHistory();
          }} className={`flex cursor-pointer items-center gap-1.5 border-b-2 py-3 text-xs font-medium @xl:text-sm ${
            view === id ? 'border-indigo-700 text-indigo-900' : 'border-transparent text-slate-500 hover:text-slate-900'}`}>
            <Icon size={16} className="hidden shrink-0 @xl:block" />{label}
            {id === 'trash' && !!directory.trash.length && <span className="rounded-full bg-slate-100 px-1.5 text-xs">{directory.trash.length}</span>}
          </button>)}
      </div>
      {trash ? <Button size="sm" variant="ghost" onClick={directory.retry}><RefreshCw size={14} />Actualizar papelera</Button> :
        <Button size="sm" variant="ghost" disabled={loadingHistory || disabled} onClick={() => void loadHistory()}>
        <RefreshCw size={14} className={loadingHistory ? 'animate-spin' : ''} />{loadingHistory ? 'Consultando reservas…' :
          manual ? 'Actualizar historial' : history ? 'Actualizar usos' : 'Consultar usos históricos'}</Button>}
    </div>
    {trash ? (directory.ready ? <AddonTrash items={directory.trash} disabled={disabled} act={setAction} /> :
      <AddonDirectoryStatus directory={directory} />) : <>
    {manual && <p className="text-sm text-slate-600">Cada registro corresponde a un servicio manual vendido. Podés crear un global a partir de sus datos sin modificar la venta.</p>}
    {!manual && metric === 'legacy' && <p className="text-sm text-slate-600">Servicios de excursiones que se pueden importar. Podés convertirlos en globales o marcarlos como exclusivos.</p>}
    {historyError && <p role="alert" className="text-sm text-rose-800">No se pudo consultar el historial.{' '}
      <button className="underline" onClick={() => void loadHistory()}>Reintentar</button></p>}
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <div className="admin-search-input min-w-[min(100%,16rem)] flex-1"><Search size={16} />
          <Input type="search" aria-label="Buscar adicionales" placeholder="Nombre, proveedor, excursión o precio…"
            value={query} onChange={e => { setSelection([]); setQuery(e.target.value); setLimit(30); }} /></div>
        <Button variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Filter size={15} />Filtros{filterCount ? ` (${filterCount})` : ''}</Button>
        {(filterCount > 0 || !!query || metric !== 'all') && <Button size="sm" variant="ghost" onClick={reset}><X size={14} />Limpiar</Button>}
        <span className="ml-auto text-xs text-slate-500" role="status">{rows.length} {rows.length === 1 ? 'resultado' : 'resultados'}</span>
      </div>
      {expanded && <div className="grid min-w-0 grid-cols-2 gap-3 px-4 pb-4 @3xl:grid-cols-5">
        <div className="col-span-2 min-w-0 space-y-1 @3xl:col-span-1"><p className="text-xs text-slate-600">Excursión</p>
          <AdminCatalogSelect label="Filtrar por excursión" value={filters.excursion} placeholder="Todas"
            onValueChange={excursion => filter({ excursion })} options={[{ value: '', label: 'Todas' },
              ...destinations.map(t => ({ value: t.id, label: t.title, detail: t.currency }))]} /></div>
        <div className="col-span-2 min-w-0 space-y-1 @3xl:col-span-1"><p className="text-xs text-slate-600">Proveedor</p>
          <AdminCatalogSelect label="Filtrar por proveedor" value={filters.provider} placeholder="Todos"
            onValueChange={provider => filter({ provider })} options={[{ value: '', label: 'Todos' },
              ...[...directory.parties].map(([value, p]) => ({ value, label: p.name })).sort((a, b) => a.label.localeCompare(b.label, 'es'))]} /></div>
        <label className="grid min-w-0 gap-1 text-xs text-slate-600">Moneda<select className="w-full min-w-0" value={filters.currency} onChange={e => filter({ currency: e.target.value })}>
          <option value="">Todas</option>{globalAddonSchema.shape.currency.options.map(code => <option key={code}>{code}</option>)}</select></label>
        <label className="grid min-w-0 gap-1 text-xs text-slate-600">Aplicación<select className="w-full min-w-0" value={filters.scope} onChange={e => filter({ scope: e.target.value })}>
          <option value="">Todas</option><option value="per_booking">Por reserva</option><option value="per_person">Por pasajero</option></select></label>
        {!manual && <label className="grid min-w-0 gap-1 text-xs text-slate-600">Estado<select className="w-full min-w-0" value={filters.status}
          onChange={e => { if (metric === 'inactive') setMetric('all'); filter({ status: e.target.value }); }}>
          <option value="">Todos</option><option value="active">Activos</option><option value="inactive">Inactivos</option><option value="favorites">Favoritos</option></select></label>}
      </div>}
      {!directory.ready && <div className="p-5"><AddonDirectoryStatus directory={directory} /></div>}
      {rows.length > 0 && !manual && <div className={`flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-100 px-4 py-2 text-sm @4xl:px-5 ${selected.length ? 'bg-indigo-50' : ''}`}>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
          <input type="checkbox" aria-label="Seleccionar todos los resultados" disabled={disabled}
            ref={node => { if (node) node.indeterminate = !!selected.length && selected.length < rows.length; }}
            checked={selected.length === rows.length} onChange={e => setSelection(e.target.checked ? rows.map(t => t.key) : [])} />
          {selected.length ? `${selected.length} de ${rows.length} seleccionados` : `Seleccionar todos los resultados (${rows.length})`}</label>
        {!!selected.length && <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" disabled={disabled || !selected.some(t => !t.service.active)} onClick={() => act('activate', selected)}>Activar</Button>
          <Button size="sm" variant="ghost" disabled={disabled || !selected.some(t => t.service.active)} onClick={() => act('deactivate', selected)}>Desactivar</Button>
          <Button size="sm" variant="ghost" disabled={disabled} className="text-rose-700 hover:bg-rose-100 hover:text-rose-800"
            onClick={() => act('trash', selected)}><Trash2 />Eliminar</Button>
          <Button size="icon-sm" variant="ghost" aria-label="Cancelar selección" onClick={() => setSelection([])}><X /></Button>
        </div>}
      </div>}
      {rows.length > 0 && <div className="hidden grid-cols-[minmax(0,1.45fr)_minmax(0,.8fr)_minmax(0,1fr)_11.5rem] gap-4 border-y border-slate-100 bg-slate-50 px-5 py-3 text-xs font-medium text-slate-600 @4xl:grid">
        <span>Servicio y origen</span><span>Venta unitaria</span><span>Proveedor y ganancia bruta</span><span className="text-right">Acciones</span>
      </div>}
      <div className="divide-y divide-slate-100">
        {rows.slice(0, limit).map(row => {
          const { service, global, local, links, providers, display } = row;
          const type = row.manual ? 'Manual' : global ? 'Global' : local?.addon.exclusive ? 'Exclusivo' : 'Local';
          const usage = history ? history.uses[row.key] ?? 0 : global?.uses;
          const name = service.title || 'Adicional sin nombre';
          const image = service.image || row.image;
          const checked = selection.includes(row.key);
          return <article key={row.key} className={`grid min-w-0 gap-3 p-4 text-sm @4xl:grid-cols-[minmax(0,1.45fr)_minmax(0,.8fr)_minmax(0,1fr)_11.5rem] @4xl:items-center @4xl:gap-4 @4xl:p-5 ${checked ? 'bg-indigo-50/50' : ''}`}>
            <div className="flex min-w-0 items-start gap-3">
              {!manual && <input type="checkbox" className="mt-3.5" aria-label={`Seleccionar ${name}`} disabled={disabled} checked={checked}
                onChange={e => setSelection(e.target.checked ? [...selection, row.key] : selection.filter(t => t !== row.key))} />}
              {image ? <Image unoptimized width={46} height={46} className="size-[46px] shrink-0 rounded-xl object-cover" src={image} alt="" /> :
                <div className="grid size-[46px] shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-700">{global ? <Globe2 size={19} /> : <Layers size={19} />}</div>}
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span className={`rounded-md px-2 py-0.5 font-medium ${global ? 'bg-indigo-50 text-indigo-800' : 'bg-slate-100 text-slate-700'}`}>{type}</span>
                  {row.manual ? <span>{row.manual.date.split('-').reverse().join('/')}</span> :
                    <button type="button" className="admin-status-label cursor-pointer hover:underline" disabled={disabled}
                      aria-label={`${service.active ? 'Desactivar' : 'Activar'} ${name}`} data-active={service.active}
                      onClick={() => open({ service, original: global, local, toggleActive: true })}>
                      <span />{service.active ? 'Activo' : 'Inactivo'}</button>}
                </div>
                <strong className="block break-words font-semibold text-slate-950">{name}</strong>
                <div className="break-words text-xs text-slate-600">
                  {links.length > 1 ? <details><summary className="cursor-pointer text-indigo-800">{links.length} excursiones vinculadas</summary>
                    {links.map(t => <p key={t.id} className="pt-1">{t.title} · {salePrice(t.price, service.currency)}{t.hidden && ' · Oculto'}</p>)}</details> :
                    links.length ? <span>{links[0].title}{global && links[0].hidden && ' · Oculto en web'}</span> : 'Sin vincular'}
                </div>
              </div>
            </div>
            <div className="min-w-0 break-words">
              <strong className="font-semibold tabular-nums">{salePrice(display.price, service.currency)}</strong>
              {service.currency === 'ARS' && <span className="ml-1 text-xs text-slate-500">ARS</span>}
              <div className="text-xs text-slate-600">{scopeLabel(service.scope)}{!manual && usage !== undefined && ` · ${usage} ${usage === 1 ? 'uso' : 'usos'}`}</div>
              {row.custom && <span className="text-xs font-medium text-indigo-700">Tarifa de la excursión</span>}
            </div>
            <ProviderSummary service={display} providers={providers} manual={manual} />
            <div className="flex flex-wrap items-center justify-between gap-1 @4xl:justify-end">
              {!manual && <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Editar ${name}`} onClick={() => edit(row)}><Pencil size={14} />Editar</Button>}
              {global && <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Vincular ${name}`} onClick={() => edit(row, true)}><Link2 size={14} />Vincular</Button>}
              {local && <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Convertir ${name}`} onClick={() => open({ convert: local, service })}><ArrowUpRight size={14} />Convertir</Button>}
              {global && <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={`Favorito: ${name}`} aria-pressed={global.favorite}
                onClick={() => void favorite(global)}><Star size={16} fill={global.favorite ? 'currentColor' : 'none'} className={global.favorite ? 'text-amber-500' : 'text-slate-400'} /></Button>}
              {!manual && <Button size="icon-sm" variant="ghost" disabled={disabled} title="Duplicar como global" aria-label={`Duplicar ${name}`}
                onClick={() => open({ service: { ...service, title: `${name.slice(0, 72)} (copia)`, active: true, favorite: false } })}><Copy size={15} /></Button>}
              {!manual && <Button size="icon-sm" variant="ghost" className="text-rose-700" disabled={disabled} title="Eliminar adicional"
                aria-label={`Eliminar ${name}`} onClick={() => act('trash', [row])}><Trash2 /></Button>}
              {row.manual && <>
                <a className="inline-flex items-center gap-1 text-xs font-medium text-indigo-800 hover:underline"
                  href={`/admin/ventas/${encodeURIComponent(row.manual.reservationId)}`} target="_blank" rel="noopener">Ver reserva<ArrowUpRight size={14} /></a>
                <Button size="sm" variant="outline" disabled={disabled}
                  onClick={() => open({ service: { ...service, title: service.title.slice(0, 80) }, manual: true })}><Plus size={14} />Crear global</Button>
              </>}
            </div>
          </article>;
        })}
      </div>
      {directory.ready && !rows.length && !(manual && (loadingHistory || historyError)) && <div className="admin-empty-state"><Layers size={26} />
        <h2>{query || filterCount || metric !== 'all' ? 'Sin coincidencias' : manual ? 'Sin servicios manuales' : 'Creá tu primer adicional'}</h2>
        <p>{query || filterCount || metric !== 'all' ? 'Probá otro nombre o limpiá los filtros.' : manual ? 'Acá aparecen los adicionales manuales de las reservas.' : 'Podés vincularlo a una excursión ahora o más adelante.'}</p></div>}
    </section>
    {rows.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 30)}>Ver más ({rows.length - limit})</Button>}
    </>}
    {editor && <AddonEditor initial={editor.initial} candidates={candidates} directory={directory} getToken={getToken}
      close={() => setEditor(undefined)} onSaved={() => {
        if (view !== 'catalog') { setView('catalog'); reset(); }
        refresh();
      }} />}
    {action && <AddonActionDialog action={action} getToken={getToken} close={() => setAction(undefined)} onDone={refresh} />}
  </div>;
}
