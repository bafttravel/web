'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { adminDateLabel } from '@/lib/admin/dates';
import { operationsFetch } from '@/lib/operations/client';
import type { HistoricalRateBatch, HistoricalRatePreview, HistoricalRateRow, HistoricalRateScope } from '@/lib/operations/commercial-rates';

const path = '/api/admin/finanzas/recalculo';
const pageSize = 15;

function HistoricalRateResult({ row }: { row: HistoricalRateRow }) {
  const money = row.currency ? paymentMoneyFormatter(row.currency) : () => 'Sin moneda válida';
  const amount = (value: number | null | undefined) => value == null ? 'Por revisar' : money(value);
  return <li className="rounded-md border p-3">
    <p className="font-semibold">{row.code} · {row.party}</p>
    <p className="text-sm text-muted-foreground">{row.excursion}{row.date && ` · ${adminDateLabel(row.date)}`}{row.currency && ` · ${row.currency}`}</p>
    {row.review ? <p className="mt-2 text-sm">{row.review}{' '}
      <a className="font-medium underline" href={`/admin/ventas/${encodeURIComponent(row.reservationId)}`} target="_blank" rel="noopener">Abrir venta</a>
    </p> : row.after && <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
      <div><dt>{row.baftCommission == null ? 'Importe guardado' : 'Costo anterior'}</dt><dd>{amount(row.before?.amount)}</dd></div>
      <div><dt>{row.baftCommission == null ? 'Importe corregido' : 'Nuevo costo del proveedor'}</dt><dd className="font-semibold">{amount(row.after.amount)}</dd></div>
      {row.baftCommission != null && <div><dt>Comisión de BAFT</dt><dd>{money(row.baftCommission)}</dd></div>}
      <div><dt>Pagado</dt><dd>{amount(row.after.paid)}</dd></div>
      <div><dt>Saldo por pagar</dt><dd>{amount(row.after.payable)}</dd></div>
      {row.after.received !== undefined && <div><dt>Entregado a BAFT</dt><dd>{amount(row.after.received)}</dd></div>}
      {row.after.receivable !== undefined && <div><dt>Saldo por cobrar</dt><dd>{amount(row.after.receivable)}</dd></div>}
      {!!row.after.excess && <div><dt>Pago excedente</dt><dd>{money(row.after.excess)}</dd></div>}
      {!!row.after.receiptExcess && <div><dt>Entrega excedente</dt><dd>{money(row.after.receiptExcess)}</dd></div>}
    </dl>}
  </li>;
}

export default function HistoricalRatesDialog({ onClose, onApplied }: { onClose: () => void; onApplied: () => void }) {
  const [scope, setScope] = useState<HistoricalRateScope>('providers');
  const [replaceCustom, setReplaceCustom] = useState(false);
  const [reason, setReason] = useState('');
  const [stage, setStage] = useState<'preview' | 'apply' | null>(null);
  const [rows, setRows] = useState<HistoricalRateRow[] | null>(null);
  const [batches, setBatches] = useState<HistoricalRateBatch[]>([]);
  const [scanned, setScanned] = useState(0);
  const [batchIndex, setBatchIndex] = useState(0);
  const [applied, setApplied] = useState(0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<'all' | 'changes' | 'review'>('all');
  const [error, setError] = useState('');
  const remaining = batches.slice(batchIndex).reduce((sum, batch) => sum + batch.ids.length, 0);
  const reviewCount = rows?.filter((row) => row.review).length ?? 0;
  const shown = (rows ?? []).filter((row) => filter === 'all' || (filter === 'review') === Boolean(row.review));
  const done = batches.length > 0 && batchIndex === batches.length;
  const resetPreview = () => {
    setRows(null); setBatches([]); setBatchIndex(0); setApplied(0); setError('');
  };

  const preview = async () => {
    setStage('preview'); resetPreview(); setScanned(0); setPage(0);
    try {
      const resultRows: HistoricalRateRow[] = [];
      const resultBatches: HistoricalRateBatch[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ scope, replaceCustom: String(replaceCustom) });
        if (cursor) query.set('cursor', cursor);
        const result = await operationsFetch<HistoricalRatePreview>(`${path}?${query}`);
        resultRows.push(...result.rows);
        if (result.batch) resultBatches.push(result.batch);
        setScanned((current) => current + result.scanned);
        cursor = result.cursor;
      } while (cursor);
      setRows(resultRows);
      setBatches(resultBatches);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'No se pudo generar la vista previa.');
    } finally {
      setStage(null);
    }
  };

  const apply = async () => {
    setStage('apply'); setError('');
    let index = batchIndex;
    try {
      for (; index < batches.length; index++) {
        const result = await operationsFetch<{ applied: number }>(path, {
          method: 'POST', body: JSON.stringify({ ...batches[index], scope, replaceCustom, reason: reason.trim() }),
        });
        setApplied((current) => current + result.applied);
        setBatchIndex(index + 1);
      }
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'No se pudo completar el recálculo.');
    } finally {
      if (index > batchIndex) onApplied();
      setStage(null);
    }
  };

  return <Dialog open onOpenChange={(open) => { if (!open && !stage) onClose(); }}>
    <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-3xl" showCloseButton={!stage}>
      <DialogHeader>
        <DialogTitle className="pr-6">Recalcular comisiones y costos históricos</DialogTitle>
        <DialogDescription>Compará las tarifas guardadas con las vigentes en todas las reservas, incluidas las ya liquidadas. La corrección conserva los pagos, entregas y compensaciones registrados.</DialogDescription>
      </DialogHeader>
      <label className="text-sm">Recalcular{' '}
        <select className="rounded border px-2 py-1" disabled={!!stage} value={scope} onChange={(event) => {
          setScope(event.target.value as HistoricalRateScope); setReplaceCustom(false); resetPreview();
        }}>
          <option value="providers">Solo proveedores</option>
          <option value="hotels">Solo hoteles</option>
          <option value="all">Proveedores y hoteles</option>
        </select>
      </label>
      {scope !== 'hotels' && <p className="text-sm">Se aplicará la comisión vigente de cada excursión, incluso en reservas con tarifa manual. BAFT retiene esa comisión y el resto de la base corresponde al proveedor.</p>}
      {scope !== 'providers' && <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={replaceCustom} disabled={!!stage}
          onChange={(event) => {
            setReplaceCustom(event.target.checked); resetPreview();
          }} />
        Reemplazar también las condiciones particulares de hoteles por las de catálogo.
      </label>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={!!stage} onClick={() => void preview()}>Generar vista previa</Button>
        {stage === 'preview' && <p role="status" className="text-sm">Reservas revisadas: {scanned}…</p>}
      </div>
      {rows && <>
        <p className="text-sm" role="status">{scanned} reservas revisadas · {remaining} reservas por actualizar · {reviewCount} casos para revisar
          {applied > 0 && ` · ${applied} reservas actualizadas`}</p>
        {done && <p className="text-sm font-semibold">Recálculo aplicado. Los movimientos registrados siguen en el historial.</p>}
        {rows.length > 0 && <>
          <label className="text-sm">Mostrar{' '}
            <select className="rounded border px-2 py-1" value={filter} onChange={(event) => { setFilter(event.target.value as typeof filter); setPage(0); }}>
              <option value="all">Todos los resultados</option><option value="changes">Cambios propuestos</option><option value="review">Por revisar</option>
            </select>
          </label>
          {shown.length ? <ul className="max-h-[38dvh] space-y-2 overflow-y-auto pr-1" aria-label="Impacto por reserva">{shown.slice(page * pageSize, (page + 1) * pageSize).map((row) => <HistoricalRateResult key={row.id} row={row} />)}</ul>
            : <p className="text-sm">No hay resultados en este filtro.</p>}
          {shown.length > pageSize && <div className="flex items-center justify-between gap-3">
            <Button type="button" size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</Button>
            <span className="text-sm">{page + 1} de {Math.ceil(shown.length / pageSize)}</span>
            <Button type="button" size="sm" variant="outline" disabled={(page + 1) * pageSize >= shown.length} onClick={() => setPage(page + 1)}>Siguiente</Button>
          </div>}
        </>}
      </>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {remaining > 0 && <div className="grid gap-2 border-t pt-3">
        <label htmlFor="historical-rate-reason" className="text-sm font-medium">Motivo de la corrección</label>
        <input id="historical-rate-reason" className="rounded border px-3 py-2 text-sm" maxLength={160}
          disabled={!!stage || applied > 0} value={reason} onChange={(event) => setReason(event.target.value)} />
        <Button type="button" disabled={!!stage || reason.trim().length < 3} onClick={() => void apply()}>
          {stage === 'apply' ? `Aplicando recálculo (${batchIndex + 1}/${batches.length})…` : `Aplicar a ${remaining} ${remaining === 1 ? 'reserva' : 'reservas'}`}
        </Button>
      </div>}
    </DialogContent>
  </Dialog>;
}
