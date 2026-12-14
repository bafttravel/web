'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { adminDateLabel, argentinaDateKey, resolveAdminMovementDate } from '@/lib/admin/dates';
import { operationsFetch } from '@/lib/operations/client';
import { MAX_PROVIDER_BATCH_SIZE, providerPaymentStatusLabels, type ProviderPaymentRow } from '@/lib/operations/provider-payments';
import AdminDatePicker from './AdminDatePicker';

type Props = {
  rows: ProviderPaymentRow[];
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

export default function ProviderPaymentsList({ rows, currency, money, busy, preview, emptyMessage, view, pay, refresh }: Props) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batch, setBatch] = useState<ProviderPaymentRow[] | null>(null);
  const payableRows = rows.filter((row) => row.status === 'ready');
  const selection = payableRows.filter((row) => selected.has(row.id));
  const selectVisible = payableRows.slice(0, MAX_PROVIDER_BATCH_SIZE);
  const allSelected = selectVisible.length > 0 && selectVisible.every((row) => selected.has(row.id));
  const toggle = (id: string) => {
    const next = new Set(selection.map((row) => row.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const reload = async () => {
    await refresh();
    setSelected(new Set());
    setBatch(null);
  };

  return <div className="space-y-3">
    {selection.length > 0 && <div className="admin-provider-selection">
      <p role="status">{selection.length} {selection.length === 1 ? 'fila seleccionada' : 'filas seleccionadas'} · <strong>{money(selection.reduce((sum, row) => sum + (row.pending ?? 0), 0))}</strong></p>
      {selection.length > 1 && <Button disabled={busy} onClick={() => setBatch(selection)}>Pagar selección ({selection.length})</Button>}
      <Button variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>Limpiar selección</Button>
    </div>}
    {payableRows.length > MAX_PROVIDER_BATCH_SIZE && <p className="admin-caption">Se pueden registrar hasta {MAX_PROVIDER_BATCH_SIZE} filas por lote.</p>}
    <div className="admin-data-table admin-provider-payments overflow-x-auto">
      <table aria-label="Pagos a proveedores"><thead><tr>
        <th scope="col"><input type="checkbox" aria-label={`Seleccionar hasta ${MAX_PROVIDER_BATCH_SIZE} pagos visibles`} checked={allSelected}
          disabled={busy || !selectVisible.length} onChange={() => setSelected(new Set(allSelected ? [] : selectVisible.map((row) => row.id)))} /></th>
        {['Proveedor', 'Fecha de excursión', 'Excursión / reserva', 'Monto', 'Acciones'].map((label) => <th scope="col" key={label}>{label}</th>)}
      </tr></thead><tbody>
        {rows.map((row) => {
          const canPay = row.status === 'ready';
          const checked = canPay && selected.has(row.id);
          const showPaid = row.status === 'settled' || row.status === 'historical';
          return <tr key={row.id}>
            <td><input type="checkbox" aria-label={`Seleccionar ${row.reservationCode} · ${row.name}`} checked={checked}
              disabled={!canPay || busy || (!checked && selection.length >= MAX_PROVIDER_BATCH_SIZE)} onChange={() => toggle(row.id)} /></td>
            <td>{row.name}</td>
            <td>{row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</td>
            <td><strong>{row.excursion || 'Sin excursión'}</strong><p className="admin-cell-secondary">{[row.reservationCode, row.customer].filter(Boolean).join(' · ')}</p></td>
            <td>
              <strong className="whitespace-nowrap tabular-nums">{showPaid ? money(row.paid) : row.pending === null ? 'Por revisar' : money(row.pending)}</strong>
              <p className="admin-cell-secondary">{providerPaymentStatusLabels[row.status]}{(canPay || row.status === 'waiting' || row.status === 'review') && row.paid > 0 ? ` · Ya pagado: ${money(row.paid)}` : ''}</p>
              {!!row.paymentExcess && <p className="admin-balance-review">Pago excedente: {money(row.paymentExcess)}</p>}
            </td>
            <td><div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" aria-haspopup="dialog" aria-label={`Ver detalle de la reserva ${row.reservationCode}`}
                onClick={(event) => view(row, event.currentTarget)}>Ver</Button>
              {canPay && <Button size="sm" variant="outline" disabled={busy} onClick={() => pay(row)}>Pagar</Button>}
            </div></td>
          </tr>;
        })}
      </tbody></table>
      {!rows.length && <p className="dash-empty">{emptyMessage}</p>}
    </div>
    {batch && <ProviderPaymentBatchDialog rows={batch} currency={currency} money={money} preview={preview} close={() => setBatch(null)} refresh={reload} />}
  </div>;
}
