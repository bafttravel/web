'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { commissionRuleSchema, MAX_PACKAGE_COMMISSION_HOTELS, type PackageOperationsFormValue } from '@/lib/operations/schemas';
import { EMPTY_RULE, type CommissionRule, type Counterparty } from '@/lib/operations/types';
import { providerRuleLabel as formatCommission } from '@/lib/operations/reservation-provider';
import { normalizeCatalogSearch } from './AdminCatalogSelect';
import CommissionRuleEditor from './CommissionRuleEditor';

const paymentMethods = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'deposit', label: 'Depósito / transferencia' },
  { value: 'creditCard', label: 'Tarjeta de crédito' },
] as const;
type HotelPaymentMethod = (typeof paymentMethods)[number]['value'];
type HotelTerms = PackageOperationsFormValue['hotels'][number];

function CommissionDialog({ hotels, overrides, onApply, onClose }: {
  hotels: Array<Pick<Counterparty, 'id' | 'name'>>;
  overrides: Map<string, HotelTerms>;
  onApply: (method: HotelPaymentMethod, rule: CommissionRule | null) => string | undefined;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<HotelPaymentMethod>('cash');
  const [draft, setDraft] = useState<CommissionRule | null>();
  const [error, setError] = useState('');
  const singleHotel = hotels.length === 1 ? hotels[0] : null;
  const original = singleHotel ? overrides.get(singleHotel.id)?.[method] ?? null : undefined;
  const rule = draft === undefined ? original : draft;
  const replacing = hotels.filter(({ id }) => overrides.get(id)?.[method] != null).length;

  function changeRule(next: CommissionRule | null) {
    setDraft(next);
    setError('');
  }

  function apply() {
    const parsed = commissionRuleSchema.nullable().safeParse(draft);
    if (!parsed.success) {
      setError(draft?.type === 'percent'
        ? 'Ingresá un porcentaje entre 0 y 100.'
        : 'Ingresá un importe válido para la comisión.');
      return;
    }
    const failure = onApply(method, parsed.data);
    if (failure) setError(failure);
  }

  return <DialogContent className="max-h-[90dvh] overflow-y-auto">
    <DialogHeader>
      <DialogTitle>Configurar comisión</DialogTitle>
      <DialogDescription>
        {singleHotel?.name ?? `${hotels.length} hoteles seleccionados`}. El cambio se aplica solo al medio de pago elegido.
      </DialogDescription>
    </DialogHeader>
    <div className="space-y-4">
      <label className="block space-y-1 text-sm font-medium">
        <span>Medio de pago</span>
        <select className="block h-10 w-full rounded-md border bg-white px-2 text-sm" value={method} onChange={(event) => {
          setMethod(event.target.value as HotelPaymentMethod);
          setDraft(undefined);
          setError('');
        }}>
          {paymentMethods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="block space-y-1 text-sm font-medium">
        <span>Condición de comisión</span>
        <select className="block h-10 w-full rounded-md border bg-white px-2 text-sm"
          value={rule === undefined ? '' : rule === null ? 'default' : 'custom'}
          onChange={(event) => changeRule(event.target.value === 'default' ? null : original ?? { ...EMPTY_RULE, value: Number.NaN })}>
          <option value="" disabled>Elegí una condición</option>
          <option value="default">Usar comisión del hotel</option>
          <option value="custom">Definir comisión para esta excursión</option>
        </select>
      </label>
      {rule && <CommissionRuleEditor label="Comisión" value={rule} onChange={changeRule} allowBlank />}
      {!singleHotel && replacing > 0 && <p className="text-sm text-slate-600">
        {replacing === 1 ? 'Se reemplazará 1 condición existente' : `Se reemplazarán ${replacing} condiciones existentes`} para este medio de pago.
      </p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
    <DialogFooter>
      <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
      <Button type="button" onClick={apply} disabled={draft === undefined}>Aplicar comisión</Button>
    </DialogFooter>
  </DialogContent>;
}

export default function PackageHotelCommissions({ hotels, value, onChange }: {
  hotels: Counterparty[];
  value: HotelTerms[];
  onChange: (terms: HotelTerms[]) => void;
}) {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');

  const overrides = new Map(value.map((row) => [row.hotelId, row]));
  const catalogIds = new Set(hotels.map(({ id }) => id));
  const selectableHotels = hotels.filter(({ id, active }) => active || overrides.has(id));
  const activeIds = selectableHotels.filter(({ active }) => active).map(({ id }) => id);
  const selectedHotels = selectableHotels.filter(({ id }) => selectedIds.has(id));
  const unavailable = value.filter(({ hotelId }) => !catalogIds.has(hotelId)).map(({ hotelId }) => ({
    id: hotelId, name: `Hotel no disponible (${hotelId})`, address: '', active: false,
  }));
  const searchTerms = normalizeCatalogSearch(query).split(' ').filter(Boolean);
  const visibleHotels = [...selectableHotels, ...unavailable].filter(({ name, address }) => {
    const text = normalizeCatalogSearch(`${name} ${address ?? ''}`);
    return searchTerms.every((word) => text.includes(word));
  }).sort((a, b) => a.name.localeCompare(b.name, 'es'));

  function toggleHotel(id: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function applyCommission(method: HotelPaymentMethod, rule: CommissionRule | null) {
    const next = new Map(overrides);
    for (const { id } of selectedHotels) {
      const current = next.get(id) ?? { hotelId: id, cash: null, deposit: null, creditCard: null };
      const updated = { ...current, [method]: rule };
      if (paymentMethods.some(({ value }) => updated[value] != null)) next.set(id, updated);
      else next.delete(id);
    }
    if (next.size > MAX_PACKAGE_COMMISSION_HOTELS) {
      return `Podés guardar condiciones propias para hasta ${MAX_PACKAGE_COMMISSION_HOTELS} hoteles por excursión. Reducí la selección.`;
    }
    onChange([...next.values()]);
    setEditing(false);
    setNotice('Comisión aplicada. Guardá la excursión para confirmar los cambios.');
  }

  return <div className="space-y-3">
    <label htmlFor={searchId} className="block text-sm font-medium">Buscar hotel</label>
    <Input id={searchId} type="search" placeholder="Nombre o dirección" value={query} onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline"
        disabled={!activeIds.length || (selectedHotels.length === activeIds.length && activeIds.every((id) => selectedIds.has(id)))}
        onClick={() => setSelectedIds(new Set(activeIds))}>Seleccionar todos los hoteles activos</Button>
      <Button type="button" size="sm" variant="ghost" disabled={!selectedHotels.length}
        onClick={() => setSelectedIds(new Set())}>Limpiar selección</Button>
      <span role="status" className="text-sm text-slate-600">
        {selectedHotels.length} {selectedHotels.length === 1 ? 'hotel seleccionado' : 'hoteles seleccionados'}
      </span>
    </div>

    {visibleHotels.length > 0 ? <ul aria-label="Hoteles del directorio" className="max-h-64 divide-y overflow-y-auto overscroll-contain rounded-md border">
      {visibleHotels.map(({ id, name, address, active }) => {
        const saved = overrides.get(id);
        const exists = catalogIds.has(id);
        const rates = paymentMethods.flatMap(({ value, label }) => {
          const rule = saved?.[value];
          return rule ? [`${label}: ${formatCommission(rule)}`] : [];
        });
        return <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
          <label className="flex min-w-0 flex-1 items-start gap-2 text-sm">
            <Checkbox className="mt-1" aria-label={name} disabled={!exists}
              checked={exists && selectedIds.has(id)} onCheckedChange={(checked) => toggleHotel(id, checked === true)} />
            <span className="min-w-0 break-words">
              <strong>{name}{exists && !active ? ' (inactivo)' : ''}</strong>
              {address && <small className="block text-slate-600">{address}</small>}
              <small className="block text-slate-600">{rates.length ? rates.join(' · ') : 'Usa las comisiones del hotel'}</small>
            </span>
          </label>
          {saved && <Button type="button" size="sm" variant="ghost" aria-label={`Quitar condiciones de ${name}`} onClick={() => {
            onChange(value.filter(({ hotelId }) => hotelId !== id));
            if (!active) toggleHotel(id, false);
            setNotice('Condiciones quitadas. Guardá la excursión para confirmar los cambios.');
          }}>Quitar condiciones</Button>}
        </li>;
      })}
    </ul> : <p className="text-sm text-slate-600">{searchTerms.length ? 'No hay hoteles que coincidan con la búsqueda.' : 'No hay hoteles activos en el directorio.'}</p>}

    <Dialog open={editing} onOpenChange={setEditing}>
      <div className="flex flex-wrap items-center gap-3">
        <DialogTrigger asChild>
          <Button type="button" variant="outline" disabled={!selectedHotels.length}>Configurar comisión</Button>
        </DialogTrigger>
        {notice && <p role="status" className="text-sm text-slate-600">{notice}</p>}
      </div>
      {editing && <CommissionDialog hotels={selectedHotels} overrides={overrides} onApply={applyCommission} onClose={() => setEditing(false)} />}
    </Dialog>
  </div>;
}
