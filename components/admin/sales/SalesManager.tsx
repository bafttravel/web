'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarBlank, CheckCircle, Clock, Coins, Plus, Prohibit, Stack, Ticket, Trash, UsersThree } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { operationsDownload, operationsFetch } from '@/lib/operations/client';
import { adminResource, adminSession } from '@/lib/admin/session-cache';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { salesViews } from '@/lib/admin/sales-page';
import { filterSales, initialSalesFilters, salesOptions, type SalesRow, type SalesFilters as Filters } from '@/lib/admin/sales-workspace';
import PaymentReconciliationPanel from '../PaymentReconciliationPanel';
import SalesFilters from './SalesFilters';
import SalesTable from './SalesTable';

const views = {
  active: { name: 'Activas', icon: CalendarBlank }, realized: { name: 'Realizadas', icon: CheckCircle },
  cancelled: { name: 'Canceladas', icon: Prohibit }, all: { name: 'Todas', icon: Stack },
};
type Confirmation = { kind: 'cancel' | 'delete'; row: SalesRow } | { kind: 'bulk'; ids: string[] };
type ReturnState = { filters: Filters; expanded: string; key: string; offset: number; scroll: number };
// Keep search and position in this tab only while visiting a reservation.
let returnState: (ReturnState & { session: object | null }) | undefined;
const sales = adminResource<SalesRow[]>(15_000);

type SalesPage = { rows: SalesRow[]; next: { reservas: string; orders: string } | null };
const firstPage = adminResource<SalesPage>(0);
const salesPath = '/api/admin/ventas?workspace=1';

async function loadSales(first: SalesPage) {
  const rows = [...first.rows];
  let next = first.next;
  const session = adminSession();
  while (next) {
    if (session !== adminSession()) throw new Error('La sesión cambió.');
    const batch = await operationsFetch<SalesPage>(`${salesPath}&${new URLSearchParams(next)}`);
    rows.push(...batch.rows);
    next = batch.next;
  }
  return rows;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Totals({ summary }: { summary: ReturnType<typeof filterSales>['summary'] }) {
  const cards = [
    { label: 'Reservas', count: summary.reservations, icon: Ticket, tone: 'result' },
    { label: 'Pasajeros', count: summary.people, icon: UsersThree, tone: 'people' },
    { label: 'Por realizar', count: summary.pending, icon: Clock, tone: 'review' },
    { label: 'Realizadas', count: summary.realized, icon: CheckCircle, tone: 'receivable' },
  ];
  return <section className="liquidation-summary" aria-label="Resumen de ventas filtradas">
    <div className="liquidation-totals sales-totals">
      {cards.map(({ label, count, icon: Icon, tone }) => <article data-tone={tone} key={label} aria-label={label}>
        <div className="liquidation-total-main">
          <span className="liquidation-total-label"><Icon size={19} aria-hidden="true" />{label}</span><strong>{count}</strong>
        </div>
      </article>)}
      <article data-tone="total" aria-label="Total vendido">
        <div className="liquidation-total-main">
          <span className="liquidation-total-label"><Coins size={19} aria-hidden="true" />Total vendido</span>
          {summary.amounts.size ? Array.from(summary.amounts, ([currency, total]) =>
            <strong key={currency}>{paymentMoneyFormatter(currency, true)(total)}</strong>) : <strong>—</strong>}
          {!!summary.unverified && <span className="liquidation-total-action">{summary.unverified} por verificar</span>}
        </div>
      </article>
    </div>
    {(summary.orders > 0 || summary.cancelled > 0) && <p className="admin-caption mt-2">
      {!!summary.orders && `${summary.orders} ${summary.orders === 1 ? 'orden de pago sin reserva' : 'órdenes de pago sin reserva'}. `}
      Los pasajeros, los servicios y el total vendido excluyen órdenes y reservas canceladas.
    </p>}
  </section>;
}

export default function SalesManager({ preview }: { preview?: SalesRow[] }) {
  const [data, setData] = useState<SalesRow[] | undefined>(() => preview ?? sales.peek());
  const [complete, setComplete] = useState(() => !!data);
  const partial = !!data && !complete;
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [filters, setFilters] = useState(initialSalesFilters);
  const [selected, setSelected] = useState(new Set<string>());
  const [expanded, expand] = useState('');
  const [confirmation, confirm] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState<ReturnState>();
  const result = useMemo(() => filterSales(data ?? [], filters), [data, filters]);
  const options = useMemo(() => salesOptions(data ?? []), [data]);
  const refresh = () => { firstPage.clear(); sales.clear(); setReload(n => n + 1); };
  const update = (patch: Partial<Filters>) => {
    setFilters(previous => ({ ...previous, ...patch }));
    if (!patch.order) { setSelected(new Set()); expand(''); }
  };
  function remember(key: string) {
    if (preview) return;
    const offset = document.querySelector(`[data-sale="${CSS.escape(key)}"]`)?.getBoundingClientRect().top ?? 80;
    returnState = { filters, expanded, key, offset, scroll: window.scrollY, session: adminSession() };
  }
  useEffect(() => {
    if (preview) return;
    if (returnState && returnState.session === adminSession()) {
      setRestoring(returnState);
      setFilters(returnState.filters);
      expand(returnState.expanded);
    }
    returnState = undefined;
    const onReturn = () => { if (document.visibilityState === 'visible') setReload(n => n + 1); };
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [preview]);
  useEffect(() => {
    if (preview) { setData(preview); setComplete(true); return; }
    const controller = new AbortController();
    const { signal } = controller;
    setRefreshing(true);
    setError('');
    async function load() {
      const cached = sales.fresh();
      if (cached) return cached;
      const first = await firstPage.read(() => operationsFetch<SalesPage>(salesPath));
      if (signal.aborted) return;
      if (first.next && first.rows.length) {
        setData(previous => previous ?? first.rows);
      }
      return sales.read(() => loadSales(first));
    }
    load().then(rows => {
      if (signal.aborted) return;
      if (!rows) return;
      setComplete(true);
      setData(rows);
    }).catch(() => { if (!signal.aborted) setError('No se pudieron actualizar las ventas.'); })
      .finally(() => { if (!signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [preview, reload]);
  useEffect(() => {
    if (!data || partial || !restoring) return;
    const { key, offset, scroll } = restoring;
    const frame = requestAnimationFrame(() => {
      const row = document.querySelector(`[data-sale="${CSS.escape(key)}"]`);
      window.scrollTo(0, row ? window.scrollY + row.getBoundingClientRect().top - offset : scroll);
      setRestoring(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, partial, restoring]);

  const select = (ids: string[], checked: boolean) => setSelected(previous => {
    const next = new Set(previous);
    for (const id of ids) {
      if (!checked) next.delete(id);
      else if (next.size < 300) next.add(id);
    }
    return next;
  });
  const visibleSelection = useMemo(() => new Set(result.rows.filter(r => r.kind === 'reservation' && selected.has(r.id)).map(r => r.id)), [result, selected]);
  async function exportExcel() {
    setExporting(true);
    try {
      const { salesWorkbook } = await import('@/lib/admin/sales-excel');
      download(await salesWorkbook(result.rows), 'BAFT-Ventas.xlsx');
    } catch { toast.error('No se pudo exportar el listado'); }
    finally { setExporting(false); }
  }
  async function action(kind: 'cancel' | 'delete' | 'pdf', row: SalesRow) {
    if (busy || row.kind === 'order') return;
    if (kind !== 'pdf') { confirm({ kind, row }); return; }
    if (preview) return;
    setBusy(true);
    try {
      const pdf = await operationsDownload(`/api/admin/reservas/${encodeURIComponent(row.id)}/voucher`);
      download(pdf, `voucher-${row.code.replace(/[^\w.-]+/g, '-')}.pdf`);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'No se pudo descargar el voucher'); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (preview || !confirmation || busy) return;
    setBusy(true);
    let warnings = 0;
    const completed: string[] = [];
    try {
      if (confirmation.kind === 'cancel') {
        await operationsFetch('/api/admin/reservas', { method: 'PATCH', body: JSON.stringify({
          reservationId: confirmation.row.id, status: 'cancelled', note: 'Cancelada desde el panel admin',
        }) });
        completed.push(confirmation.row.id);
        toast.success('Reserva cancelada');
      } else if (confirmation.kind === 'delete') {
        const { id, code } = confirmation.row;
        const response = await operationsFetch<{ fileDeletionWarnings?: number }>(`/api/admin/reservas/${encodeURIComponent(id)}`, {
          method: 'DELETE', body: JSON.stringify({ confirmationCode: code === 'Sin código' ? id : code }),
        });
        warnings += response.fileDeletionWarnings ?? 0;
        completed.push(id);
        toast.success('Reserva eliminada. La copia está disponible en Auditoría.');
      } else if (confirmation.kind === 'bulk') {
        const ids = confirmation.ids;
        for (let offset = 0; offset < ids.length; offset += 25) {
          const chunk = ids.slice(offset, offset + 25);
          const { results } = await operationsFetch<{ results: { id: string; error?: string; fileDeletionWarnings?: number }[] }>(
            '/api/admin/reservas/bulk-delete', { method: 'POST', body: JSON.stringify({
              ids: chunk, totalCount: ids.length, confirmationCode: `ELIMINAR ${ids.length}`,
            }) });
          for (const item of results) {
            if (item.error) continue;
            completed.push(item.id);
            warnings += item.fileDeletionWarnings ?? 0;
          }
        }
        if (completed.length === ids.length) toast.success(`${ids.length} reservas eliminadas. Las copias están disponibles en Auditoría.`);
        else toast.warning(`${completed.length} de ${ids.length} eliminadas. Las restantes siguen seleccionadas.`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo completar la operación');
    } finally {
      if (warnings) toast.warning('Algunos archivos no pudieron eliminarse. Revisá el registro del servidor.');
      select(completed, false);
      confirm(null);
      setBusy(false);
      refresh();
    }
  }
  const cancel = confirmation?.kind === 'cancel';
  return <div className="admin-finance sales-workspace space-y-6">
    <header className="admin-page-heading flex flex-wrap items-end justify-between gap-3">
      <div><p className="admin-eyebrow">ADMINISTRACIÓN</p><h1>Ventas</h1><p>Reservas, pasajeros y coordinación de excursiones.</p></div>
      <div className="sales-tools">
        {!preview && <PaymentReconciliationPanel reload={reload} />}
        <Button asChild><Link href="/admin/ventas/nueva"><Plus weight="bold" />Crear venta manual</Link></Button>
      </div>
    </header>
    <nav className="admin-payment-tasks sales-tabs" aria-label="Vistas de ventas">
      {salesViews.map(view => {
        const { name, icon: Icon } = views[view];
        return <button key={view} aria-current={result.view === view ? 'page' : undefined} onClick={() => update({ view })}>
          <Icon size={17} aria-hidden="true" /><span>{name}</span><b>{data && !partial ? result.counts[view] : '–'}</b>
        </button>;
      })}
      {refreshing && <span className="admin-payment-refresh" role="status"><span className="sr-only">Actualizando ventas</span></span>}
    </nav>
    {error && <div role="alert" className="admin-access-notice">{error}<Button variant="outline" onClick={refresh}>Reintentar</Button></div>}
    {!data && !error && <div role="status" aria-label="Cargando ventas" className="space-y-5 motion-safe:animate-pulse">
      {[240, 100, 320].map(height => <div key={height} className="rounded-xl bg-white" style={{ height }} />)}
    </div>}
    {data && <>
      {partial && <p role="status" className="admin-caption">{error ? 'Listado incompleto.' : 'Cargando el resto de las ventas…'} Los totales y Excel estarán disponibles al completar la carga.</p>}
      <SalesFilters {...{ filters, update, options, result, exportExcel, exporting }} incomplete={partial || !!error || refreshing} />
      {result.rows.length ? <>
        {!partial && <Totals summary={result.summary} />}
        {visibleSelection.size > 0 && <div className="admin-provider-selection">
          <p role="status">{visibleSelection.size} {visibleSelection.size === 1 ? 'reserva seleccionada' : 'reservas seleccionadas'}</p>
          <Button variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>Limpiar selección</Button>
          <Button variant="destructive" disabled={busy || refreshing || !!error} onClick={() => confirm({ kind: 'bulk', ids: [...visibleSelection] })}>
            <Trash />Eliminar selección
          </Button>
        </div>}
        <SalesTable rows={result.rows} selected={visibleSelection} busy={busy || !!error || refreshing}
          restoreKey={restoring?.key}
          sort={order => update({ order, direction: filters.order === order && filters.direction === 'asc' ? 'desc' : 'asc' })}
          {...{ filters, expanded, expand, select, remember, action }} />
      </> : !partial && <div className="dash-empty" role="status">No hay ventas para esta selección.
        {!!result.counts.all && <Button variant="outline" onClick={() => update({ view: 'all' })}>Ver en Todas ({result.counts.all})</Button>}
      </div>}
    </>}
    <AlertDialog open={!!confirmation} onOpenChange={open => { if (!open && !busy) confirm(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmation?.kind === 'bulk' ? `¿Eliminar ${confirmation.ids.length} reservas seleccionadas?`
            : `¿${cancel ? 'Cancelar' : 'Eliminar'} la reserva ${confirmation?.row.code}?`}</AlertDialogTitle>
          <AlertDialogDescription>{cancel ? 'La reserva pasará a Canceladas. Su historial seguirá disponible.'
            : 'Las reservas se quitarán del listado. Podrás restaurarlas desde Auditoría.'}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Volver</AlertDialogCancel>
          <AlertDialogAction disabled={busy || !!preview} className="bg-red-700 hover:bg-red-800"
            onClick={event => { event.preventDefault(); void apply(); }}>{busy ? 'Procesando…' : cancel ? 'Cancelar reserva' : 'Eliminar'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
