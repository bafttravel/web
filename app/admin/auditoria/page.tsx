'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import AdminLayout from '@/components/admin/AdminLayout';
import ProtectedRoute from '@/components/admin/ProtectedRoute';
import AdminDatePicker from '@/components/admin/AdminDatePicker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { auditActions, auditModules, type AuditEvent, type AuditedArchive } from '@/lib/admin/audit';
import { ADMIN_TIME_ZONE, adminDateTimeLabel } from '@/lib/admin/dates';
import { operationsFetch } from '@/lib/operations/client';
import { formatSaleAmount } from '@/lib/utils/currency';
import { useAuth } from '@/hooks/useAuth';

type EventRow = Omit<AuditEvent, 'changes'> & { changes?: AuditEvent['changes'] };
type AuditPage = { rows: Array<EventRow | AuditedArchive>; next: string | null };
type ArchiveDetail = {
  archive: AuditedArchive;
  reservation: {
    status: string | null; date: string | null; people: number | null; amountTotal: number | null;
    currency: string | null; email: string | null; phone: string | null;
    extras: Array<{ label?: string }>;
    attachments: Array<{ name: string; id: string | null }>;
    history: Array<{ note?: string; actorEmail?: string; createdAt?: string }>;
  };
  payments: Array<{ id: string; kind: string; amount: number | null; currency: string | null; occurredAt: string | null; recordedBy: string | null }>;
};
type Selection = { type: 'event'; data: AuditEvent } | { type: 'archive'; data: ArchiveDetail };
const emptyFilters = { q: '', module: '', action: '', actor: '', from: '', to: '' };
const displayValue = (value: unknown) => value == null ? '—' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
const displayMoney = (amount: number | null, currency: string | null) =>
  amount !== null && currency ? formatSaleAmount(amount, currency) : '—';
const exactTime = new Intl.DateTimeFormat('es-AR', { timeZone: ADMIN_TIME_ZONE, day: '2-digit',
  month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });
const reservationStatuses: Record<string, string> = { pending: 'Pendiente', reserved: 'Reservada', completed: 'Completada', cancelled: 'Cancelada' };
const serviceNames: Record<string, string> = {
  mercadopago: 'Mercado Pago', wetravel: 'WeTravel', resend: 'Resend',
  'email-dispatch': 'Despacho automático de correos', 'reservation-workflow': 'Automatización de reservas',
  'reservation-commission': 'Cálculo automático de comisiones',
  'commercial-sync': 'Sincronización comercial automática',
};
const fieldLabels: Record<string, string> = {
  status: 'Estado', reservationId: 'Identificador de la reserva', reservationCode: 'Código de reserva',
  date: 'Fecha de la excursión', people: 'Pasajeros', amountTotal: 'Total en centavos', amount: 'Importe en centavos',
  currency: 'Moneda', method: 'Medio de pago', occurredAt: 'Fecha del movimiento', note: 'Nota',
  customerName: 'Nombre del cliente', customerEmail: 'Email del cliente', customerPhone: 'Teléfono del cliente',
  customerDocument: 'Documento del cliente', passengerDetails: 'Datos de los pasajeros',
  selectedExtras: 'Adicionales', snapshotId: 'Identificador de la copia', nextAttemptAt: 'Próximo intento',
  superadministrador: 'Superadministrador',
  eventoOrigen: 'Evento de origen', registroOrigen: 'Registro de origen', revisión: 'Por revisar',
  criterioProveedor: 'Cálculo del proveedor', costoProveedor: 'Costo del proveedor', comisiónBAFT: 'Comisión bruta de BAFT', pagadoProveedor: 'Pagado al proveedor',
  pendienteProveedor: 'Pendiente al proveedor', excedenteProveedor: 'Excedente del proveedor',
  comisiónHotel: 'Comisión del hotel', pagarHotel: 'Por pagar al hotel', cobrarHotel: 'Por cobrar al hotel',
  resultadoBAFT: 'Resultado BAFT', condicionesHotel: 'Tarifas del hotel', actualizadasPorRevisar: 'Actualizadas por revisar',
};
function actorName(actor: AuditEvent['actor']) {
  return actor.email ?? (actor.uid && actor.role === 'system' ? serviceNames[actor.uid] || actor.uid : actor.uid)
    ?? (actor.role === 'system' ? 'Sistema' : 'No registrado');
}

function AuditWorkspace() {
  const params = useSearchParams();
  const { user } = useAuth();
  const [view, setView] = useState<'events' | 'archives' | 'history'>(params.get('view') === 'archives' ? 'archives' : 'events');
  const [filters, setFilters] = useState(emptyFilters);
  const [applied, setApplied] = useState(emptyFilters);
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [busy, setBusy] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const archived = view === 'archives';
  const historical = view === 'history';
  const query = new URLSearchParams({ ...applied, view, cursor: cursors.at(-1) ?? '' }).toString();
  useEffect(() => {
    if (historical && !applied.q.trim()) return;
    const controller = new AbortController();
    operationsFetch<AuditPage>(`/api/admin/auditoria?${query}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) { setPage(data); setError(''); } })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'No se pudo consultar Auditoría.'); });
    return () => controller.abort();
  }, [query, reload, historical, applied.q]);

  const updatePage = (update: () => void) => { setPage(null); setError(''); update(); };
  const chooseView = (next: 'events' | 'archives' | 'history') => {
    if (next === view) return;
    updatePage(() => {
      setView(next); setFilters(emptyFilters); setApplied(emptyFilters); setCursors([]); setSelection(null);
    });
  };
  const open = async (id: string, kind = archived ? 'archive' : 'event', snapshot?: string) => {
    setDetailLoading(true);
    try {
      if (kind === 'archive') {
        const query = new URLSearchParams({ archive: id, ...(snapshot ? { snapshot } : {}) });
        const data = await operationsFetch<ArchiveDetail>(`/api/admin/auditoria?${query}`);
        setSelection({ type: 'archive', data });
      } else {
        const data = await operationsFetch<AuditEvent>(`/api/admin/auditoria?event=${encodeURIComponent(id)}`);
        setSelection({ type: 'event', data });
      }
    } catch (failure) { toast.error(failure instanceof Error ? failure.message : 'No se pudo abrir el detalle.'); }
    finally { setDetailLoading(false); }
  };
  const restore = async (archive: AuditedArchive) => {
    if (!window.confirm(`¿Restaurar la reserva ${archive.code} en Ventas con el estado que tenía al eliminarse?`)) return;
    setBusy(true);
    try {
      await operationsFetch('/api/admin/auditoria', { method: 'POST', body: JSON.stringify({ action: 'restore', id: archive.id, snapshotId: archive.snapshotId }) });
      toast.success('Reserva restaurada');
      setSelection(null); setReload((current) => current + 1);
    } catch (failure) { toast.error(failure instanceof Error ? failure.message : 'No se pudo restaurar.'); }
    finally { setBusy(false); }
  };
  const downloadAttachment = async (archive: AuditedArchive, attachment: { id: string; name: string }) => {
    if (!user) return;
    try {
      const params = new URLSearchParams({ archive: archive.id, attachment: attachment.id, ...(archive.snapshotId ? { snapshot: archive.snapshotId } : {}) });
      const response = await fetch(`/api/admin/auditoria?${params}`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      if (!response.ok) throw new Error('No se pudo descargar el comprobante.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url; link.download = attachment.name; link.click();
      URL.revokeObjectURL(url);
    } catch { toast.error('No se pudo descargar el comprobante.'); }
  };

  return <div className="space-y-5">
    <header className="admin-page-heading"><p className="admin-eyebrow">ADMINISTRACIÓN</p><h1>Auditoría</h1><p>Historial de cambios administrativos y archivo de reservas.</p></header>
    <nav aria-label="Vistas de auditoría" className="flex flex-wrap gap-2">
      <Button type="button" variant={view === 'events' ? 'default' : 'outline'} aria-pressed={view === 'events'} disabled={detailLoading} onClick={() => chooseView('events')}>Actividad</Button>
      <Button type="button" variant={archived ? 'default' : 'outline'} aria-pressed={archived} disabled={detailLoading} onClick={() => chooseView('archives')}>Reservas eliminadas</Button>
      <Button type="button" variant={historical ? 'default' : 'outline'} aria-pressed={historical} disabled={detailLoading} onClick={() => chooseView('history')}>Historial por reserva</Button>
    </nav>
    <form className="admin-payment-filter-panel" aria-label="Filtros de auditoría" onSubmit={(event) => {
      event.preventDefault(); updatePage(() => { setApplied(filters); setCursors([]); setReload((current) => current + 1); });
    }}>
      <div className="admin-payment-filters">
        <label>{historical ? 'Código completo de la reserva' : archived ? 'Código o cliente' : 'Registro o código'}<Input type="search" maxLength={120} value={filters.q}
          onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></label>
        {!archived && !historical && <>
          <label>Módulo<select value={filters.module} onChange={(event) => setFilters({ ...filters, module: event.target.value })}>
            <option value="">Todos</option>{Object.entries(auditModules).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Acción<select value={filters.action} onChange={(event) => setFilters({ ...filters, action: event.target.value })}>
            <option value="">Todas</option>{Object.entries(auditActions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Usuario<Input value={filters.actor} maxLength={120} onChange={(event) => setFilters({ ...filters, actor: event.target.value })} /></label>
        </>}
        {!historical && <><label>Desde<AdminDatePicker aria-label="Desde" value={filters.from} max={filters.to || undefined}
          onValueChange={(from) => setFilters({ ...filters, from })} /></label>
        <label>Hasta<AdminDatePicker aria-label="Hasta" value={filters.to} min={filters.from || undefined}
          onValueChange={(to) => setFilters({ ...filters, to })} /></label></>}
      </div>
      <div className="flex gap-2">
        <Button type="submit">Aplicar filtros</Button>
        <Button type="button" variant="outline" onClick={() => updatePage(() => { setFilters(emptyFilters); setApplied(emptyFilters); setCursors([]); setReload((current) => current + 1); })}>Limpiar</Button>
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    {!error && !page && <p role="status">{historical && !applied.q.trim()
      ? 'Buscá por código para consultar los movimientos y el historial ya guardado de una reserva.' : 'Cargando auditoría…'}</p>}
    {page && <>
      <div className="admin-data-table overflow-x-auto">
        <table aria-label={archived ? 'Reservas eliminadas' : 'Eventos de auditoría'} className="min-w-[700px]">
          <thead><tr>{(archived ? ['Eliminada el', 'Reserva', 'Cliente', 'Usuario', 'Estado', 'Acciones']
            : ['Fecha y hora', 'Módulo', 'Acción', 'Registro', 'Usuario', 'Acciones']).map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
          <tbody>{page.rows.map((row) => <tr key={row.id}>
            {'code' in row ? <>
              <td>{adminDateTimeLabel(row.deletedAt)}</td><td>{row.code}<p className="admin-cell-secondary">{row.excursion}</p></td>
              <td>{row.customer || '—'}</td><td>{row.deletedBy || '—'}</td>
              <td>{row.restoredAt ? 'Restaurada' : row.restorable ? 'Eliminada' : 'Archivo anterior'}</td>
            </> : <>
              <td>{row.recordedAt ? exactTime.format(new Date(row.recordedAt)) : '—'}</td>
              <td>{auditModules[row.module]}</td><td>{auditActions[row.action]}</td><td>{row.label || row.recordId}</td>
              <td>{actorName(row.actor)}</td>
            </>}
            <td><Button type="button" variant="outline" size="sm" disabled={detailLoading} onClick={() => {
              if ('changes' in row && row.changes) setSelection({ type: 'event', data: { ...row, changes: row.changes } });
              else void open(row.id);
            }}>Ver detalle</Button></td>
          </tr>)}</tbody>
        </table>
        {!page.rows.length && <p className="dash-empty">{page.next ? 'No hay coincidencias en este tramo. Seguí en la página siguiente.' : 'No hay registros para estos filtros.'}</p>}
      </div>
      <nav aria-label="Paginación de auditoría" className="flex gap-2">
        <Button type="button" variant="outline" disabled={!cursors.length} onClick={() => updatePage(() => setCursors(cursors.slice(0, -1)))}>Anterior</Button>
        <Button type="button" variant="outline" disabled={!page.next} onClick={() => updatePage(() => { if (page.next) setCursors([...cursors, page.next]); })}>Siguiente</Button>
      </nav>
    </>}
    <Dialog open={!!selection} onOpenChange={(open) => { if (!open && !busy) setSelection(null); }}>
      <DialogContent className="admin-finance-dialog">
        <DialogHeader><DialogTitle>{selection?.type === 'event' ? 'Detalle del evento' : 'Reserva archivada'}</DialogTitle>
          <DialogDescription>Registro de auditoría de solo lectura.</DialogDescription></DialogHeader>
        {selection?.type === 'event' && <div className="space-y-3">
          <p><strong>{auditModules[selection.data.module]} · {auditActions[selection.data.action]}</strong> · {selection.data.label}</p>
          {historical && selection.data.module === 'reservations' && <p>Historial original de la reserva. Los datos no guardados en ese momento figuran como no registrados.</p>}
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt>Identificador</dt><dd className="break-all">{selection.data.recordId}</dd></div>
            <div><dt>Hora exacta (UTC)</dt><dd>{selection.data.recordedAt ?? '—'}</dd></div>
            <div><dt>Usuario</dt><dd className="break-all">{actorName(selection.data.actor)}</dd></div>
            <div><dt>UID del usuario</dt><dd className="break-all">{selection.data.actor.uid ?? 'No registrado'}</dd></div>
            <div><dt>Evento</dt><dd className="break-all">{selection.data.id}</dd></div>
            <div><dt>Rol</dt><dd>{{ superAdmin: 'Superadministrador', admin: 'Administrador', vendor: 'Vendedor', system: 'Sistema', unknown: 'No registrado' }[selection.data.actor.role]}</dd></div>
            <div><dt>IP</dt><dd>{selection.data.actor.ip ?? 'No registrada'}</dd></div>
            <div><dt>Navegador informado</dt><dd className="break-all">{selection.data.actor.browser ?? 'No registrado'}</dd></div>
          </dl>
          {selection.data.module === 'commissions' && selection.data.changes.map(({ field, after }) =>
            field === 'eventoOrigen' && typeof after === 'string' && <Button key={field} type="button" variant="outline" disabled={detailLoading}
              onClick={() => void open(after, 'event')}>Ver cambio de origen</Button>)}
          {selection.data.changes.length > 0 && <ul className="space-y-2">{selection.data.changes.map((change) => <li key={change.field} className="rounded-lg bg-slate-50 p-3">
            <strong>{fieldLabels[change.field] ?? change.field}</strong><div className="grid gap-2 sm:grid-cols-2">
              <div><small>Antes</small><pre className="whitespace-pre-wrap break-all text-sm">{displayValue(change.before)}</pre></div>
              <div><small>Después</small><pre className="whitespace-pre-wrap break-all text-sm">{displayValue(change.after)}</pre></div>
            </div>
          </li>)}</ul>}
          {selection.data.module === 'reservations' && ['delete', 'restore'].includes(selection.data.action) && (() => {
            const snapshot = selection.data.changes.find((change) => change.field === 'snapshotId')?.after;
            return <Button type="button" variant="outline" disabled={detailLoading}
              onClick={() => void open(selection.data.recordId, 'archive', typeof snapshot === 'string' ? snapshot : undefined)}>Ver copia archivada</Button>;
          })()}
        </div>}
        {selection?.type === 'archive' && <div className="space-y-3">
          <div><h3>{selection.data.archive.code} · {selection.data.archive.excursion}</h3>
            <p>{selection.data.archive.customer} · {selection.data.reservation.email || 'Sin email'} · {selection.data.reservation.phone || 'Sin teléfono'}</p>
             <p>Fecha de la excursión: {selection.data.reservation.date ?? '—'} · Pasajeros: {selection.data.reservation.people ?? '—'} · Estado al eliminar: {reservationStatuses[selection.data.reservation.status ?? ''] ?? '—'}</p>
            <p>Total: {displayMoney(selection.data.reservation.amountTotal, selection.data.reservation.currency)}</p>
          </div>
          <section><h3>Adicionales</h3><p>{selection.data.reservation.extras.map((item) => item?.label).filter(Boolean).join(' · ') || 'Sin adicionales registrados.'}</p></section>
          <section><h3>Comprobantes</h3>{selection.data.reservation.attachments.length ? <ul>
            {selection.data.reservation.attachments.map(({ id, name }, index) => <li key={`${id}:${index}`}>
              {id ? <Button type="button" size="sm" variant="link" onClick={() => void downloadAttachment(selection.data.archive, { id, name })}>{name}</Button> : name}
            </li>)}
          </ul> : <p>Sin comprobantes en la copia.</p>}</section>
          <section><h3>Movimientos</h3>{selection.data.payments.length ? <ul>{selection.data.payments.map((payment, index) => <li key={`${payment.id}:${index}`}>
            {payment.kind} · {displayMoney(payment.amount, payment.currency)} · {adminDateTimeLabel(payment.occurredAt)} · {payment.recordedBy ?? 'Sin usuario registrado'}
          </li>)}</ul> : <p>Sin movimientos registrados.</p>}</section>
          {selection.data.reservation.history.length > 0 && <section><h3>Historial de la reserva</h3><ul>{selection.data.reservation.history.map((item, index) =>
            <li key={index}>{adminDateTimeLabel(item.createdAt)} · {item.actorEmail ? `${item.actorEmail} · ` : ''}{item.note}</li>)}</ul></section>}
          {selection.data.archive.restorable ? <Button type="button" disabled={busy} onClick={() => void restore(selection.data.archive)}>{busy ? 'Restaurando…' : 'Restaurar reserva'}</Button>
            : selection.data.archive.restoredAt ? <Button asChild variant="outline"><Link href={`/admin/ventas/${selection.data.archive.id}`}>Abrir reserva restaurada</Link></Button>
              : <p>Archivo anterior disponible solo para consulta.</p>}
        </div>}
      </DialogContent>
    </Dialog>
  </div>;
}

export default function AuditPage() {
  return <ProtectedRoute><AdminLayout><Suspense fallback={<p>Cargando auditoría…</p>}><AuditWorkspace /></Suspense></AdminLayout></ProtectedRoute>;
}
