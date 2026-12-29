'use client';

import { useId, useRef, useState, type MouseEvent } from 'react';
import { Building2, Check, ChevronDown, Pencil, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { resolveHotelCommissions } from '@/lib/operations/hotel-commissions';
import { commissionRuleSchema, MAX_PACKAGE_COMMISSION_HOTELS, type PackageOperationsFormValue } from '@/lib/operations/schemas';
import { EMPTY_RULE, type CommissionRule, type Counterparty } from '@/lib/operations/types';
import { providerRuleLabel as formatCommission, sameProviderRule as sameCommission } from '@/lib/operations/reservation-provider';
import { normalizeCatalogSearch } from './AdminCatalogSelect';
import CommissionRuleEditor from './CommissionRuleEditor';

const paymentMethods = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'deposit', label: 'Depósito / transferencia' },
  { value: 'creditCard', label: 'Tarjeta de crédito' },
] as const;
type HotelPaymentMethod = (typeof paymentMethods)[number]['value'];
type HotelTerms = PackageOperationsFormValue['hotels'][number];
type DirectoryHotel = Pick<Counterparty, 'id' | 'name' | 'active' | 'address'> & { commissions?: Counterparty['commissions']; unavailable?: true };
type RateFilter = 'all' | 'custom' | 'inherited';

function hasCustomRates(terms: HotelTerms | undefined) {
  return paymentMethods.some(({ value }) => terms?.[value] != null);
}

function CommissionDialog({ hotels, overrides, onApply, onClose, restoreFocus }: {
  hotels: DirectoryHotel[];
  overrides: Map<string, HotelTerms>;
  onApply: (ids: string[], method: HotelPaymentMethod, rule: CommissionRule | null) => string | undefined;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [method, setMethod] = useState<HotelPaymentMethod>('cash');
  const [draft, setDraft] = useState<CommissionRule | null>();
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [error, setError] = useState('');
  const singleHotel = hotels.length === 1 ? hotels[0] : null;
  const original = singleHotel ? overrides.get(singleHotel.id)?.[method] ?? null : undefined;
  const rule = draft === undefined ? original : draft;
  const customCount = hotels.filter(({ id }) => overrides.get(id)?.[method] != null).length;
  const preserving = !singleHotel && !replaceExisting ? customCount : 0;
  const changes = hotels.filter(({ id }) => {
    const current = overrides.get(id)?.[method] ?? null;
    if (current && !singleHotel && !replaceExisting) return false;
    if (draft == null) return draft === null && current !== null;
    return !sameCommission(current ?? undefined, draft);
  });
  const parsed = commissionRuleSchema.nullable().safeParse(draft);
  const methodLabel = paymentMethods.find(({ value }) => value === method)?.label;
  const targetLabel = singleHotel?.name ?? `${hotels.length} hoteles seleccionados`;

  function changeRule(next: CommissionRule | null) {
    setDraft(next);
    setError('');
  }

  function apply() {
    if (!parsed.success) {
      setError(draft?.type === 'percent'
        ? 'Ingresá un porcentaje entre 0 y 100.'
        : 'Ingresá un importe válido para la comisión.');
      return;
    }
    const failure = onApply(changes.map(({ id }) => id), method, parsed.data);
    if (failure) setError(failure);
  }

  return <DialogContent className="admin-hotel-commission-dialog max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={(event) => {
    event.preventDefault();
    restoreFocus();
  }}>
    <DialogHeader className="pr-6 text-left">
      <DialogTitle>Configurar comisión</DialogTitle>
      <DialogDescription>{targetLabel}. Solo se modifica el medio de pago elegido.</DialogDescription>
    </DialogHeader>
    <div className="admin-hotel-commission-fields">
      <div className="admin-hotel-commission-field-grid">
        <label>
          <span>Medio de pago</span>
          <select value={method} onChange={(event) => {
            setMethod(event.target.value as HotelPaymentMethod);
            setDraft(undefined);
            setReplaceExisting(false);
            setError('');
          }}>
            {paymentMethods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>
          <span>Condición de comisión</span>
          <select value={rule === undefined ? '' : rule === null ? 'default' : 'custom'}
            onChange={(event) => changeRule(event.target.value === 'default' ? null : original ?? { ...EMPTY_RULE, value: Number.NaN })}>
            <option value="" disabled>Elegí una condición</option>
            <option value="default">Usar comisión del hotel</option>
            <option value="custom">Definir para esta excursión</option>
          </select>
        </label>
      </div>
      {rule && <CommissionRuleEditor label="Comisión" value={rule} onChange={changeRule} allowBlank hidePercentageCurrency />}
      {!singleHotel && customCount > 0 && <label className="admin-hotel-replacement">
        <span>Condiciones personalizadas ({customCount})</span>
        <select value={replaceExisting ? 'replace' : 'keep'} onChange={(event) => {
          setReplaceExisting(event.target.value === 'replace');
          setError('');
        }}>
          <option value="keep">Conservar las condiciones existentes</option>
          <option value="replace">Reemplazar las condiciones existentes</option>
        </select>
      </label>}
      <dl className="admin-hotel-change-preview" aria-label="Resumen del cambio" aria-live="polite">
        <div><dt>Medio de pago</dt><dd>{methodLabel}</dd></div>
        <div><dt>Comisión</dt><dd>{rule === null ? 'Del hotel' : rule && Number.isFinite(rule.value) ? formatCommission(rule) : 'Por definir'}</dd></div>
        <div><dt>Hoteles a modificar</dt><dd>{parsed.success ? `${changes.length} de ${hotels.length}` : '—'}</dd></div>
        {!singleHotel && preserving > 0 && <div><dt>Conservan su condición</dt><dd>{preserving}</dd></div>}
      </dl>
      {parsed.success && !changes.length && <p className="admin-caption text-slate-600">No hay cambios para este medio de pago con la configuración elegida.</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
    <DialogFooter>
      <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
      <Button type="button" onClick={apply} disabled={draft === undefined || (parsed.success && !changes.length)}>
        <Check aria-hidden="true" /> Aplicar comisión
      </Button>
    </DialogFooter>
  </DialogContent>;
}

function HotelRow({ hotel, terms, confirmed, selected, onSelect, onConfirm, onEdit, onRemoveTerms,readOnly }: {
  readOnly?:boolean;
  hotel: DirectoryHotel;
  terms?: HotelTerms;
  confirmed: boolean;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onConfirm: () => void;
  onEdit: (event: MouseEvent<HTMLButtonElement>) => void;
  onRemoveTerms: () => void;
}) {
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const rates = resolveHotelCommissions(hotel.commissions, terms);
  const personalized = paymentMethods.filter(({ value }) => terms?.[value] != null).length;

  return <tr role="row" className="admin-hotel-row" data-selected={selected} data-expanded={expanded}>
    <td role="cell" className="admin-hotel-identity">
      {!readOnly&&<Checkbox className="admin-hotel-checkbox" aria-label={`Seleccionar ${hotel.name}`}
        checked={selected} disabled={!hotel.active} onCheckedChange={(checked) => onSelect(checked === true)} />}
      <span className="admin-hotel-row-icon" aria-hidden="true"><Building2 size={18} /></span>
      <div className="admin-hotel-name">
        <strong>{hotel.name}</strong>
        {hotel.address && <small>{hotel.address}</small>}
        {!hotel.active && <span className="admin-hotel-badge" data-tone="inactive">{hotel.unavailable ? 'Fuera del directorio' : 'Inactivo'}</span>}
        {confirmed && <span className="admin-hotel-badge" data-tone="confirmed">Incluido en la excursión</span>}
        {hotel.active && personalized > 0 && <span className="admin-hotel-mobile-status">{personalized} {personalized === 1 ? 'condición propia' : 'condiciones propias'}</span>}
      </div>
    </td>
    <td role="cell" className="admin-hotel-rates-cell">
      <dl id={detailsId} className="admin-hotel-rate-grid">
        {paymentMethods.map(({ value, label }) => {
          const rate = rates[value];
          const isCustom = terms?.[value] != null;
          return <div key={value} className="admin-hotel-rate">
            <dt>{label}</dt>
            <dd>
              <strong>{rate ? formatCommission(rate) : '—'}</strong>
              <span className="admin-hotel-badge" data-tone={isCustom ? 'custom' : 'inherited'}>
                {isCustom ? 'Personalizada' : rate ? 'Del hotel' : 'Sin definir'}
              </span>
            </dd>
          </div>;
        })}
      </dl>
    </td>
    <td role="cell" className="admin-hotel-row-actions">
      {!readOnly&&(confirmed || hotel.active) && <Button type="button" variant={confirmed ? 'ghost' : 'default'} size="sm"
        aria-label={confirmed ? `Quitar ${hotel.name} de la excursión` : `Confirmar hotel ${hotel.name}`}
        onClick={onConfirm}>{confirmed ? 'Quitar hotel' : 'Confirmar hotel'}</Button>}
      <Button type="button" variant="ghost" size="sm" className="admin-hotel-expand"
        aria-label={expanded ? 'Ocultar comisiones' : 'Ver comisiones'}
        aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded((open) => !open)}>
        Comisiones <ChevronDown aria-hidden="true" />
      </Button>
      {!readOnly&&!hotel.unavailable && (hotel.active || terms) && <Button type="button" variant="outline" size="sm" aria-label={`Editar comisión de ${hotel.name}`} onClick={onEdit}>
        <Pencil aria-hidden="true" /> Editar
      </Button>}
      {!readOnly&&terms && <Button type="button" variant="ghost" size="sm" aria-label={`Quitar condiciones de ${hotel.name}`}
        title="Quitar condiciones de esta excursión" onClick={onRemoveTerms}>
        <Trash2 aria-hidden="true" />{hotel.unavailable && 'Quitar condiciones'}
      </Button>}
    </td>
  </tr>;
}

export default function PackageHotelCommissions({ hotels, value, sellerHotelIds, onChange, onSellersChange,readOnly }: {
  readOnly?:boolean;
  hotels: Counterparty[];
  value: HotelTerms[];
  sellerHotelIds?: string[];
  onChange: (terms: HotelTerms[]) => void;
  onSellersChange: (ids: string[]) => void;
}) {
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RateFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<DirectoryHotel[] | null>(null);
  const [notice, setNotice] = useState('');

  const overrides = new Map(value.map((row) => [row.hotelId, row]));
  const confirmedIds = new Set(sellerHotelIds);
  const catalogIds = new Set(hotels.map(({ id }) => id));
  const activeHotels = hotels.filter(({ active }) => active);
  const selectedHotels = activeHotels.filter(({ id }) => selectedIds.has(id));
  const allSelected = activeHotels.length > 0 && selectedHotels.length === activeHotels.length;
  const pendingConfirmation = selectedHotels.filter(({ id }) => !confirmedIds.has(id));
  const knownIds = new Set([...confirmedIds, ...overrides.keys()]);
  const unavailable: DirectoryHotel[] = [...knownIds].filter((id) => !catalogIds.has(id)).map((hotelId) => ({
    id: hotelId, name: `Hotel no disponible (${hotelId})`, address: '', active: false, unavailable: true,
  }));
  const directory = [...hotels, ...unavailable];
  const searchTerms = normalizeCatalogSearch(query).split(' ').filter(Boolean);
  const visibleHotels = directory.filter(({ id, name, address }) => {
    const text = normalizeCatalogSearch(`${name} ${address ?? ''}`);
    if (filter !== 'all' && (filter === 'custom') !== hasCustomRates(overrides.get(id))) return false;
    return searchTerms.every((word) => text.includes(word));
  }).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'es'));
  const visibleIds = new Set(visibleHotels.map(({ id }) => id));
  const hiddenSelection = selectedHotels.filter(({ id }) => !visibleIds.has(id)).length;
  const customizedHotels = value.filter(hasCustomRates).length;

  function selectAll(checked: boolean) {
    setSelectedIds(new Set(checked ? activeHotels.map(({ id }) => id) : []));
  }

  function toggleHotel(id: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function openEditor(event: MouseEvent<HTMLButtonElement>, targets: DirectoryHotel[]) {
    opener.current = event.currentTarget;
    setEdit(targets);
  }

  function confirmHotels(targets: DirectoryHotel[]) {
    onSellersChange([...new Set([...confirmedIds, ...targets.map(({ id }) => id)])]);
    setNotice(`${targets.length === 1 ? 'Hotel incluido' : `${targets.length} hoteles incluidos`}. Guardá la excursión para aplicar el cambio en Ventas.`);
  }

  function removeHotel(id: string) {
    onSellersChange([...confirmedIds].filter((confirmedId) => confirmedId !== id));
    setNotice('Hotel quitado. Guardá la excursión para aplicar el cambio en Ventas.');
  }

  function applyCommission(ids: string[], method: HotelPaymentMethod, rule: CommissionRule | null) {
    const next = new Map(overrides);
    for (const id of ids) {
      const current = next.get(id) ?? { hotelId: id, cash: null, deposit: null, creditCard: null };
      const updated = { ...current, [method]: rule };
      if (hasCustomRates(updated)) next.set(id, updated);
      else next.delete(id);
    }
    if (next.size > MAX_PACKAGE_COMMISSION_HOTELS) {
      return `Podés guardar condiciones propias para hasta ${MAX_PACKAGE_COMMISSION_HOTELS} hoteles por excursión. Reducí la selección.`;
    }
    onChange([...next.values()]);
    setEdit(null);
    setNotice(`${ids.length === 1 ? '1 hotel actualizado' : `${ids.length} hoteles actualizados`}. Guardá la excursión para confirmar los cambios.`);
  }

  return <div className="admin-excursion-hotels">
    <header className="admin-hotel-workspace-header">
      <div className="admin-hotel-heading">
        <span className="admin-operation-icon"><Building2 aria-hidden="true" size={21} /></span>
        <div>
          <p className="admin-operation-kicker">Condiciones comerciales</p>
          <h3 className="admin-section-title">Comisiones de hoteles</h3>
          <p className="admin-operation-description">Configurá la comisión por hotel y medio de pago. Se calcula sobre la venta neta, incluidos los adicionales.</p>
        </div>
      </div>
      <dl className="admin-hotel-totals" aria-label="Resumen del directorio">
        <div><dt>Hoteles activos</dt><dd>{activeHotels.length}</dd></div>
        <div><dt>Incluidos en la excursión</dt><dd>{confirmedIds.size}</dd></div>
        <div><dt>Con condiciones propias</dt><dd>{customizedHotels}</dd></div>
      </dl>
    </header>
    {sellerHotelIds === undefined && <p className="admin-operation-description">
      Esta excursión admite cualquier hotel activo en Ventas hasta que guardes una lista de hoteles confirmados.
    </p>}

    <div className="admin-hotel-directory">
      <div className="admin-hotel-toolbar">
        <label htmlFor={searchId} className="admin-hotel-search-label">
          <span>Buscar hotel</span>
          <span className="admin-search-input">
            <Search size={17} aria-hidden="true" />
            <Input ref={searchRef} id={searchId} type="search" placeholder="Nombre o dirección" value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
          </span>
        </label>
        <label className="admin-hotel-filter">
          <span>Tipo de comisión</span>
          <select value={filter} onChange={(event) => setFilter(event.target.value as RateFilter)}>
            <option value="all">Todas las condiciones</option>
            <option value="custom">Con condiciones propias</option>
            <option value="inherited">Sin condiciones propias</option>
          </select>
        </label>
        <p className="admin-hotel-result-count" role="status">{visibleHotels.length} de {directory.length} hoteles</p>
      </div>
      {!readOnly&&<div className="admin-hotel-selection">
        <div role="status">
          <strong>{selectedHotels.length} {selectedHotels.length === 1 ? 'hotel seleccionado' : 'hoteles seleccionados'}</strong>
          <p>{hiddenSelection > 0 ? `${hiddenSelection} fuera de los filtros actuales.` : '«Todos» selecciona los hoteles activos del directorio.'}</p>
        </div>
        <div className="admin-hotel-selection-buttons">
          <Button type="button" variant="outline" disabled={!activeHotels.length || allSelected} onClick={() => selectAll(true)}>Todos</Button>
          <Button type="button" variant="ghost" disabled={!selectedHotels.length} onClick={() => setSelectedIds(new Set())}>Limpiar selección</Button>
          <Button type="button" variant="outline" disabled={!selectedHotels.length} onClick={(event) => openEditor(event, selectedHotels)}>Editar comisiones</Button>
          <Button type="button" disabled={!pendingConfirmation.length} onClick={() => confirmHotels(pendingConfirmation)}>Confirmar seleccionados</Button>
        </div>
      </div>}
      <table role="table" className="admin-hotel-table" aria-label="Hoteles del directorio">
        <thead role="rowgroup">
          <tr role="row" className="admin-hotel-column-headings">
            <th role="columnheader" scope="col" className="admin-hotel-identity">
              {!readOnly&&<Checkbox className="admin-hotel-checkbox" aria-label="Seleccionar todos los hoteles activos"
                checked={allSelected || (selectedHotels.length > 0 && 'indeterminate')}
                disabled={!activeHotels.length} onCheckedChange={(checked) => selectAll(checked === true)} />}
              Hotel
            </th>
            <th role="columnheader" scope="col" className="admin-hotel-rate-headings">
              {paymentMethods.map(({ value, label }) => <span key={value}>{label}</span>)}
            </th>
            <th role="columnheader" scope="col">Acciones</th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="admin-hotel-rows">
          {visibleHotels.map((hotel) => <HotelRow key={hotel.id} hotel={hotel} terms={overrides.get(hotel.id)} readOnly={readOnly}
            confirmed={confirmedIds.has(hotel.id)} selected={hotel.active && selectedIds.has(hotel.id)}
            onSelect={(checked) => toggleHotel(hotel.id, checked)}
            onConfirm={() => confirmedIds.has(hotel.id) ? removeHotel(hotel.id) : confirmHotels([hotel])}
            onEdit={(event) => openEditor(event, [hotel])}
            onRemoveTerms={() => {
              onChange(value.filter(({ hotelId }) => hotelId !== hotel.id));
              setNotice('Condiciones quitadas. Guardá la excursión para confirmar los cambios.');
            }} />)}
        </tbody>
      </table>
      {!visibleHotels.length && <div className="admin-hotel-empty">
        <Building2 size={22} aria-hidden="true" />
        <strong>{directory.length ? 'No hay hoteles que coincidan' : 'No hay hoteles en el directorio'}</strong>
        {directory.length > 0 && <Button type="button" variant="outline" onClick={() => { setQuery(''); setFilter('all'); }}>Limpiar filtros</Button>}
      </div>}
      <div className="admin-hotel-directory-footer">
        <span><span className="admin-hotel-badge" data-tone="custom">Personalizada</span> Condición de esta excursión</span>
        <span><span className="admin-hotel-badge" data-tone="inherited">Del hotel</span> Condición del directorio</span>
      </div>
    </div>
    {notice && <p className="admin-hotel-notice" role="status"><Check size={16} aria-hidden="true" /> {notice}</p>}
    <Dialog open={edit !== null} onOpenChange={(open) => { if (!open) setEdit(null); }}>
      {edit && <CommissionDialog hotels={edit} overrides={overrides} onApply={applyCommission} onClose={() => setEdit(null)}
        restoreFocus={() => (opener.current?.isConnected ? opener.current : searchRef.current)?.focus()} />}
    </Dialog>
  </div>;
}
