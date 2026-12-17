import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowDown, ArrowUp, ArrowsDownUp, Buildings, CaretDown, Clock, Copy, CopySimple, DotsThree,
  Eye, FilePdf, MapPin, Note, PencilSimple, Prohibit, Storefront, SuitcaseSimple, Ticket, Trash, UsersThree, type Icon,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { adminDateLabel, adminDateTimeLabel } from '@/lib/admin/dates';
import { saleOrigins, salesColumns, type SalesFilters, type SalesOrder, type SalesRow } from '@/lib/admin/sales-workspace';
import PaymentReservationCells from '../PaymentReservationCells';
import ReservationStatusBadge from '../ReservationStatusBadge';

type Props = {
  rows: SalesRow[]; filters: SalesFilters; sort: (order: SalesOrder) => void;
  expanded: string; expand: (key: string) => void; remember: (key: string) => void; restoreKey?: string;
  selected: Set<string>; select: (ids: string[], checked: boolean) => void;
  busy: boolean; action: (kind: 'cancel' | 'delete' | 'pdf', row: SalesRow) => void;
};

function Operation({ row }: { row: SalesRow }) {
  const Place = row.pickupLabel === 'Hotel de retiro' ? Buildings : MapPin;
  return <div className="sales-operation">
    {row.kind === 'reservation' && <>
      <span title={`${row.pickupLabel}: ${row.pickup}`}><Place aria-hidden="true" /><strong>
        <span className="sr-only">{row.pickupLabel}: </span>{row.pickupHotel || row.pickup}
      </strong></span>
      <span data-pending={!row.pickupTime}><Clock aria-hidden="true" />{row.pickupTime ? `Retiro · ${row.pickupTime}` : 'Hora a confirmar'}</span>
    </>}
    {row.hasExtras && <span><Ticket aria-hidden="true" />{row.extras.length ? `${row.extras.length} ${row.extras.length === 1 ? 'adicional' : 'adicionales'}` : 'Con adicionales'}</span>}
    {(row.notes || row.comments) && <span><Note aria-hidden="true" />Observaciones</span>}
    {row.kind === 'order' && <span>Sin reserva</span>}
  </div>;
}

function Detail({ title, icon: Icon, children }: { title: string; icon: Icon; children: ReactNode }) {
  return <section aria-label={title}><h3><Icon size={19} aria-hidden="true" />{title}</h3>{children}</section>;
}

function Breakdown({ row }: { row: SalesRow }) {
  const reservation = row.kind === 'reservation';
  const travelers = [{ name: row.customer, country: row.country, phone: row.phone, document: row.document, diet: row.diet }, ...row.companions];
  return <div className="liquidation-breakdown sales-breakdown">
    <Detail title="Pasajeros" icon={UsersThree}>
      {travelers.map((p, i) => <div key={i}>
        <strong>{p.name || `Pasajero ${i + 1}`}</strong>{!i && <small> · Titular</small>}
        {p.phone && <p><a href={`tel:${p.phone}`}>{p.phone}</a></p>}
        {!i && row.email && <p><a href={`mailto:${row.email}`}>{row.email}</a></p>}
        {p.document && <p>Documento: {p.document}</p>}
        {p.country && <p>Nacionalidad: {p.country}</p>}
        {p.diet && <p>Alimentación: {p.diet}</p>}
      </div>)}
      {row.people > travelers.length && <p>{row.people - travelers.length} sin ficha de pasajero</p>}
    </Detail>
    {reservation && <Detail title="Retiro y logística" icon={MapPin}>
      <div><strong>{row.pickupLabel}</strong><p>{row.pickup}</p></div>
      <div><strong>Horario de retiro</strong><p>{row.pickupTime || 'A confirmar'}</p></div>
      <div><strong>Observaciones internas</strong><p>{row.notes || 'Sin observaciones'}</p></div>
    </Detail>}
    <Detail title="Información comercial" icon={Storefront}>
      {reservation && <>
        <div><strong>Hotel vendedor</strong><p>{row.hotel}</p></div>
        <div><strong>Vendedor referido</strong><p>{row.vendor}</p></div>
        <div><strong>Canal</strong><p>{row.channelLabel}</p></div>
      </>}
      <div><strong>Origen</strong><p>{saleOrigins[row.origin] || row.origin}</p></div>
      <div><strong>{reservation ? 'Reserva' : 'Orden'} · {adminDateTimeLabel(row.created)}</strong><p>{row.code}</p></div>
    </Detail>
    <Detail title="Excursión" icon={SuitcaseSimple}>
      {row.kind === 'order' ? row.itinerary.map((item, index) => <div key={index}>
        <strong>{item.label}</strong><p>{adminDateLabel(item.date)} · {item.people} pasajeros</p>
      </div>) : <div><strong>{row.excursion}</strong><p>{row.date ? adminDateLabel(row.date) : row.dateNote}{row.departure && ` · ${row.departure}`}</p></div>}
      {reservation && <>
        <div><strong>Proveedores</strong><p>{row.providers}</p></div>
        <div><strong>Servicio</strong><p>{row.status === 'cancelled' ? 'Cancelado' : row.realized ? 'Realizado' : 'Por realizar'}</p></div>
      </>}
      <div><strong>Adicionales</strong>{row.extras.length ? row.extras.map((extra, i) => <p key={i}>{extra}</p>)
        : <p>{row.hasExtras ? 'Registrados en la reserva' : 'Sin adicionales'}</p>}</div>
      {row.comments && <div><strong>Comentarios del cliente</strong><p>{row.comments}</p></div>}
    </Detail>
  </div>;
}

function Actions({ row, open, detailId, expand, remember, busy, action }: Pick<Props, 'expand' | 'remember' | 'busy' | 'action'> & {
  row: SalesRow; open: boolean; detailId: string;
}) {
  const href = `/admin/ventas/${encodeURIComponent(row.id)}`;
  const toggle = open ? 'Ocultar desglose' : 'Ver desglose';
  const savePosition = () => remember(row.key);
  return <div role="group" aria-label={`Acciones de ${row.code}`} className="sales-actions">
    <Button size="sm" variant="outline" title={toggle} aria-label={`${toggle} de ${row.code}`} aria-expanded={open}
      aria-controls={open ? detailId : undefined} onClick={() => expand(open ? '' : row.key)}>
      <CaretDown className={open ? 'rotate-180' : ''} /><span>{open ? 'Ocultar' : 'Desglose'}</span>
    </Button>
    {row.kind === 'order' ? <Button size="icon-sm" variant="outline" title="Copiar ID de orden" aria-label="Copiar ID de orden"
      onClick={async () => {
        try { await navigator.clipboard.writeText(row.id); toast.success('ID de orden copiado'); }
        catch { toast.error('No pudimos copiar el ID'); }
      }}><Copy /></Button> : <>
      <Button asChild variant="outline" size="icon-sm"><Link href={href} prefetch={false} onClick={savePosition}
        title="Ver reserva" aria-label={`Ver reserva ${row.code}`}><Eye /></Link></Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="outline" disabled={busy} title="Más acciones" aria-label={`Más acciones de ${row.code}`}>
          <DotsThree weight="bold" />
        </Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild><Link href={`${href}#editar-operacion`} onClick={savePosition}><PencilSimple />Editar operación</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link href={`/admin/ventas/nueva?duplicateFrom=${encodeURIComponent(row.id)}`} onClick={savePosition}><CopySimple />Duplicar reserva</Link></DropdownMenuItem>
          <DropdownMenuItem onSelect={() => action('pdf', row)}><FilePdf />Descargar voucher PDF</DropdownMenuItem>
          <DropdownMenuSeparator />
          {row.status !== 'cancelled' && <DropdownMenuItem onSelect={() => action('cancel', row)}><Prohibit />Cancelar reserva</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" onSelect={() => action('delete', row)}><Trash />Eliminar reserva</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>}
  </div>;
}

const renderBatch = 60;

export default function SalesTable({ rows, filters, sort, expanded, expand, remember, restoreKey, selected, select, busy, action }: Props) {
  const prefix = useId();
  const end = useRef<HTMLTableRowElement>(null);
  // Only mount the next group of interactive rows as it approaches the viewport.
  // Selection, filters, totals and the spreadsheet always use the full result.
  const [limit, setLimit] = useState(() => renderBatch + (restoreKey ? rows.findIndex(row => row.key === restoreKey) + 1 : 0));
  useEffect(() => {
    const target = end.current;
    if (!target) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit(n => n + renderBatch);
    }, { rootMargin: '800px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [rows, limit]);
  const ids = rows.filter(row => row.kind === 'reservation').map(row => row.id);
  const all = ids.length > 0 && selected.size === ids.length;
  const columns = Object.keys(salesColumns) as (keyof typeof salesColumns)[];
  return <div className="admin-data-table admin-baftravel-liquidation-table sales-table overflow-x-auto">
    <table role="table" aria-label="Listado de ventas">
      <thead role="rowgroup"><tr role="row">
        {columns.map(key => {
          const active = filters.order === key;
          const Arrow = !active ? ArrowsDownUp : filters.direction === 'asc' ? ArrowUp : ArrowDown;
          const label = salesColumns[key];
          const button = <button className="payment-sort" aria-label={`Ordenar por ${label}`} onClick={() => sort(key)}>
            {label}<Arrow size={14} weight="bold" aria-hidden="true" /></button>;
          return <th key={key} role="columnheader" scope="col" data-column={key} aria-label={label}
            aria-sort={active ? filters.direction === 'asc' ? 'ascending' : 'descending' : undefined}>
            {key === 'created' ? <div className="payment-date-selection">
              <input type="checkbox" aria-label="Seleccionar reservas filtradas" checked={all} disabled={busy || !ids.length || ids.length > 300}
                title={ids.length > 300 ? 'Filtrá hasta 300 reservas para seleccionar todas' : 'Seleccionar reservas filtradas'}
                ref={node => { if (node) node.indeterminate = !!selected.size && !all; }} onChange={() => select(ids, !all)} />
              {button}
            </div> : button}
          </th>;
        })}
        <th scope="col">Acciones</th>
      </tr></thead>
      <tbody role="rowgroup">{rows.slice(0, limit).map(row => {
        const open = expanded === row.key;
        const detailId = `${prefix}-${row.key}`;
        const checked = selected.has(row.id);
        return <Fragment key={row.key}>
          <tr role="row" data-sale={row.key} data-expanded={open} className="liquidation-reservation-row sales-row">
            <PaymentReservationCells fields={{ ...row, count: 1, reservation: row.code, dateNote: row.date ? '' : row.dateNote }}
              selection={row.kind === 'reservation' ? <input type="checkbox" disabled={busy || (!checked && selected.size >= 300)}
                aria-label={`Seleccionar reserva ${row.code}`} checked={checked} onChange={() => select([row.id], !checked)} /> : undefined} />
            <td role="cell" data-label={salesColumns.providers}><strong>{row.providers || '—'}</strong></td>
            <td role="cell" data-label={salesColumns.hotel}><strong>{row.hotel || '—'}</strong></td>
            <td role="cell" data-label={salesColumns.vendor}>{row.vendorKey && row.vendorKey !== 'none' ? <strong>{row.vendor}</strong> : row.vendor || '—'}</td>
            <td role="cell" data-label={salesColumns.pickup}><Operation row={row} /></td>
            <td role="cell" data-label={salesColumns.status}><div className="sales-status">
              {row.kind === 'order' ? <span data-slot="badge" className="admin-reservation-status" data-reservation-status={row.status}>{row.statusLabel}</span>
                : <ReservationStatusBadge status={row.status} />}
              {row.realized && <ReservationStatusBadge status="realized" />}
              <span className="admin-cell-secondary">{saleOrigins[row.origin] || row.origin}</span>
            </div></td>
            <td role="cell" data-label="Acciones"><Actions {...{ row, open, detailId, expand, remember, busy, action }} /></td>
          </tr>
          {open && <tr role="row" className="liquidation-expanded-row" id={detailId}><td role="cell" colSpan={columns.length + 1}>
            <Breakdown row={row} />
          </td></tr>}
        </Fragment>;
      })}
      {limit < rows.length && <tr ref={end}><td colSpan={columns.length + 1}>
        <Button variant="ghost" onClick={() => setLimit(n => n + renderBatch)}>Mostrar más ventas</Button>
      </td></tr>}
      </tbody>
    </table>
  </div>;
}
