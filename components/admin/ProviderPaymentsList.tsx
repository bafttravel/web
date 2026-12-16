'use client';

import { Fragment, useRef, useState } from 'react';
import { ArrowUpRight, CaretDown, ChartLineUp, CheckCircle, Clock, CurrencyDollar, Eye, WarningCircle } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { adminDateLabel, argentinaDateKey, resolveAdminMovementDate } from '@/lib/admin/dates';
import { operationsFetch } from '@/lib/operations/client';
import { MAX_PROVIDER_BATCH_SIZE, providerPaymentStatusLabels, type groupProviderPayments, type ProviderPaymentRow } from '@/lib/operations/provider-payments';
import AdminDatePicker from './AdminDatePicker';

type Props = {
  rows: ProviderPaymentRow[];
  groups?: ReturnType<typeof groupProviderPayments>;
  currency: string;
  money: (amount: number) => string;
  busy: boolean;
  preview: boolean;
  emptyMessage: string;
  view: (row: ProviderPaymentRow, trigger: HTMLButtonElement) => void;
  pay: (row: ProviderPaymentRow) => void;
  refresh: () => Promise<void>;
};

function ProviderPaymentBatchDialog({ rows, currency, money, preview, close, refresh }: Pick<Props, 'rows' | 'currency' | 'money' | 'preview'> & {
  close: () => void; refresh: () => Promise<void>;
}) {
  const [date, setDate] = useState(argentinaDateKey);
  const [method, setMethod] = useState('transfer');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const occurredAt = useRef<Date | undefined>(undefined);
  const submitLock = useRef(false);
  const groups = new Map<string, { name: string; total: number; rows: ProviderPaymentRow[] }>();
  let total = 0;
  for (const row of rows) {
    const group = groups.get(row.counterpartyId) ?? { name: row.name, total: 0, rows: [] };
    const amount = row.pending ?? 0;
    group.total += amount;
    total += amount;
    group.rows.push(row);
    groups.set(row.counterpartyId, group);
  }

  const save = async () => {
    if (submitLock.current) return;
    const resolved = resolveAdminMovementDate(date, new Date(), occurredAt.current);
    if ('error' in resolved) { setError(resolved.error); return; }
    occurredAt.current = resolved.date;
    if (preview) { toast.info('Vista de prueba: no se registran pagos'); return; }
    submitLock.current = true;
    setBusy(true);
    setError('');
    try {
      await operationsFetch('/api/admin/finanzas/pagos-proveedores', {
        method: 'POST',
        body: JSON.stringify({
          requestId: requestId.current, currency, method, note, occurredAt: resolved.date.toISOString(),
          items: rows.map(({ reservationId, counterpartyId, pending }) => ({ reservationId, counterpartyId, amount: pending })),
        }),
      });
      toast.success('Pagos registrados');
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo confirmar el lote.');
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  };

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
    <DialogContent className="admin-finance-dialog" showCloseButton={false}>
      <DialogHeader className="text-left">
        <DialogTitle>Registrar pagos seleccionados</DialogTitle>
        <DialogDescription>Se registra el saldo completo de cada fila. Esta acción no envía dinero.</DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <p className="admin-payment-concept" aria-label="Total del lote">{rows.length} {rows.length === 1 ? 'pago' : 'pagos'} · <strong>{money(total)} {currency}</strong></p>
        <ul className="finance-detail-records" aria-label="Subtotales por proveedor">
          {[...groups].map(([id, group]) => <li key={id} className="finance-detail-record">
            <div className="finance-detail-record-heading"><h4>{group.name}</h4><strong>{money(group.total)}</strong></div>
            <ul className="space-y-1">{group.rows.map((row) => <li key={row.id} className="flex flex-wrap justify-between gap-x-3">
              <span>{row.reservationCode} · {row.excursion || 'Sin excursión'}</span><span>{money(row.pending ?? 0)}</span>
            </li>)}</ul>
          </li>)}
        </ul>
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}>
          <label>Fecha<AdminDatePicker aria-label="Fecha del lote" required max={argentinaDateKey()} value={date} onValueChange={setDate} /></label>
          <label>Medio<select aria-label="Medio del lote" value={method} onChange={(event) => setMethod(event.target.value)}>
            <option value="transfer">Transferencia</option><option value="cash">Efectivo</option><option value="card">Tarjeta</option>
          </select></label>
          <label className="sm:col-span-2">Detalle / referencia (opcional)<Input maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
        </fieldset>
        {error && <div className="space-y-2"><p role="alert" className="text-red-800">{error}</p>
          <Button type="button" variant="outline" disabled={busy} onClick={() => {
            submitLock.current = true;
            setBusy(true);
            void refresh();
          }}>Actualizar lista</Button>
        </div>}
        <div className="admin-dialog-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancelar</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Registrando…' : 'Confirmar pagos'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

function ProviderAmounts({ netSale, commission, pending, money, partial, grouped }: Pick<ProviderPaymentRow, 'netSale' | 'commission' | 'pending'> & Pick<Props, 'money'> & {
  partial?: boolean;
  grouped?: boolean;
}) {
  const totalLabel = grouped ? 'Total acumulado de las reservas' : 'Total de la reserva';
  return <div className="provider-amounts">
    <strong title={totalLabel}><span className="sr-only">{totalLabel}: </span>{netSale == null ? '—' : money(netSale)}</strong>
    {commission !== null && <span className="liquidation-amount" data-tone="gain" title="Ganancia bruta BAFT">
      <ChartLineUp size={15} weight="bold" aria-hidden="true" /><span className="sr-only">Ganancia bruta BAFT: </span>{money(commission)}
    </span>}
    {pending !== null && <span className="liquidation-amount" data-tone="payable" title="Por pagar">
      <ArrowUpRight size={15} weight="bold" aria-hidden="true" />
      <span className="sr-only">Por pagar: </span>{money(pending)}
    </span>}
    {partial && <span className="admin-balance-review">Importe parcial</span>}
  </div>;
}

const statusIcons = { ready: ArrowUpRight, waiting: Clock, settled: CheckCircle, review: WarningCircle, historical: Clock };

function ProviderStatus({ status, count }: { status: ProviderPaymentRow['status']; count?: number }) {
  const Icon = statusIcons[status];
  return <span className="provider-status" data-status={status}>
    <Icon size={14} weight="bold" aria-hidden="true" />
    {providerPaymentStatusLabels[status]}{count !== undefined && ` (${count})`}
  </span>;
}

export default function ProviderPaymentsList({ rows, groups, currency, money, busy, preview, emptyMessage, view, pay, refresh }: Props) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<string>();
  const [batch, setBatch] = useState<ProviderPaymentRow[] | null>(null);
  const payableRows = rows.filter((row) => row.status === 'ready');
  const selection = payableRows.filter((row) => selected.has(row.id));
  const selectVisible = payableRows.slice(0, MAX_PROVIDER_BATCH_SIZE);
  const allSelected = selectVisible.length > 0 && selectVisible.every((row) => selected.has(row.id));
  const toggle = (items: ProviderPaymentRow[], checked: boolean) => {
    const next = new Set(selection.map((row) => row.id));
    for (const { id } of items) {
      if (!checked) next.delete(id);
      else if (next.size < MAX_PROVIDER_BATCH_SIZE) next.add(id);
    }
    setSelected(next);
  };
  const reload = async () => {
    await refresh();
    setSelected(new Set());
    setBatch(null);
  };

  const renderRow = (row: ProviderPaymentRow) => {
    const canPay = row.status === 'ready';
    const checked = canPay && selected.has(row.id);
    return <tr key={row.id} role="row" className={groups ? 'provider-child' : undefined}>
      <td role="cell"><input type="checkbox" aria-label={`Seleccionar ${row.reservationCode} · ${row.name}`} checked={checked}
        disabled={!canPay || busy || (!checked && selection.length >= MAX_PROVIDER_BATCH_SIZE)} onChange={() => toggle([row], !checked)} /></td>
      <td role="cell">{row.name}</td>
      <td role="cell" data-label="Fecha de excursión">{row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</td>
      <td role="cell" data-label="Excursión / reserva"><div><strong>{row.excursion || 'Sin excursión'}</strong>
        <p className="admin-cell-secondary">{[row.reservationCode, row.customer].filter(Boolean).join(' · ')}</p></div></td>
      <td role="cell" data-label="Montos"><ProviderAmounts netSale={row.netSale} money={money} commission={row.commission} pending={row.pending} /></td>
      <td role="cell" data-label="Estado"><div className="provider-statuses">
        <ProviderStatus status={row.status} />
        {!!row.paymentExcess && <span className="admin-balance-review">Pago excedente: {money(row.paymentExcess)}</span>}
      </div></td>
      <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
        {canPay && <Button size="icon-sm" variant="outline" title="Pagar" aria-label="Pagar" aria-haspopup="dialog" disabled={busy} onClick={() => pay(row)}>
          <CurrencyDollar size={16} weight="bold" aria-hidden="true" />
        </Button>}
        <Button size="icon-sm" variant="outline" title="Ver detalle" aria-haspopup="dialog" aria-label={`Ver detalle de la reserva ${row.reservationCode}`}
          onClick={(event) => view(row, event.currentTarget)}><Eye size={16} aria-hidden="true" /></Button>
      </div></td>
    </tr>;
  };

  return <div className="space-y-3">
    {selection.length > 0 && <div className="admin-provider-selection">
      <p role="status">{selection.length} {selection.length === 1 ? 'fila seleccionada' : 'filas seleccionadas'} · <strong>{money(selection.reduce((sum, row) => sum + (row.pending ?? 0), 0))}</strong></p>
      <Button disabled={busy} aria-haspopup="dialog" onClick={() => selection.length === 1 ? pay(selection[0]) : setBatch(selection)}>
        <CurrencyDollar size={16} weight="bold" aria-hidden="true" />Pagar selección ({selection.length})
      </Button>
      <Button variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>Limpiar selección</Button>
    </div>}
    {payableRows.length > MAX_PROVIDER_BATCH_SIZE && <p className="admin-caption">Se pueden registrar hasta {MAX_PROVIDER_BATCH_SIZE} filas por lote.</p>}
    <div className="admin-data-table admin-provider-payments overflow-x-auto">
      <table aria-label="Pagos a proveedores" role="table"><thead role="rowgroup"><tr role="row">
        <th scope="col"><input type="checkbox" aria-label={`Seleccionar hasta ${MAX_PROVIDER_BATCH_SIZE} pagos visibles`} checked={allSelected}
          disabled={busy || !selectVisible.length} onChange={() => setSelected(new Set(allSelected ? [] : selectVisible.map((row) => row.id)))} /></th>
        {['Proveedor', 'Fecha de excursión', 'Excursión / reserva', 'Montos', 'Estado', 'Acciones'].map((label) => <th scope="col" key={label}>{label}</th>)}
      </tr></thead><tbody role="rowgroup">
        {!groups ? rows.map(renderRow) : groups.map(group => {
          const open = expanded === group.id;
          const eligible = group.items.filter(row => row.status === 'ready');
          const chosen = eligible.filter(row => selected.has(row.id));
          const count = chosen.length;
          const paymentRows = count ? chosen : eligible;
          const paymentLabel = count ? `Pagar selección de ${group.name} (${count})` : `Pagar a ${group.name}`;
          const dates = group.items.map(row => row.date).filter(date => date && date !== 'sin-fecha').sort();
          const excursions = new Set(group.items.map(row => row.excursion).filter(Boolean));
          const label = open ? 'Ocultar reservas' : 'Ver reservas';
          return <Fragment key={group.id}>
            <tr role="row" className="provider-group" data-expanded={open}>
              <td role="cell"><input type="checkbox" aria-label={`Seleccionar pagos de ${group.name}`}
                ref={input => { if (input) input.indeterminate = count > 0 && count < eligible.length; }}
                checked={count > 0 && count === eligible.length}
                disabled={busy || !eligible.length || (!count && selection.length >= MAX_PROVIDER_BATCH_SIZE)}
                onChange={() => toggle(eligible, !count)} /></td>
              <td role="cell"><strong>{group.name}</strong></td>
              <td role="cell" data-label="Fecha de excursión">{dates.length ? adminDateLabel(dates[0]) : 'A coordinar'}
                {dates.length && dates[0] !== dates.at(-1) ? ` – ${adminDateLabel(dates.at(-1)!)}` : null}</td>
              <td role="cell" data-label="Excursión / reserva"><div>
                <strong>{excursions.size > 1 ? `${excursions.size} excursiones` : [...excursions][0] || 'Sin excursión'}</strong>
                <p className="admin-cell-secondary">{group.items.length} {group.items.length === 1 ? 'reserva' : 'reservas'}</p>
              </div></td>
              <td role="cell" data-label="Montos"><ProviderAmounts grouped netSale={group.netSale} commission={group.commission} pending={group.pending} money={money} partial={group.partial} /></td>
              <td role="cell" data-label="Estado"><div className="provider-statuses">
                {Array.from(group.statuses, ([status, count]) =>
                  <ProviderStatus key={status} status={status} count={group.statuses.size > 1 ? count : undefined} />)}
              </div></td>
              <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
                {paymentRows.length > 0 && paymentRows.length <= MAX_PROVIDER_BATCH_SIZE && <Button size="icon-sm" variant="outline"
                  title={paymentLabel} aria-label={paymentLabel} aria-haspopup="dialog" disabled={busy}
                  onClick={() => paymentRows.length === 1 ? pay(paymentRows[0]) : setBatch(paymentRows)}>
                  <CurrencyDollar size={16} weight="bold" aria-hidden="true" />
                </Button>}
                <Button size="icon-sm" variant="outline" title={label} aria-label={`${label} de ${group.name}`} aria-expanded={open}
                  onClick={() => setExpanded(open ? undefined : group.id)}>
                  <CaretDown size={16} aria-hidden="true" className={open ? 'rotate-180' : undefined} />
                </Button>
              </div></td>
            </tr>
            {open && group.items.map(renderRow)}
          </Fragment>;
        })}
      </tbody></table>
      {!rows.length && <p className="dash-empty">{emptyMessage}</p>}
    </div>
    {batch && <ProviderPaymentBatchDialog rows={batch} currency={currency} money={money} preview={preview} close={() => setBatch(null)} refresh={reload} />}
  </div>;
}
