'use client';

import { useEffect, useRef, useState } from 'react';
import { Link2Off, RotateCcw, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { operationsFetch } from '@/lib/operations/client';
import { adminDateTimeLabel } from '@/lib/admin/dates';
import type { AddonHistory } from '@/lib/operations/addon-history';
import type { GlobalAddon, TrashItem } from '@/lib/operations/global-addons';
import { localOrigin, salePrice, savedAssignments, type LocalEntry } from './addon-catalog';
import { normalizeCatalogSearch } from './AdminCatalogSelect';
import type { DirectoryState } from './ReservationAddonServices';

export function actionRow(directory: DirectoryState, global?: GlobalAddon, local?: LocalEntry) {
  if (local) return { key: `pkg:${local.packageId}:${local.addon.id}`, title: local.addon.title,
    links: [{ packageId: local.packageId, title: local.packageTitle }], target: { local: localOrigin(local, directory) } };
  if (!global) throw new Error('Seleccioná un adicional guardado.');
  const links = [...savedAssignments(directory, global).values()].map(({ packageId, expected }) => ({ packageId, expected }));
  return { key: `global:${global.id}`, title: global.title, target: { id: global.id, version: global.version, links },
    links: links.map(({ packageId }) => ({ packageId, title: directory.entries.find(t => t.packageId === packageId)?.packageTitle || packageId })) };
}

export type CatalogAction = {
  type: 'activate' | 'deactivate' | 'trash' | 'unlink'; rows: ReturnType<typeof actionRow>[]; dirty?: boolean;
} | { type: 'restore' | 'purge'; item: TrashItem };

const labels = {
  activate: 'Activar', deactivate: 'Desactivar', trash: 'Mover a la papelera', unlink: 'Desvincular excursiones',
  restore: 'Restaurar adicional', purge: 'Eliminar definitivamente',
};
const messages = {
  activate: 'Los servicios volverán a ofrecerse en ventas nuevas. Se respeta la visibilidad de cada vínculo en la web.',
  deactivate: 'Los servicios dejarán de ofrecerse en ventas nuevas y en la web. Podés reactivarlos desde el catálogo.',
  trash: 'La selección se retirará del catálogo, de las excursiones vinculadas y de las ventas nuevas. Podés recuperarla desde la papelera.',
  unlink: 'Elegí dónde quitar el servicio. El global seguirá en el catálogo para ventas administrativas con su tarifa general. Las ventas anteriores conservarán sus condiciones.',
  restore: 'Volverá al catálogo con su estado, tarifas y vínculos anteriores. Si estaba activo y visible, volverá a ofrecerse en la web.',
  purge: 'Se borrará de la papelera sin posibilidad de restaurarlo. Solo se permite si no hay reservas ni compras asociadas.',
};
const success = {
  activate: 'Selección activada.', deactivate: 'Selección desactivada.', trash: 'Se movió la selección a la papelera.',
  unlink: 'Excursiones desvinculadas.', restore: 'Adicional restaurado.', purge: 'Adicional eliminado definitivamente.',
};

export function AddonActionDialog({ action, getToken, close, onDone }: {
  action: CatalogAction; getToken?: () => Promise<string>; close: () => void; onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [unlink, setUnlink] = useState(action.type === 'unlink');
  const [usage, setUsage] = useState<AddonHistory['uses'] | null>();
  const lock = useRef(false);
  const type = unlink ? 'unlink' : action.type;
  const item = 'item' in action ? action.item : undefined;
  const rows = 'rows' in action ? action.rows : [];
  const single = rows.length === 1 ? rows[0] : undefined;
  const canUnlink = single && 'id' in single.target && !!single.links.length;
  const checkHistory = action.type === 'trash' || type === 'purge';
  useEffect(() => {
    if (!checkHistory) return;
    let cancelled = false;
    operationsFetch<AddonHistory>('/api/admin/reservation-addons?history=1', {}, getToken)
      .then(data => { if (!cancelled) setUsage(data.uses ?? null); })
      .catch(() => { if (!cancelled) setUsage(null); });
    return () => { cancelled = true; };
  }, [getToken, checkHistory]);
  const blocked = item && type === 'purge' && (!!item.uses || !!usage?.[item.key]);
  const disabled = busy || unlink && !selected.length || type === 'purge' && (blocked || confirmation.trim() !== 'ELIMINAR' || !usage);
  const submit = async () => {
    if (lock.current || disabled) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const body = item ? { action: type, token: item.token,
        target: item.globalId ? { id: item.globalId } : { packageId: item.packageId, addonId: item.addonId } } :
        { action: type, targets: rows.map(row => row.target), ...(unlink && { packageIds: selected }) };
      const result = await operationsFetch<{ ok: boolean; warning?: string }>('/api/admin/reservation-addons',
        { method: 'PATCH', body: JSON.stringify(body) }, getToken);
      if (!result.ok) throw new Error('No se pudo verificar la operación. Actualizá el catálogo.');
      if (result.warning) toast.warning(result.warning);
      else toast.success(success[type]);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la operación.');
      lock.current = false;
      setBusy(false);
    }
  };
  return <Dialog open onOpenChange={open => { if (!open && !lock.current) close(); }}>
    <DialogContent showCloseButton={!busy} className="addon-action flex max-h-[90dvh] flex-col gap-4 overflow-y-auto overscroll-contain p-5 sm:p-6">
      <DialogHeader className="pr-6 text-left">
        <DialogTitle>{type === 'trash' ? (single ? 'Eliminar adicional' : `Eliminar ${rows.length} adicionales`) : labels[type]}</DialogTitle>
        <DialogDescription>{messages[type]}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 shrink-0 space-y-3 text-sm">
        {action.type === 'trash' && canUnlink && <div className="grid gap-2">
          <label className="flex cursor-pointer items-center gap-2"><input type="radio" name="removal" disabled={busy} checked={!unlink}
            onChange={() => { setError(''); setUnlink(false); }} />Eliminar de todo el catálogo</label>
          <label className="flex cursor-pointer items-center gap-2"><input type="radio" name="removal" disabled={busy} checked={unlink}
            onChange={() => { setError(''); setUnlink(true); }} />Solo desvincular de excursiones</label>
        </div>}
        <div className="max-h-[31dvh] divide-y divide-slate-200 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50">
          {item && <div className="p-3"><strong>{item.title}</strong>
            <p className="text-xs text-slate-600">{item.excursions.join(' · ') || 'Sin vincular'} · {item.active ? 'Activo' : 'Inactivo'}</p></div>}
          {rows.map(row => <div className="space-y-1 p-3" key={row.key}>
            <strong>{row.title}</strong>
            {unlink ? row.links.map(({ packageId, title }) => <label key={packageId} className="flex cursor-pointer items-center gap-2 py-2">
              <input type="checkbox" disabled={busy} checked={selected.includes(packageId)} onChange={e => {
                setError(''); setSelected(e.target.checked ? [...selected, packageId] : selected.filter(t => t !== packageId));
              }} />{title}</label>) :
              <p className="text-xs text-slate-600">{row.links.map(t => t.title).join(' · ') || 'Sin vincular'}</p>}
            {checkHistory && usage && <p className="text-xs text-indigo-800">Usos en reservas: {usage[row.key] ?? 0}</p>}
          </div>)}
        </div>
        {checkHistory && !usage && <p className="text-xs text-slate-600" role="status">{usage === null ?
          'No se pudo verificar el historial. Volvé a abrir la confirmación para reintentar.' : 'Consultando reservas…'}</p>}
        {type !== 'purge' && <p className="text-xs leading-relaxed text-slate-600">Se conservan los precios vendidos, proveedores, pagos, comprobantes, comisiones y liquidaciones.</p>}
        {'dirty' in action && action.dirty && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Al confirmar se descartarán los cambios sin guardar del editor.</p>}
        {type === 'purge' && (blocked ? <p role="alert" className="text-amber-900">Tiene usos registrados. Debe conservarse en la papelera.</p> :
          <label className="grid gap-2">Escribí ELIMINAR para confirmar<Input autoComplete="off" disabled={busy} value={confirmation}
            onChange={event => setConfirmation(event.target.value)} /></label>)}
        {error && <p role="alert" className="text-rose-800">{error}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancelar</Button>
        <Button type="button" variant={['trash', 'purge', 'unlink'].includes(type) ? 'destructive' : 'default'}
          disabled={disabled} onClick={() => void submit()}>
          {unlink ? <Link2Off /> : type === 'restore' ? <RotateCcw /> : (type === 'trash' || type === 'purge') && <Trash2 />}
          {busy ? 'Procesando…' : labels[type]}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

export function AddonTrash({ items, disabled, act }: { items: TrashItem[]; disabled: boolean; act: (action: CatalogAction) => void }) {
  const [query, setQuery] = useState('');
  const rows = items.filter(item => normalizeCatalogSearch([item.title, ...item.excursions, item.deletedBy].join(' '))
    .includes(normalizeCatalogSearch(query)));
  return <section className="min-w-0 space-y-4">
    <p className="text-sm text-slate-600">Los adicionales eliminados quedan fuera de las ventas nuevas. Podés recuperarlos con sus condiciones anteriores.</p>
    <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
      <div className="p-4"><div className="admin-search-input"><Search size={16} />
        <Input type="search" aria-label="Buscar en papelera" placeholder="Servicio, excursión o administrador…"
          value={query} onChange={e => setQuery(e.target.value)} /></div></div>
      {rows.map(item => <article key={item.token} className="flex min-w-0 flex-wrap items-center justify-between gap-3 p-4 text-sm">
        <div className="min-w-0 flex-1 basis-60 space-y-1 break-words">
          <strong>{item.title}</strong>
          <p className="text-xs text-slate-600">{item.globalId ? 'Global' : 'De excursión'} · {salePrice(item.price, item.currency)} · {item.excursions.join(' · ') || 'Sin vincular'}</p>
          <p className="text-xs text-slate-600">{adminDateTimeLabel(item.deletedAt)} · {item.deletedBy}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={disabled} aria-label={`Restaurar ${item.title}`}
            onClick={() => act({ type: 'restore', item })}><RotateCcw />Restaurar</Button>
          {item.uses ? <span className="text-xs text-slate-600">Historial protegido</span> :
            <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Eliminar definitivamente ${item.title}`}
              className="text-rose-700" onClick={() => act({ type: 'purge', item })}><Trash2 />Eliminar definitivamente</Button>}
        </div>
      </article>)}
      {!rows.length && <div className="admin-empty-state"><Trash2 size={24} /><h2>{query ? 'Sin coincidencias' : 'La papelera está vacía'}</h2></div>}
    </div>
  </section>;
}
