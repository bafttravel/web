'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { adminDateLabel, argentinaDateKey, resolveAdminMovementDate } from '@/lib/admin/dates';
import { RECEIPT_ACCEPT, RECEIPT_MAX_SIZE } from '@/lib/admin/files';
import { paymentEntryLabels } from '@/lib/admin/payments';
import { operationsFetch, uploadFinanceReceipt } from '@/lib/operations/client';
import type { HotelBalanceObligation } from '@/lib/operations/finance';
import { MAX_HOTEL_BATCH_SIZE, parseHotelSettlementAmount, type HotelMoneyMovement } from '@/lib/operations/hotel-accounts';
import AdminDatePicker from './AdminDatePicker';
import AdminFilePicker from './AdminFilePicker';
import { normalizeCatalogSearch } from './AdminCatalogSelect';
import PaymentAllocationFields, { paymentAllocation, singlePayment } from './PaymentAllocationFields';
import { distributeSettlement } from '@/lib/operations/payment-allocation';

type Props = {
  kind: HotelMoneyMovement;
  hotelId: string;
  hotelName: string;
  currency: string;
  excursion: string;
  rows: HotelBalanceObligation[];
  initialReservationId?: string;
  money: (amount: number) => string;
  preview: boolean;
  onClose: () => void;
  onCloseFocus: () => void;
  refresh: () => Promise<void>;
};

type Selection = { balance: number; value: string };

function newSelection(balance: number): Selection {
  return { balance, value: String(balance / 100).replace('.', ',') };
}

export default function HotelSettlementDialog({
  kind, hotelId, hotelName, currency, excursion, rows, initialReservationId, money, preview, onClose, onCloseFocus, refresh,
}: Props) {
  const isReceipt = kind === 'hotel_receipt';
  const pending = (row: HotelBalanceObligation) => isReceipt ? row.receivable : row.payable;
  const [selected, setSelected] = useState(() => {
    const scoped = rows.filter((row) => !excursion || row.excursion === excursion);
    const initial = rows.find((row) => row.reservationId === initialReservationId) ?? (scoped.length === 1 ? scoped[0] : undefined);
    return new Map<string, Selection>(initial ? [[initial.reservationId, newSelection(pending(initial))]] : []);
  });
  const [allExcursions, setAllExcursions] = useState(!excursion);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [date, setDate] = useState(argentinaDateKey);
  const [allocation, setAllocation] = useState(() => singlePayment(isReceipt ? 'cash' : 'transfer'));
  const [note, setNote] = useState('');
  const [receipt, setReceipt] = useState<{ file: File; url: string }>();
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const requestId = useRef(crypto.randomUUID());
  const occurredAt = useRef<Date | undefined>(undefined);
  const operationInProgress = useRef(false);

  const search = normalizeCatalogSearch(query);
  const visible = rows.filter((row) => {
    if (selectedOnly) return selected.has(row.reservationId);
    if (!allExcursions && row.excursion !== excursion) return false;
    return !search || search.split(' ').every((term) =>
      normalizeCatalogSearch(`${row.reservationCode} ${row.excursion} ${row.customer} ${adminDateLabel(row.date)}`).includes(term));
  });
  const allVisibleSelected = visible.length > 0 && visible.every((row) => selected.has(row.reservationId));
  const hiddenCount = selected.size - visible.filter((row) => selected.has(row.reservationId)).length;
  const selection = [...selected].map(([reservationId, row]) => ({
    reservationId, amount: parseHotelSettlementAmount(row.value), expectedBalance: row.balance,
  }));
  const total = selection.reduce((sum, row) => sum + (row.amount ?? 0), 0);
  const exceedsLimit = selection.length > MAX_HOTEL_BATCH_SIZE;
  const invalid = selection.some(({ amount, expectedBalance }) => amount === null || amount > expectedBalance);
  const parts = paymentAllocation(allocation, total);
  const working = busy || uploading;

  const setChecked = (items: HotelBalanceObligation[], checked: boolean) => {
    setSelected((current) => {
      const next = new Map(current);
      for (const row of items) {
        if (!checked) next.delete(row.reservationId);
        else if (!next.has(row.reservationId)) next.set(row.reservationId, newSelection(pending(row)));
      }
      return next;
    });
  };

  const attach = async (file: File) => {
    if (operationInProgress.current) return;
    operationInProgress.current = true;
    setUploading(true);
    try {
      setReceipt({ file, url: preview ? '' : await uploadFinanceReceipt(file) });
    } finally {
      operationInProgress.current = false;
      setUploading(false);
    }
  };

  const updateBalances = async () => {
    if (operationInProgress.current) return;
    operationInProgress.current = true;
    setBusy(true);
    try {
      await refresh();
      setSelected(new Map());
      setSelectedOnly(false);
      setError('');
      setUpdated(true);
      requestId.current = crypto.randomUUID();
    } finally {
      operationInProgress.current = false;
      setBusy(false);
    }
  };

  const save = async () => {
    if (operationInProgress.current || !selection.length || invalid || exceedsLimit || !parts) return;
    const resolved = resolveAdminMovementDate(date, new Date(), occurredAt.current);
    if ('error' in resolved) { setError(resolved.error); return; }
    if (preview) { toast.info('Vista de prueba: no se registran movimientos'); return; }
    occurredAt.current = resolved.date;
    operationInProgress.current = true;
    setBusy(true);
    setError('');
    try {
      const allocations = parts.length > 1 ? distributeSettlement(selection.map(({ amount }) => amount!), parts) : undefined;
      await operationsFetch('/api/admin/finanzas/pagos-hoteles', {
        method: 'POST',
        body: JSON.stringify({
          requestId: requestId.current, kind, counterpartyId: hotelId, currency, method: parts[0].method, note, occurredAt: resolved.date.toISOString(),
          receiptUrl: receipt?.url ?? '', items: selection.map((item, index) => ({ ...item, ...(allocations ? { parts: allocations[index] } : {}) })),
        }),
      });
      toast.success(selection.length === 1 ? 'Movimiento registrado' : `${selection.length} movimientos registrados`);
      await refresh();
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo confirmar el registro.');
    } finally {
      operationInProgress.current = false;
      setBusy(false);
    }
  };

  return <Dialog open onOpenChange={(open) => { if (!open && !operationInProgress.current) onClose(); }}>
    <DialogContent className="finance-detail-dialog finance-detail-dialog-hotel" showCloseButton={false}
      onOpenAutoFocus={(event) => { event.preventDefault(); heading.current?.focus(); }}
      onCloseAutoFocus={(event) => { event.preventDefault(); onCloseFocus(); }}>
      <DialogHeader className="finance-detail-header text-left">
        <DialogTitle ref={heading} tabIndex={-1}>{paymentEntryLabels[kind]}</DialogTitle>
        <DialogDescription><strong>{hotelName}</strong> · {currency}. Seleccioná las reservas a las que se aplica el movimiento.</DialogDescription>
      </DialogHeader>
      <form className="hotel-settlement-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="finance-detail-scroll hotel-settlement-body">
          <section aria-label="Reservas habilitadas" className="min-w-0 space-y-3">
            <label className="hotel-settlement-field">Buscar reservas
              <Input type="search" value={query} disabled={working || selectedOnly} placeholder="Código, excursión o pasajero…" onChange={(event) => setQuery(event.target.value)} />
            </label>
            {excursion && <label className="flex flex-wrap items-center gap-2">
              <input type="checkbox" checked={allExcursions} disabled={working || selectedOnly} onChange={(event) => setAllExcursions(event.target.checked)} />
              Ver todas las excursiones
              {!allExcursions && <span className="finance-detail-caption">Filtro: {excursion}</span>}
            </label>}
            <div className="hotel-settlement-select-all">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={allVisibleSelected} disabled={working || !visible.length} onChange={(event) => setChecked(visible, event.target.checked)} />
                Seleccionar todas las visibles
              </label>
              {(selected.size > 0 || selectedOnly) && <Button type="button" size="sm" variant="ghost" aria-pressed={selectedOnly} disabled={working}
                onClick={() => setSelectedOnly(!selectedOnly)}>{selectedOnly ? 'Volver a la lista' : 'Ver seleccionadas'}</Button>}
            </div>
            {updated && <p role="status" className="finance-detail-caption">Saldos actualizados. Volvé a seleccionar las reservas.</p>}
            {visible.length ? <ul aria-label="Reservas del movimiento" className="hotel-settlement-reservations">
              {visible.map((row) => {
                const saved = selected.get(row.reservationId);
                const amount = saved ? parseHotelSettlementAmount(saved.value) : null;
                const invalidAmount = !!saved && (amount === null || amount > saved.balance);
                const amountError = `hotel-settlement-amount-${row.reservationId}`;
                return <li key={row.reservationId} data-selected={!!saved}>
                  <label className="hotel-settlement-reservation">
                    <input type="checkbox" aria-label={`Seleccionar ${row.reservationCode}`} checked={!!saved} disabled={working}
                      onChange={(event) => setChecked([row], event.target.checked)} />
                    <span><strong>{row.reservationCode} · {row.excursion || 'Sin excursión'}</strong>
                      <span className="finance-detail-caption">{row.customer || 'Sin informar'} · {row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</span>
                    </span>
                  </label>
                  <div className="hotel-settlement-value">
                    <span className="finance-detail-caption">Pendiente: <strong>{money(pending(row))}</strong></span>
                    {saved && <>
                      <label className="hotel-settlement-field"><span className="sr-only">Importe de {row.reservationCode}</span>
                        <Input type="text" inputMode="decimal" maxLength={22} disabled={working} aria-invalid={invalidAmount}
                          aria-describedby={invalidAmount ? amountError : undefined} value={saved.value}
                          onFocus={(event) => event.target.select()}
                          onChange={(event) => {
                            const value = event.target.value;
                            setSelected((current) => new Map(current).set(row.reservationId, { ...saved, value }));
                          }} />
                      </label>
                      {invalidAmount && <span id={amountError} className="admin-balance-review">Ingresá un importe mayor a cero y hasta {money(saved.balance)}.</span>}
                    </>}
                  </div>
                </li>;
              })}
            </ul> : <p className="finance-detail-empty">No hay reservas con saldo disponible para esta selección.</p>}
          </section>
          <fieldset disabled={working} className="hotel-settlement-fields">
            <legend className="font-semibold">Datos del movimiento</legend>
            <label className="hotel-settlement-field">Fecha<AdminDatePicker aria-label="Fecha del movimiento" required max={argentinaDateKey()} value={date} onValueChange={setDate} /></label>
             <PaymentAllocationFields draft={allocation} total={total} money={money} onChange={setAllocation}
               methods={isReceipt ? ['cash', 'transfer'] : undefined} />
            <AdminFilePicker label="Comprobante" description="PDF, JPG o PNG" accept={RECEIPT_ACCEPT} maxSize={RECEIPT_MAX_SIZE}
              disabled={busy} busy={uploading} processingLabel="Subiendo comprobante…"
              successLabel={preview ? 'Seleccionado en vista de prueba, sin subir' : 'Comprobante adjunto'}
              files={receipt ? [receipt.file] : []} onFilesSelected={async ([file]) => { if (file) await attach(file); }} onRemove={() => setReceipt(undefined)} />
            <label className="hotel-settlement-field">Detalle / referencia (opcional)
              <Input maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
          </fieldset>
        </div>
        <div className="finance-detail-footer hotel-settlement-footer">
          {error && <div className="hotel-settlement-feedback">
            <p role="alert" className="finance-detail-review">{error}</p>
            <Button variant="outline" type="button" disabled={working} onClick={() => void updateBalances()}>Actualizar saldos</Button>
          </div>}
          {exceedsLimit && <p role="alert" className="hotel-settlement-feedback finance-detail-review">Seleccioná hasta {MAX_HOTEL_BATCH_SIZE} reservas por registro.</p>}
          <p className="hotel-settlement-total" aria-live="polite">
            {selected.size} {selected.size === 1 ? 'reserva seleccionada' : 'reservas seleccionadas'} · <strong>Total: {invalid ? '—' : `${money(total)} ${currency}`}</strong>
            {hiddenCount > 0 && <span className="finance-detail-caption"> · {hiddenCount} fuera de la vista</span>}
          </p>
          <Button type="button" variant="outline" disabled={working} onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={working || invalid || exceedsLimit || !selection.length || !parts}>{busy ? 'Registrando…' : isReceipt ? 'Confirmar recepción' : 'Confirmar pago'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
