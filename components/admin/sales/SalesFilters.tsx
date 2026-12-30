import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowCounterClockwise, ArrowsDownUp, Buildings, CalendarBlank, CaretDown, Coins, Funnel, Handshake,
  ListChecks, MagnifyingGlass, MapPin, MicrosoftExcelLogo, SlidersHorizontal, Storefront, SuitcaseSimple,
  Ticket, Trash, UserCircle, X, type Icon,
} from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { argentinaDateKey } from '@/lib/admin/dates';
import { salesStatuses } from '@/lib/admin/sales-page';
import { initialSalesFilters, saleOrigins, salesOrderLabels, type salesOptions, type filterSales, type SalesFilters as Filters } from '@/lib/admin/sales-workspace';
import AdminCatalogSelect from '../AdminCatalogSelect';
import AdminDatePicker from '../AdminDatePicker';
import { reservationDisplayStatusLabels as labels } from '../ReservationStatusBadge';

const primary = [
  ['hotel', 'Hotel vendedor', Buildings], ['excursion', 'Excursión', SuitcaseSimple],
  ['provider', 'Proveedor', Handshake], ['vendor', 'Vendedor referido', UserCircle],
] as const;

function Field({ label, icon: Icon, children }: { label: string; icon: Icon; children: ReactNode }) {
  return <label><span><Icon aria-hidden="true" />{label}</span>{children}</label>;
}

export default function SalesFilters({ filters: f, update, options, result, exportExcel, exporting, incomplete }: {
  incomplete?: boolean;
  filters: Filters; update: (patch: Partial<Filters>) => void; options: ReturnType<typeof salesOptions>;
  result: ReturnType<typeof filterSales>; exportExcel: () => void; exporting: boolean;
}) {
  const search = useRef<HTMLInputElement>(null);
  const advancedCount = [f.createdFrom, f.createdTo, f.channel, f.origin, f.pickup, f.currency, f.extras !== 'all', f.extraName].filter(Boolean).length;
  const [more, setMore] = useState(advancedCount > 0);
  const hasFilters = advancedCount || f.search || f.view || f.from || f.to || f.statuses.length ||
    f.order !== 'created' || f.direction !== 'desc' || primary.some(([key]) => f[key]);
  const today = argentinaDateKey();
  const catalog = (key: keyof typeof options, label: string, icon: Icon) =>
    <Field key={key} label={label} icon={icon}>
      <AdminCatalogSelect label={label} value={f[key]} onValueChange={value => update({ [key]: value })}
        options={[{ value: '', label: key === 'excursion' ? 'Todas' : 'Todos' }, ...options[key]]} />
    </Field>;
  const dateRange = (label: string, from: 'from' | 'createdFrom', to: 'to' | 'createdTo') => <>
    <label><span>{label} <span>desde</span></span>
      <AdminDatePicker aria-label={`${label} desde`} value={f[from]} max={f[to] || undefined} onValueChange={value => update({ [from]: value })} />
    </label>
    <label><span>{label} <span>hasta</span></span>
      <AdminDatePicker aria-label={`${label} hasta`} value={f[to]} min={f[from] || undefined} onValueChange={value => update({ [to]: value })} />
    </label>
  </>;
  const statusLabel = f.statuses.length === 1 ? labels[f.statuses[0]] : f.statuses.length ? `${f.statuses.length} seleccionados` : 'Todos';
  return <section className="admin-payment-filter-panel" aria-label="Filtros de ventas">
    <header className="admin-payment-filter-header">
      <div>
        <span className="admin-payment-filter-icon"><SlidersHorizontal size={19} aria-hidden="true" /></span>
        <h3>Filtros</h3>
        <span role="status" className="liquidation-result-count">{result.rows.length} {result.rows.length === 1 ? 'resultado' : 'resultados'}</span>
      </div>
      <div className="liquidation-filter-actions">
        {!!hasFilters && <Button variant="ghost" onClick={() => { update(initialSalesFilters); setMore(false); }}>
          <ArrowCounterClockwise aria-hidden="true" />Limpiar filtros
        </Button>}
        <Button variant="outline" className="liquidation-export" disabled={incomplete || exporting || !result.rows.length} onClick={exportExcel}>
          <MicrosoftExcelLogo weight="fill" aria-hidden="true" />{exporting ? 'Exportando…' : 'Exportar a Excel'}
        </Button>
      </div>
    </header>
    <div className="admin-payment-filter-body">
      <div className="admin-payment-filters">
        {primary.map(([key, label, icon]) => catalog(key, label, icon))}
        {dateRange('Fecha de excursión', 'from', 'to')}
        <div className="sales-status-filter">
          <span><ListChecks aria-hidden="true" />Estado de reserva</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="sales-status-trigger" aria-label={`Estado de reserva: ${statusLabel}`}>
                <span className="truncate">{statusLabel}</span><CaretDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-w-[calc(100vw-24px)]">
              <DropdownMenuItem onSelect={() => update({ statuses: [] })}>Todos los estados</DropdownMenuItem>
              {salesStatuses.map(status => {
                const checked = f.statuses.includes(status);
                return <DropdownMenuCheckboxItem key={status} checked={checked} onSelect={event => event.preventDefault()}
                  onCheckedChange={() => update({ statuses: checked ? f.statuses.filter(s => s !== status) : [...f.statuses, status] })}>
                  {labels[status]} ({result.statuses[status]})
                </DropdownMenuCheckboxItem>;
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Field label="Orden" icon={ArrowsDownUp}>
          <select aria-label="Orden" value={`${f.order}:${f.direction}`} onChange={event => {
            const [order, direction] = event.target.value.split(':') as [Filters['order'], Filters['direction']];
            update({ order, direction });
          }}>
            {Object.entries(salesOrderLabels).map(([key, label]) => <optgroup label={label} key={key}>
              <option value={`${key}:desc`}>↓ {label}</option><option value={`${key}:asc`}>↑ {label}</option>
            </optgroup>)}
          </select>
        </Field>
      </div>
      <div className="admin-payment-search">
        <label htmlFor="sales-search">Buscar en la lista</label>
        <div className="admin-search-input">
          <MagnifyingGlass size={17} aria-hidden="true" />
          <Input ref={search} id="sales-search" type="search" maxLength={200} placeholder="Reserva, pasajero…" value={f.search} onChange={event => update({ search: event.target.value })} />
          {f.search && <button aria-label="Limpiar búsqueda" onClick={() => { update({ search: '' }); search.current?.focus(); }}><X size={16} /></button>}
        </div>
      </div>
    </div>
    <div className="sales-shortcuts">
      <Button size="sm" variant="outline" aria-pressed={f.from === today && f.to === today}
        onClick={() => update(f.from === today && f.to === today ? { from: '', to: '' } : { from: today, to: today, view: 'all' })}>
        <CalendarBlank />Hoy
      </Button>
      {(f.from || f.to || f.createdFrom || f.createdTo) && <Button size="sm" variant="ghost" onClick={() => update({ from: '', to: '', createdFrom: '', createdTo: '' })}>Limpiar fechas</Button>}
      <Button size="sm" variant="ghost" aria-expanded={more} aria-controls="sales-advanced" onClick={() => setMore(!more)}>
        <Funnel />{more ? 'Ocultar filtros adicionales' : 'Más filtros'}{advancedCount > 0 && ` (${advancedCount})`}<CaretDown className={more ? 'rotate-180' : ''} />
      </Button>
      <div className="sales-links">
        <Button size="sm" variant="ghost" asChild><Link href="/admin/ventas/buscar"><MagnifyingGlass />Búsqueda avanzada</Link></Button>
        <Button size="sm" variant="ghost" asChild><Link href="/admin/auditoria?view=archives"><Trash />Eliminadas</Link></Button>
      </div>
    </div>
    {more && <div className="admin-payment-filter-body sales-advanced" id="sales-advanced">
      <div className="admin-payment-filters">
        {dateRange('Fecha de reserva', 'createdFrom', 'createdTo')}
        {catalog('channel', 'Canal comercial', Storefront)}
        <Field label="Origen de la venta" icon={Storefront}>
          <select value={f.origin} onChange={e => update({ origin: e.target.value })}>
            <option value="">Todos</option>
            {Object.entries(saleOrigins).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </Field>
        {catalog('pickup', 'Hotel de retiro', MapPin)}
        <Field label="Moneda" icon={Coins}>
          <select value={f.currency} onChange={e => update({ currency: e.target.value })}>
            <option value="">Todas las monedas</option>
            {['ARS', 'USD', 'BRL', 'EUR'].map(code => <option key={code}>{code}</option>)}
          </select>
        </Field>
        <Field label="Adicionales" icon={Ticket}>
          <select value={f.extras} onChange={e => update({ extras: e.target.value as Filters['extras'], ...(e.target.value === 'without' && { extraName: '' }) })}>
            <option value="all">Todos</option><option value="with">Con adicionales</option><option value="without">Sin adicionales</option>
          </select>
        </Field>
        <Field label="Nombre del adicional" icon={MagnifyingGlass}>
          <Input value={f.extraName} disabled={f.extras === 'without'} onChange={e => update({ extraName: e.target.value })} placeholder="Buscar adicional…" />
        </Field>
      </div>
    </div>}
  </section>;
}
