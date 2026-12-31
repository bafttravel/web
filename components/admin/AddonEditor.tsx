'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Image from 'next/image';
import { ImagePlus, Link2Off, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { IMAGE_MAX_SIZE } from '@/lib/admin/files';
import { operationsFetch } from '@/lib/operations/client';
import { addonName, assignmentSchema, globalAddonSchema, localAddonSchema, type AddonAssignment, type GlobalAddon, type GlobalAddonInput } from '@/lib/operations/global-addons';
import { uploadImage, type UploadResult } from '@/lib/utils/upload';
import AdminCatalogSelect, { normalizeCatalogSearch } from './AdminCatalogSelect';
import AdminFilePicker from './AdminFilePicker';
import AddonAssignments from './AddonAssignments';
import { actionRow, AddonActionDialog, type CatalogAction } from './AddonActions';
import { amounts, localOrigin, localService, salePrice, savedAssignments, type EditorStart, type LocalEntry } from './addon-catalog';
import type { DirectoryState } from './ReservationAddonServices';

const selectStyle = 'h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm';

function ProviderEditor({ service, directory, change, original, principalIds }: {
  service: GlobalAddonInput; directory: DirectoryState; change: (data: Partial<GlobalAddonInput>) => void;
  original?: GlobalAddonInput; principalIds?: string[];
}) {
  const { providers, currency, price } = service;
  const available = [...directory.parties].filter(([id, party]) => party.active &&
    (!principalIds || principalIds.includes(id)) && !providers.some(p => p.providerId === id))
    .map(([value, party]) => ({ value, label: party.name })).sort((a, b) => a.label.localeCompare(b.label, 'es'));
  return <div className="min-w-0 space-y-3">
    <p className="text-xs text-slate-600">{principalIds
      ? 'Se aplica la tarifa habitual de la excursión. Agregá solo los proveedores que tengan un porcentaje especial para este servicio.'
      : 'Con un proveedor activo la asignación es automática. Si hay varios, elegís uno en cada venta.'}</p>
    {providers.length < 30 && <AdminCatalogSelect label="Agregar proveedor" placeholder={principalIds ? 'Personalizar tarifa de proveedor…' : 'Buscar proveedor activo…'}
      value="" options={available} onValueChange={providerId => {
        if (providerId) change({ providers: [...providers, { providerId, percent: 100 }] });
      }} />}
    {!providers.length && !principalIds && <p className="text-xs text-amber-900">Agregá al menos un proveedor para guardar.</p>}
    {providers.map(({ providerId, percent }) => {
      const party = directory.parties.get(providerId);
      const name = party?.name || 'Proveedor sin nombre';
      const { cost, profit } = amounts(price, percent, currency);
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
        {percent >= 0 && percent <= 100 && price > 0 && <>
          <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-emerald-500"><div className="h-full bg-indigo-600" style={{ width: `${percent}%` }} /></div>
          <p className="text-xs leading-relaxed tabular-nums text-indigo-900">
            {was !== undefined && was !== percent && `Antes: ${was}% · `}Proveedor: {cost} · <strong className="text-emerald-800">Ganancia bruta BAFT: {profit}</strong>
          </p>
        </>}
      </div>;
    })}
  </div>;
}

type EditorProps = {
  initial?: EditorStart; candidates?: LocalEntry[]; directory: DirectoryState; getToken?: () => Promise<string>;
  close: () => void; onSaved: (item?: GlobalAddon) => void; inlineCurrency?: string;
};

export default function AddonEditor({ initial, candidates, directory: current, getToken, close, onSaved, inlineCurrency }: EditorProps) {
  // Keep the exact versions displayed when the editor opened, even on a background catalog refresh.
  const [directory] = useState(current);
  const [start, setStart] = useState(initial);
  const [service, setService] = useState(initial?.toggleActive ? { ...initial.service, active: !initial.service.active } : initial?.service);
  const [saved] = useState(() => savedAssignments(directory, initial?.original));
  const [selected, setSelected] = useState(saved);
  const local = start?.local;
  const config = local && directory.excursions.get(local.packageId);
  const wasIndependent = !local || !!config?.addonProviders?.some(t => t.addonId === local.addon.id && t.independent);
  const [independent, setIndependent] = useState(wasIndependent);
  const [exclusive, setExclusive] = useState(!!local?.addon.exclusive);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(!!initial?.toggleActive);
  const [discard, setDiscard] = useState(false);
  const [action, setAction] = useState<CatalogAction>();
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [photo, setPhoto] = useState<{ file: File; preview: string }>();
  const upload = useRef<UploadResult | null>(null);
  const lock = useRef(false);
  const formId = useId();
  const linkSection = useRef<HTMLDivElement>(null);
  const converting = !!start?.convert || !initial;
  const original = start?.original;
  const initialService = local ? start?.service : original;
  const changes = [...selected.values()].filter(row => row !== saved.get(row.packageId));
  const impact = converting || (initialService && (independent !== wasIndependent ||
    JSON.stringify(initialService.providers) !== JSON.stringify(service?.providers))) ||
    changes.some(row => row.adopt || row.expected && JSON.stringify(row.overrides) !== JSON.stringify(saved.get(row.packageId)?.overrides));
  const title = converting ? 'Convertir adicional existente' : original ? 'Editar adicional global' :
    local ? 'Editar adicional de excursión' : start?.manual ? 'Crear global desde una reserva' : 'Nuevo adicional global';
  const sameTitle = !!service?.title.trim() && !local && directory.globals.some(t => t.id !== original?.id &&
    normalizeCatalogSearch(t.title) === normalizeCatalogSearch(service.title));

  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.preview); }, [photo]);
  useEffect(() => {
    if (initial?.showLinks) linkSection.current?.scrollIntoView({ block: 'start' });
  }, [initial]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const cancel = () => { if (!lock.current && !action) { if (dirty) setDiscard(true); else close(); } };
  const manage = (type: 'trash' | 'unlink') => setAction({ type, rows: [actionRow(directory, original, local)], dirty });
  const edit = () => { setDirty(true); setConfirmed(false); setDiscard(false); setError(''); };
  const change = (patch: Partial<GlobalAddonInput>) => {
    edit();
    if (patch.title !== undefined && selected.size && service && addonName(patch.title) !== addonName(service.title)) {
      const name = addonName(patch.title);
      const conflicts = new Set(directory.entries.filter(t => name && addonName(t.addon.title) === name).map(t => t.packageId));
      const next = new Map([...selected].filter(([id, row]) => row.expected || !row.adopt && !conflicts.has(id)));
      if (next.size !== selected.size) {
        setSelected(next);
        toast.info('Revisá las excursiones: se quitaron selecciones que requieren confirmar el servicio existente.');
      }
    }
    if (patch.providers) {
      const ids = new Set(patch.providers.map(t => t.providerId));
      const next = new Map(selected);
      for (const [key, row] of selected) {
        const overrides = row.overrides.filter(t => ids.has(t.providerId));
        if (overrides.length !== row.overrides.length) next.set(key, { ...row, overrides });
      }
      setSelected(next);
    }
    if (service) setService({ ...service, ...patch });
  };
  const submit = async () => {
    if (!service || lock.current || (impact && !confirmed)) return;
    const parsed = local ? localAddonSchema.safeParse({ ...service, independent, exclusive }) : globalAddonSchema.safeParse(service);
    if (!parsed.success) { setError('Revisá nombre, foto, precio y proveedores. Usá hasta dos decimales y porcentajes de 0 a 100.'); return; }
    if (changes.some(t => !assignmentSchema.safeParse(t).success)) {
      setError('Revisá el precio y los porcentajes personalizados de las excursiones.'); return;
    }
    setBusy(true);
    lock.current = true;
    try {
      if (photo && !upload.current) upload.current = await uploadImage(photo.file);
      const data = upload.current ? { ...parsed.data, image: upload.current.url, imageKey: upload.current.key } : parsed.data;
      const result = await operationsFetch<{ service?: GlobalAddon; warning?: string }>('/api/admin/reservation-addons', {
        method: 'POST', body: JSON.stringify({
          service: data, id: original?.id, version: original?.version,
          local: local && localOrigin(local, directory), convert: start?.convert && localOrigin(start.convert, directory),
          assignments: changes.length ? changes : undefined,
        }),
      }, getToken);
      if (!local && !result.service?.id) throw new Error('No se pudo verificar el guardado del adicional.');
      if (result.warning) toast.warning(result.warning);
      else toast.success(inlineCurrency ? 'Global creado. Guardá la excursión para confirmar el vínculo.' :
        converting ? 'Adicional convertido y vinculado.' : 'Adicional guardado.');
      onSaved(result.service);
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar el servicio.'); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Dialog open onOpenChange={v => { if (!v) cancel(); }}>
    <DialogContent className="addon-editor flex h-dvh w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-[620px]"
      style={{ top: 0, left: 'auto', right: 0, translate: 'none', borderRadius: 0 }}
      onOpenAutoFocus={e => { if (initial?.showLinks) e.preventDefault(); }}>
      <DialogHeader className="border-b border-slate-200 px-5 py-4 pr-11 text-left sm:px-7 sm:pr-12">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{inlineCurrency ? 'El servicio se crea en el catálogo ahora. El vínculo se confirma al guardar la excursión.'
          : local ? `Los cambios se aplican a ${local.packageTitle}.` : converting ? 'Se conserva la identidad y el historial del adicional en la excursión de origen.'
          : start?.manual ? 'Se usará como modelo para futuras ventas. La reserva original queda intacta.'
          : 'Disponible para reservas en la misma moneda. Elegí en qué excursiones ofrecerlo.'}</DialogDescription>
      </DialogHeader>
      <form id={formId} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-5 text-sm sm:px-7"
        onSubmit={e => { e.preventDefault(); e.stopPropagation(); void submit(); }}>
        {!initial && !start && <div className="space-y-3">
          <AdminCatalogSelect label="Adicional de origen" placeholder="Buscar por excursión o adicional…" value=""
            options={(candidates ?? []).map(({ packageId, packageTitle, addon, currency }) => ({
              value: `${packageId}:${addon.id}`, label: addon.title || 'Sin nombre', detail: `${packageTitle} · ${salePrice(addon.price, currency ?? 'ARS')}`,
            }))} onValueChange={key => {
              const entry = candidates?.find(t => `${t.packageId}:${t.addon.id}` === key);
              if (!entry) return;
              const data = localService(entry, directory);
              setStart({ convert: entry, service: data }); setService(data);
            }} />
          {!candidates?.length && <p className="text-slate-600">No hay adicionales locales para convertir.</p>}
        </div>}
        {service && <fieldset disabled={busy} className="min-w-0 space-y-5">
          <section className="min-w-0 space-y-3">
            <h3 className="font-semibold">Información general</h3>
            <label className="grid gap-1.5">Nombre del servicio<Input required maxLength={80} value={service.title} placeholder="Ej. Traslado aeropuerto"
              onChange={e => change({ title: e.target.value })} /></label>
            {sameTitle && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-950">Ya hay un global con este nombre. Si continuás, quedarán como servicios distintos.</p>}
            <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
              <label className="grid gap-1.5">Precio de venta<Input type="number" required inputMode="decimal" min="0.01" max={999999999} step="0.01"
                value={service.price || ''} onChange={e => change({ price: Number(e.target.value) })} /></label>
              <label className="grid gap-1.5">Moneda<select className={selectStyle} disabled={converting || !!local || !!inlineCurrency || selected.size > 0}
                value={service.currency} onChange={e => change({ currency: globalAddonSchema.shape.currency.parse(e.target.value) })}>
                {globalAddonSchema.shape.currency.options.map(code => <option key={code}>{code}</option>)}</select></label>
            </div>
            <label className="grid gap-1.5">Aplicación<select className={selectStyle} value={service.scope}
              onChange={e => change({ scope: e.target.value === 'per_person' ? 'per_person' : 'per_booking' })}>
              <option value="per_booking">Una vez por reserva</option><option value="per_person">Por pasajero</option></select></label>
            <label className="grid gap-1.5">Descripción
              <textarea rows={2} className="w-full rounded-lg border border-slate-200 p-3" value={service.description ?? ''} maxLength={400}
                placeholder="Qué incluye el servicio (opcional)" onChange={e => change({ description: e.target.value })} /></label>
            {photo || service.image ? <div className="flex flex-wrap items-center gap-3">
              <Image unoptimized alt="Imagen del adicional" className="h-20 w-24 rounded-lg object-cover" width={96} height={80} src={photo?.preview || service.image!} />
              <Button type="button" variant="outline" size="sm" onClick={() => {
                setPhoto(undefined); upload.current = null; change({ image: '', imageKey: null });
              }}>Quitar imagen</Button>
            </div> : <details><summary className="flex cursor-pointer items-center gap-2 py-2 font-medium text-indigo-800">
              <ImagePlus size={16} />Agregar imagen</summary>
              <AdminFilePicker label="Imagen del adicional" description="JPG, PNG o WebP" showSelectedFiles={false}
                accept={{ 'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'] }} maxSize={IMAGE_MAX_SIZE}
                onFilesSelected={([file]) => { edit(); upload.current = null; setPhoto({ file, preview: URL.createObjectURL(file) }); }} />
            </details>}
            <div className="flex flex-wrap gap-5">
              <label className="flex items-center gap-2"><input type="checkbox" checked={service.active} disabled={!!inlineCurrency} onChange={e => change({ active: e.target.checked })} />Activo</label>
              {local ? <label className="flex items-center gap-2"><input type="checkbox" checked={exclusive}
                onChange={e => { edit(); setExclusive(e.target.checked); }} />Exclusivo de esta excursión</label> :
                <label className="flex items-center gap-2"><input type="checkbox" checked={service.favorite} onChange={e => change({ favorite: e.target.checked })} />Favorito</label>}
            </div>
            {!service.active && <p className="text-xs text-amber-900">Se ocultará en ventas nuevas y en la web. Se conservan las reservas anteriores.</p>}
            {initialService && (service.price !== initialService.price || service.scope !== initialService.scope) &&
              <p className="rounded-lg bg-indigo-50 p-3 text-xs text-indigo-950">Precio anterior: {salePrice(initialService.price, initialService.currency)}. El nuevo precio y la aplicación rigen para ventas nuevas. Se mantienen las excepciones.</p>}
          </section>
          <section className="min-w-0 space-y-3 border-t border-slate-200 pt-5">
            <h3 className="font-semibold">Proveedores del servicio</h3>
            {local && <label className="grid gap-1.5">¿Quién presta este servicio?
              <select className={selectStyle} value={independent ? 'independent' : 'principal'} onChange={e => {
                const next = e.target.value === 'independent';
                setIndependent(next); change({ providers: next === wasIndependent ? start.service.providers : [] });
              }}><option value="principal">Proveedor de la excursión</option><option value="independent">Proveedor independiente</option></select></label>}
            <ProviderEditor service={service} directory={directory} change={change} original={initialService}
              principalIds={!independent ? config?.providerIds ?? [] : undefined} />
          </section>
          {!local && !inlineCurrency && <div ref={linkSection}>
            <AddonAssignments service={service} directory={directory} selected={selected} convert={start?.convert}
              change={rows => { edit(); setSelected(rows); }} />
            {!!saved.size && <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => manage('unlink')}>
              <Link2Off />Desvincular excursiones</Button>}
          </div>}
          {impact && <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-950">
            <input required type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} className="mt-0.5 shrink-0" />
            Confirmo la actualización de costos y saldos de reservas anteriores. Los precios vendidos, pagos y comprobantes se conservan. Las asignaciones sin proveedor disponible quedarán en revisión.
          </label>}
        </fieldset>}
      </form>
      <div className="space-y-3 border-t border-slate-200 bg-white px-5 py-4 sm:px-7">
        {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
        {discard ? <div role="alert" className="space-y-2">
          <p className="font-medium">Tenés cambios sin guardar. ¿Querés descartarlos?</p>
          <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" onClick={() => setDiscard(false)}>Seguir editando</Button>
            <Button type="button" variant="destructive" onClick={close}>Descartar cambios</Button></div>
        </div> : <>
          {initialService && service && service.active !== initialService.active && <p className="text-xs text-indigo-950">
            Se {service.active ? 'activará' : 'desactivará'} para ventas nuevas{saved.size > 0 && ` y en ${saved.size} ${saved.size === 1 ? 'excursión vinculada' : 'excursiones vinculadas'}`}. Se conserva el historial.
          </p>}
          {impact && !confirmed && <p className="text-xs text-amber-900">Confirmá el impacto en reservas anteriores al final del formulario.</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {initialService && <Button type="button" variant="ghost" size="sm" className="mr-auto text-rose-700 hover:bg-rose-50 hover:text-rose-800"
              aria-label="Eliminar adicional" disabled={busy} onClick={() => manage('trash')}><Trash2 />Eliminar adicional</Button>}
            <Button type="button" variant="outline" disabled={busy} onClick={cancel}>Cancelar</Button>
            {service && <Button type="submit" form={formId} disabled={busy || independent && !service.providers.length || (!!impact && !confirmed)}>
              {busy ? 'Guardando…' : converting ? 'Convertir y vincular' : inlineCurrency ? 'Crear y agregar' : 'Guardar adicional'}</Button>}
          </div>
        </>}
      </div>
      {action && <AddonActionDialog action={action} getToken={getToken} close={() => setAction(undefined)} onDone={() => onSaved()} />}
    </DialogContent>
  </Dialog>;
}
