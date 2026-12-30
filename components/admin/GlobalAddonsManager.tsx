'use client';

import { useMemo, useState } from 'react';
import { ArrowUpRight, Layers, Pencil, Plus, Search, Star, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { operationsFetch } from '@/lib/operations/client';
import { conversionRevision, globalAddonSchema, type GlobalAddon, type GlobalAddonInput } from '@/lib/operations/global-addons';
import { formatSaleAmount } from '@/lib/utils/currency';
import AdminCatalogSelect, { normalizeCatalogSearch } from './AdminCatalogSelect';
import { AddonDirectoryStatus, useAddonDirectory, type DirectoryState } from './ReservationAddonServices';

const empty: GlobalAddonInput = {
  title: '', price: 0, currency: 'ARS', scope: 'per_booking', active: true, favorite: false, providers: [],
};
type Conversion = { packageId: string; addonId: string; expected: string };
type Draft = { service: GlobalAddonInput; original?: GlobalAddon; convert?: Conversion };
const scopeLabel = (scope: GlobalAddonInput['scope']) => scope === 'per_booking' ? 'Por reserva' : 'Por pasajero';
const money = (item: GlobalAddonInput) => `${item.currency} ${formatSaleAmount(Math.round(item.price * 100), item.currency)}`;
const selectStyle = 'h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm';

function ProviderEditor({ service, directory, change, original }: {
  service: GlobalAddonInput; directory: DirectoryState; change: (data: Partial<GlobalAddonInput>) => void; original?: GlobalAddon;
}) {
  const { providers, currency, price } = service;
  const available = [...directory.parties].filter(([id, party]) => party.active && !providers.some(p => p.providerId === id))
    .map(([value, party]) => ({ value, label: party.name })).sort((a, b) => a.label.localeCompare(b.label, 'es'));
  return <section className="min-w-0 space-y-3 border-t pt-4">
    <div><h3 className="font-semibold">Proveedores del servicio</h3>
      <p className="mt-1 text-xs text-slate-600">Con un proveedor activo la asignación es automática. Si hay varios, elegís uno en cada venta.</p></div>
    {providers.length < 30 && <AdminCatalogSelect label="Agregar proveedor" placeholder="Buscar proveedor activo…" value=""
      options={available} onValueChange={providerId => { if (providerId) change({ providers: [...providers, { providerId, percent: 100 }] }); }} />}
    {!providers.length && <p className="text-xs text-amber-900">Agregá al menos un proveedor para guardar.</p>}
    {providers.map(({ providerId, percent }) => {
      const party = directory.parties.get(providerId);
      const name = party?.name || 'Proveedor sin nombre';
      const gross = Math.round(price * 100);
      const cost = Math.round(gross * Math.round(percent * 100) / 10000);
      const was = original?.providers.find(row => row.providerId === providerId)?.percent;
      return <div key={providerId} className="space-y-2 rounded-xl bg-slate-50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="min-w-0 break-words">{name}{!party?.active && ' · Inactivo'}</strong>
          <Button type="button" variant="ghost" size="sm" aria-label={`Quitar ${name}`}
            onClick={() => change({ providers: providers.filter(p => p.providerId !== providerId) })}><Trash2 size={16} />Quitar</Button>
        </div>
        <label className="flex flex-wrap items-center justify-between gap-2">Porcentaje a pagar (%)
          <Input aria-label={`Porcentaje de ${name}`} inputMode="decimal" type="number" className="max-w-28" required
            min={0} max={100} step={0.01} value={Number.isFinite(percent) ? percent : ''}
            onChange={e => change({ providers: providers.map(p => p.providerId === providerId ? { ...p, percent: e.target.valueAsNumber } : p) })} />
        </label>
        {Number.isFinite(cost) && percent >= 0 && percent <= 100 && <p className="text-xs leading-relaxed tabular-nums text-indigo-900">
          {was !== undefined && was !== percent && `Antes: ${was}% · `}Proveedor: {formatSaleAmount(cost, currency)} · Ganancia bruta BAFT: {formatSaleAmount(gross - cost, currency)}
        </p>}
      </div>;
    })}
  </section>;
}

export default function GlobalAddonsManager({ getToken }: { getToken?: () => Promise<string> }) {
  const directory = useAddonDirectory(true, getToken);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(30);
  const [draft, setDraft] = useState<Draft>();
  const [converting, setConverting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const { globals, entries, excursions, parties } = directory;
  const { links, candidates } = useMemo(() => {
    const links = new Map<string, string[]>();
    const candidates = entries.filter(entry => {
      const link = excursions.get(entry.packageId)?.addonLinks?.find(t => t.addonId === entry.addon.id);
      if (!link) return true;
      links.set(link.globalId, [...links.get(link.globalId) ?? [], entry.packageTitle]);
      return false;
    });
    return { links, candidates };
  }, [entries, excursions]);
  const words = normalizeCatalogSearch(query).split(' ');
  const rows = globals.filter(item => {
    if (filter === 'favorites' ? !item.favorite : filter !== 'all' && item.active !== (filter === 'active')) return false;
    const search = normalizeCatalogSearch([item.title, item.price, money(item), ...links.get(item.id) ?? [],
      ...item.providers.map(p => parties.get(p.providerId)?.name)].join(' '));
    return words.every(word => search.includes(word));
  }).sort((a, b) => Number(b.favorite) - Number(a.favorite) || (b.uses ?? 0) - (a.uses ?? 0) || a.title.localeCompare(b.title, 'es'));
  const open = (form?: Draft) => { setDraft(form); setConverting(!form); setError(''); setConfirmed(false); };
  const close = () => { if (!busy) { setConverting(false); setDraft(undefined); setError(''); } };
  const change = (patch: Partial<GlobalAddonInput>) => {
    if (draft) setDraft({ ...draft, service: { ...draft.service, ...patch } });
    setConfirmed(false);
    setError('');
  };
  const save = async ({ service, original, convert }: Draft) => {
    const parsed = globalAddonSchema.safeParse(service);
    if (!parsed.success) { setError('Completá nombre, precio y proveedores. Usá hasta dos decimales y porcentajes de 0 a 100.'); return; }
    setBusy(true);
    try {
      await operationsFetch('/api/admin/reservation-addons', { method: 'POST', body: JSON.stringify({
        service: parsed.data, id: original?.id, version: original?.version, convert,
      }) }, getToken);
      setDraft(undefined);
      setConverting(false);
      setError('');
      directory.retry();
      toast.success(convert ? 'Adicional convertido y vinculado a la excursión.' : 'Catálogo actualizado.');
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar el servicio.'); }
    finally { setBusy(false); }
  };
  const service = draft?.service;
  const linked = draft?.original && links.get(draft.original.id);
  const impact = draft?.convert || (draft?.original && JSON.stringify(draft.original.providers) !== JSON.stringify(service?.providers));
  return <div className="admin-directory min-w-0 space-y-5">
    <header className="admin-page-heading flex flex-wrap items-center justify-between gap-4">
      <div><p className="admin-eyebrow">Operación · Catálogo global</p><h1>Adicionales</h1>
        <p>Configurá una vez los servicios que usás en distintas reservas.</p></div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!directory.ready || busy} onClick={() => open()}><ArrowUpRight size={16} />Convertir existente</Button>
        <Button disabled={!directory.ready || busy} onClick={() => open({ service: empty })}><Plus size={16} />Nuevo adicional</Button>
      </div>
    </header>
    <div className="admin-directory-summary"><span><Layers size={18} />{globals.length} globales</span>
      <span>{globals.filter(item => item.active).length} activos</span><span>{globals.filter(item => item.favorite).length} favoritos</span></div>
    <div className="admin-directory-toolbar">
      <div className="admin-search-input"><Search size={16} /><Input aria-label="Buscar adicionales globales" placeholder="Nombre, proveedor, excursión o precio…"
        value={query} onChange={e => { setQuery(e.target.value); setLimit(30); }} /></div>
      <select aria-label="Filtrar adicionales" value={filter} onChange={e => { setFilter(e.target.value); setLimit(30); }}>
        <option value="all">Todos</option><option value="active">Activos</option><option value="inactive">Inactivos</option><option value="favorites">Favoritos</option>
      </select><span>{rows.length} resultados</span>
    </div>
    <AddonDirectoryStatus directory={directory} />
    {!draft && !converting && error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    <div className="divide-y overflow-hidden rounded-2xl border border-slate-200 bg-white">
      {rows.slice(0, limit).map(row => <article key={row.id} className="grid min-w-0 items-center gap-3 p-4 text-sm md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]">
        <div className="flex min-w-0 items-start gap-2">
          <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={`Favorito: ${row.title}`} aria-pressed={row.favorite}
            onClick={() => void save({ original: row, service: { ...row, favorite: !row.favorite } })}>
            <Star size={18} fill={row.favorite ? 'currentColor' : 'none'} className={row.favorite ? 'text-amber-500' : 'text-slate-400'} /></Button>
          <div className="min-w-0 space-y-1"><h2 className="break-words font-semibold text-slate-950">{row.title}</h2>
            <p className="tabular-nums">{money(row)} · {scopeLabel(row.scope)}</p>
            <p className="text-xs text-slate-600">{links.get(row.id)?.length || 0} excursiones vinculadas · {row.uses ?? 0} usos</p>
          </div>
        </div>
        <div className="space-y-1 pl-10 text-xs md:pl-0">{row.providers.map(p => <p key={p.providerId} className="break-words">
          {parties.get(p.providerId)?.name ?? 'Proveedor sin nombre'} · <b>{p.percent}%</b>{!parties.get(p.providerId)?.active && ' · Inactivo'}</p>)}</div>
        <div className="flex items-center justify-between gap-2 pl-10 md:pl-0">
          <span className="admin-status-label" data-active={row.active}><span />{row.active ? 'Activo' : 'Inactivo'}</span>
          <Button aria-label={`Editar ${row.title}`} variant="ghost" size="sm" disabled={busy}
            onClick={() => open({ original: row, service: row })}><Pencil size={14} />Editar</Button>
        </div>
      </article>)}
      {directory.ready && !rows.length && <div className="admin-empty-state"><Layers size={26} />
        <h2>{globals.length ? 'Sin coincidencias' : 'Creá tu primer adicional global'}</h2>
        <p>{globals.length ? 'Probá otro nombre o filtro.' : 'Podés empezar con un traslado o convertir un servicio que ya ofrece una excursión.'}</p></div>}
    </div>
    {rows.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 30)}>Ver más ({rows.length - limit})</Button>}
    <Dialog open={!!draft || converting} onOpenChange={value => { if (!value) close(); }}>
      <DialogContent className="admin-directory-dialog max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{converting ? 'Convertir adicional existente' : draft?.original ? 'Editar adicional global' : 'Nuevo adicional global'}</DialogTitle>
          <DialogDescription>{converting ? 'La excursión de origen quedará vinculada. Se conservan los identificadores, imágenes e historial.'
            : 'Disponible para las reservas en la misma moneda. Vinculalo a una excursión para ofrecerlo también en su página.'}</DialogDescription></DialogHeader>
        {converting && <div className="min-w-0 space-y-2">
          <AdminCatalogSelect label="Adicional de origen" placeholder="Buscar por excursión o adicional…" disabled={busy}
            value={draft?.convert ? `${draft.convert.packageId}:${draft.convert.addonId}` : ''}
            options={candidates.map(({ packageId, packageTitle, addon, currency }) => ({
              value: `${packageId}:${addon.id}`, label: addon.title, detail: `${packageTitle} · ${currency} ${addon.price.toLocaleString('es-AR')}`,
            }))} onValueChange={key => {
              const entry = candidates.find(row => `${row.packageId}:${row.addon.id}` === key);
              if (!entry) { setDraft(undefined); return; }
              const { packageId, addon, currency } = entry;
              const terms = excursions.get(packageId)?.addonProviders?.filter(t => t.addonId === addon.id) ?? [];
              setDraft({ convert: { packageId, addonId: addon.id, expected: conversionRevision(addon, terms) },
                service: { ...empty, title: addon.title, price: addon.price, scope: addon.scope ?? 'per_person',
                  currency: globalAddonSchema.shape.currency.parse(currency || 'ARS'),
                  providers: terms.map(({ providerId, percent }) => ({ providerId, percent })) } });
              setConfirmed(false);
            }} />
          {!candidates.length && <p className="text-sm text-slate-600">No hay adicionales de excursiones pendientes de vincular.</p>}
        </div>}
        {draft && service && <form className="min-w-0 space-y-4 text-sm" onSubmit={e => { e.preventDefault(); void save(draft); }}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <label className="grid gap-1.5">Nombre del servicio<Input required maxLength={80} value={service.title} placeholder="Ej. Traslado aeropuerto"
              onChange={e => change({ title: e.target.value })} /></label>
            <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
              <label className="grid gap-1.5">Precio de venta<Input type="number" required inputMode="decimal" min="0.01" max={999999999} step="0.01"
                value={service.price || ''} onChange={e => change({ price: Number(e.target.value) })} /></label>
              <label className="grid gap-1.5">Moneda<select className={selectStyle} disabled={converting || !!linked?.length} value={service.currency}
                onChange={e => change({ currency: globalAddonSchema.shape.currency.parse(e.target.value) })}>
                {globalAddonSchema.shape.currency.options.map(code => <option key={code}>{code}</option>)}</select></label>
            </div>
            <label className="grid gap-1.5">Aplicación<select className={selectStyle} value={service.scope}
              onChange={e => change({ scope: e.target.value === 'per_person' ? 'per_person' : 'per_booking' })}>
              <option value="per_booking">Una vez por reserva</option><option value="per_person">Por pasajero</option></select></label>
            <div className="flex flex-wrap gap-5">
              <label className="flex items-center gap-2"><input type="checkbox" checked={service.active} onChange={e => change({ active: e.target.checked })} />Activo</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={service.favorite} onChange={e => change({ favorite: e.target.checked })} />Favorito</label>
            </div>
            {!service.active && <p className="text-xs text-amber-900">Se ocultará para ventas nuevas y en las excursiones vinculadas. Las reservas anteriores mantienen sus condiciones y movimientos.</p>}
            {linked && <p className="text-xs text-slate-600">Excursiones vinculadas: {linked.join(' · ')}. Las excepciones de precio y porcentaje se conservan.</p>}
            <ProviderEditor service={service} directory={directory} change={change} original={draft.original} />
            {impact && <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-950">
              <input required type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} className="mt-0.5 shrink-0" />
              Confirmo la actualización de costos y saldos de reservas anteriores. Los precios vendidos, pagos y comprobantes se conservan. Las asignaciones sin proveedor disponible quedarán en revisión.
            </label>}
          </fieldset>
          {error && <p role="alert" className="text-rose-800">{error}</p>}
          <div className="admin-dialog-actions">
            <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancelar</Button>
            <Button type="submit" disabled={busy || !service.providers.length || (!!impact && !confirmed)}>
              {busy ? 'Guardando…' : converting ? 'Convertir y vincular' : 'Guardar adicional'}</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  </div>;
}
