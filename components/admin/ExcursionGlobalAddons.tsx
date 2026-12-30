'use client';

import { useState } from 'react';
import { Link2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { applyGlobalLink, globalAddonSchema, type AddonLink, type GlobalAddon } from '@/lib/operations/global-addons';
import { EMPTY_PACKAGE_OPERATIONS } from '@/lib/operations/types';
import { createEmptyAddon, MAX_PACKAGE_ADDONS, type AddonFormItem } from '@/lib/packages/package-addons';
import { formatSaleAmount } from '@/lib/utils/currency';
import AdminCatalogSelect from './AdminCatalogSelect';
import AddonEditor from './AddonEditor';
import { LinkExceptions } from './AddonAssignments';
import { emptyService } from './addon-catalog';
import { AddonDirectoryStatus, useAddonDirectory } from './ReservationAddonServices';
import type { PackageFormProps } from './PackageForm';

export function GlobalAddonPicker({ form, disabled, onAdd }: {
  form: PackageFormProps; disabled?: boolean; onAdd?: (item: AddonFormItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const [create, setCreate] = useState(false);
  const directory = useAddonDirectory(open || create, form.getAddonToken);
  const ops = form.watch('operations') ?? EMPTY_PACKAGE_OPERATIONS;
  const currency = form.watch('moneda') || 'ARS';
  const options = directory.globals.filter(item => item.active && item.currency === currency &&
    !ops.addonLinks?.some(link => link.globalId === item.id && form.addons.some(a => a.id === link.addonId)));
  const add = (service: GlobalAddon) => {
    const item = { ...createEmptyAddon(), description: service.description ?? '', image: service.image ?? '', imageKey: service.imageKey ?? null };
    const next = applyGlobalLink([item], ops,
      { addonId: item.id, globalId: service.id, version: service.version }, service);
    form.setValue('operations', { ...ops, addonProviders: next.addonProviders, addonLinks: next.addonLinks },
      { shouldDirty: true, shouldValidate: true });
    if (onAdd) onAdd(next.addons[0]);
    else form.onAddonsChange([...form.addons, next.addons[0]]);
    setOpen(false);
  };
  const blocked = disabled || form.addons.length >= MAX_PACKAGE_ADDONS;
  const code = globalAddonSchema.shape.currency.safeParse(currency).data;
  return <div className="mb-3 min-w-0 space-y-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3 text-sm text-indigo-950">
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={blocked}
        aria-expanded={open} onClick={() => { setCreate(false); setOpen(!open); }}><Link2 size={15} />Vincular adicional global</Button>
      <Button type="button" variant="outline" disabled={blocked || !code}
        onClick={() => { setOpen(false); setCreate(!create); }}><Plus size={15} />Crear adicional global</Button>
    </div>
    {(open || create) && <AddonDirectoryStatus directory={directory} />}
    {create && directory.loaded && code && <AddonEditor initial={{ service: { ...emptyService, currency: code } }} inlineCurrency={code}
      getToken={form.getAddonToken} directory={directory} close={() => setCreate(false)} onSaved={service => {
        setCreate(false); directory.retry(); if (service) add(service);
      }} />}
    {open && <>
      {directory.ready && <AdminCatalogSelect label="Adicional global" value="" disabled={disabled}
        placeholder="Buscar servicio o proveedor…" options={options.map(item => ({ value: item.id, label: item.title,
          detail: [formatSaleAmount(Math.round(item.price * 100), currency), item.scope === 'per_person' ? 'Por pasajero' : 'Por reserva',
            ...item.providers.map(row => directory.parties.get(row.providerId)?.name)].join(' · ') }))}
        onValueChange={id => { const item = options.find(row => row.id === id); if (item) add(item); }} />}
      <p className="text-xs">{options.length || !directory.ready ? 'Se mantienen sincronizados el precio y las tarifas, salvo las excepciones de esta excursión.'
        : `Sin servicios globales disponibles en ${currency}.`}{' '}
        <a className="underline" href="/admin/adicionales" target="_blank" rel="noopener">Administrar catálogo</a></p>
    </>}
  </div>;
}

export function LinkedAddonTerms({ form, link, item, readOnly, rowTitle }: {
  form: PackageFormProps; link: AddonLink; item: AddonFormItem; readOnly?: boolean; rowTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const directory = useAddonDirectory(open && !readOnly, form.getAddonToken);
  const service = directory.globals.find(s => s.id === link.globalId);
  const ops = form.watch('operations') ?? EMPTY_PACKAGE_OPERATIONS;
  const terms = ops.addonProviders?.filter(t => t.addonId === item.id) ?? [];
  const currency = form.watch('moneda') || 'ARS';
  const update = (patch: Partial<AddonLink>) => {
    if (!service) return;
    const merged = { ...link, ...patch };
    if (merged.price === undefined) delete merged.price;
    const next = applyGlobalLink(form.addons, ops, merged, service);
    form.onAddonsChange(next.addons);
    form.setValue('operations', { ...ops, addonProviders: next.addonProviders, addonLinks: next.addonLinks },
      { shouldDirty: true, shouldValidate: true });
  };
  return <section className="min-w-0 space-y-3 rounded-xl border border-indigo-100 bg-white p-3 text-sm">
    <strong className="block break-words">{rowTitle || 'Catálogo global'} · {item.scope === 'per_booking' ? 'Por reserva' : 'Por pasajero'}</strong>
    {item.globalInactive && <p className="text-amber-900">Inactivo en el catálogo global. Se conserva el historial.</p>}
    <p className="text-xs">{link.price === undefined ? 'Precio global' : 'Precio de esta excursión'}: {formatSaleAmount(Math.round(item.price * 100), currency)}</p>
    {terms.map(t => <div key={t.providerId} className="flex flex-wrap justify-between gap-1 text-xs">
      <span>{form.directory?.find(p => p.id === t.providerId)?.name || directory.parties.get(t.providerId)?.name || 'Proveedor'} · {t.percent}%
        {link.overrides?.some(row => row.providerId === t.providerId) && ' · Personalizado'}</span>
      <b>{formatSaleAmount(Math.round(Math.round(item.price * 100) * t.percent / 100), currency)}</b>
    </div>)}
    {!readOnly && <Button type="button" size="sm" variant="outline" aria-expanded={open}
      onClick={() => setOpen(!open)}>Personalizar condiciones</Button>}
    {open && !readOnly && <div className="space-y-3 border-t pt-3">
      <AddonDirectoryStatus directory={directory} />
      {directory.ready && service && <LinkExceptions service={service} directory={directory}
        terms={{ price: link.price, overrides: link.overrides ?? [] }} change={update} />}
    </div>}
  </section>;
}
