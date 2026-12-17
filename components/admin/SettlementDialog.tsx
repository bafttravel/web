'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { Check, CheckCircle, Paperclip, PencilSimple, Plus, X } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { adminDateLabel, argentinaDateKey, resolveAdminMovementDate } from '@/lib/admin/dates';
import { RECEIPT_ACCEPT, RECEIPT_MAX_SIZE } from '@/lib/admin/files';
import { paymentEntryLabels, paymentLimit, paymentMoneyFormatter } from '@/lib/admin/payments';
import { operationsFetch, uploadFinanceReceipt } from '@/lib/operations/client';
import type { FinanceData } from '@/lib/operations/payment-list';
import { canSettleHotelReservation, MAX_HOTEL_BATCH_SIZE, parseHotelSettlementAmount, type HotelAccount, type HotelAccountMovement } from '@/lib/operations/hotel-accounts';
import { MAX_PROVIDER_BATCH_SIZE } from '@/lib/operations/provider-payments';
import { distributeSettlement } from '@/lib/operations/payment-allocation';
import AdminDatePicker from './AdminDatePicker';
import AdminFilePicker from './AdminFilePicker';
import AdminCatalogSelect, { normalizeCatalogSearch } from './AdminCatalogSelect';
import { HotelPaymentAlias } from './HotelAccountsList';
import PaymentAllocationFields, { paymentAllocation, singlePayment } from './PaymentAllocationFields';
import SettlementAmount, { SettlementInput, settlementValue } from './SettlementAmount';

type Row = FinanceData['obligations'][number];
export type SettlementTarget = {
  data: FinanceData; rows: Row[]; initialIds: string[];
} & ({ kind: 'provider_payment'; clearSelection: () => void } | {
  kind: HotelAccountMovement; hotel: HotelAccount; excursion: string;
});

type Props = {
  target: SettlementTarget; preview: boolean; onClose: () => void; onCloseFocus: () => void; refresh: () => Promise<void>;
};

function Avatar({ name, image }: { name: string; image?: string }) {
  const [failed, setFailed] = useState(false);
  return <span className="settlement-avatar" aria-hidden="true">
    {image && !failed ? <Image src={image} width={52} height={52} unoptimized alt="" onError={() => setFailed(true)} />
      : name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()}
  </span>;
}

function ReceiptPreview({ file }: { file: File }) {
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (link.current) link.current.href = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <a className="settlement-link" ref={link} target="_blank" rel="noopener noreferrer">Ver comprobante</a>;
}

const departure = (row: Row) => row.date && row.date !== 'sin-fecha' ? adminDateLabel(row.date) : 'A coordinar';
const option = (row: Row) => ({ value: row.id, label: [row.reservationCode, row.customer, row.excursion].filter(Boolean).join(' — ') });

export default function SettlementDialog({ target, preview, onClose, onCloseFocus, refresh }: Props) {
  const { kind, rows, data, initialIds } = target;
  const { currency } = data;
  const provider = kind === 'provider_payment';
  const receipt = kind === 'hotel_receipt';
  const offset = kind === 'offset';
  const hotel = provider ? undefined : target.hotel;
  const excursion = provider ? '' : target.excursion;
  const money = useMemo(() => paymentMoneyFormatter(currency), [currency]);
  const receivables = useMemo(() => offset ? hotel!.reservations.filter(row =>
    !row.provisional && canSettleHotelReservation(row, 'hotel_receipt')) : [], [offset, hotel]);
  const [selected, setSelected] = useState(() => {
    const scoped = rows.filter(row => !excursion || row.excursion === excursion);
    const initial = initialIds.length ? rows.filter(row => initialIds.includes(row.id)) : scoped.length === 1 ? scoped : [];
    return new Map(initial.map(row => [row.id, settlementValue(paymentLimit(kind, row))]));
  });
  const [pairedId, setPairedId] = useState(() => receivables.find(row => selected.has(row.id))?.id ?? '');
  const paired = receivables.find(row => row.id === pairedId);
  const [editing, setEditing] = useState(selected.size === 0);
  const [date, setDate] = useState(argentinaDateKey);
  const [allocation, setAllocation] = useState(() => singlePayment(receipt ? 'cash' : 'transfer'));
  const [note, setNote] = useState('');
  const [showNote, setShowNote] = useState(false);
  const [showFile, setShowFile] = useState(false);
  const [attachment, setAttachment] = useState<{ file: File; url: string }>();
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const occurredAt = useRef<Date | undefined>(undefined);
  const lock = useRef(false);
  const working = busy || uploading;
  const chosen = rows.filter(row => selected.has(row.id));
  const single = chosen.length === 1 ? chosen[0] : undefined;
  const image = single && data.reservations.find(r => r.id === single.reservationId)?.image;
  const selection = chosen.map(row => ({
    reservationId: row.reservationId, counterpartyId: row.counterpartyId,
    amount: parseHotelSettlementAmount(selected.get(row.id)!) ?? 0,
    expectedBalance: offset ? Math.min(row.payable, paired?.receivable ?? 0) : paymentLimit(kind, row),
  }));
  const balance = selection.reduce((sum, row) => sum + row.expectedBalance, 0);
  const total = selection.reduce((sum, row) => sum + row.amount, 0);
  const maximum = provider ? MAX_PROVIDER_BATCH_SIZE : MAX_HOTEL_BATCH_SIZE;
  const invalid = selection.some(row => !row.amount || row.amount > row.expectedBalance || row.amount > 999999999999);
  const parts = paymentAllocation(allocation, total);
  const valid = selection.length > 0 && selection.length <= maximum && !invalid && !!parts;
  const groups = new Map<string, { name: string; amount: number }>();
  chosen.forEach(({ counterpartyId, name }, index) => {
    groups.set(counterpartyId, { name, amount: (groups.get(counterpartyId)?.amount ?? 0) + selection[index].amount });
  });
  const name = hotel?.name ?? (groups.size > 1 ? `${groups.size} proveedores` : chosen[0]?.name ?? 'Seleccioná las reservas');
  const title = provider && initialIds.length > 1 ? 'Registrar pagos seleccionados' : paymentEntryLabels[kind];
  const action = offset ? 'Confirmar compensación' : chosen.length > 1
    ? `Registrar ${chosen.length} ${receipt ? 'cobros' : 'pagos'}` : receipt ? 'Registrar cobro' : 'Registrar pago';
  const dateField = <label className="hotel-settlement-field">Fecha
    <AdminDatePicker aria-label="Fecha del movimiento" required max={argentinaDateKey()} value={date} onValueChange={setDate} />
  </label>;

  function selectOffset(id: string, otherId: string) {
    const row = rows.find(item => item.id === id);
    const other = receivables.find(item => item.id === otherId);
    setPairedId(other?.id ?? '');
    setSelected(row ? new Map([[row.id, settlementValue(Math.min(row.payable, other?.receivable ?? 0))]]) : new Map());
  }

  async function attach(file: File) {
    if (lock.current) return;
    lock.current = true;
    setProgress(0);
    setUploading(true);
    try {
      setAttachment({ file, url: preview ? '' : await uploadFinanceReceipt(file, setProgress) });
    } finally {
      lock.current = false;
      setUploading(false);
    }
  }

  async function save() {
    if (lock.current || !valid || !parts) return;
    const resolved = resolveAdminMovementDate(date, new Date(), occurredAt.current);
    if ('error' in resolved) { setError(resolved.error); return; }
    if (preview) { toast.info('Vista de prueba: no se registran movimientos'); return; }
    occurredAt.current = resolved.date;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const common = { requestId, currency, note, receiptUrl: attachment?.url ?? '', occurredAt: resolved.date.toISOString() };
      const allocations = parts.length > 1 ? distributeSettlement(selection.map(row => row.amount), parts) : undefined;
      const items = selection.map((item, index) => ({ ...item, parts: allocations?.[index] }));
      const path = offset ? '/api/admin/finanzas' : `/api/admin/finanzas/pagos-${provider ? 'proveedores' : 'hoteles'}`;
      const body = offset ? { ...common, kind, ...selection[0], method: 'credit_balance',
        pairedReservationId: pairedId === single?.id ? '' : paired?.reservationId }
        : { ...common, method: parts[0].method, items, ...(!provider && { kind, counterpartyId: hotel!.id }) };
      await operationsFetch(path, { method: 'POST', body: JSON.stringify(body) });
      toast.success(selection.length === 1 ? 'Movimiento registrado' : `${selection.length} movimientos registrados`);
      if (provider) target.clearSelection();
      await refresh();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo confirmar el registro.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !lock.current) onClose(); }}>
    <DialogContent className="settlement-dialog" showCloseButton={false}
      onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}
      onCloseAutoFocus={event => { event.preventDefault(); onCloseFocus(); }}>
      <DialogHeader className="settlement-header">
        <DialogTitle ref={heading} tabIndex={-1}>{title}</DialogTitle>
        <DialogDescription className="sr-only">{name} · {currency}. Revisá los datos antes de registrar el movimiento.</DialogDescription>
        <button type="button" aria-label="Cerrar" disabled={working} onClick={onClose}><X size={19} /></button>
      </DialogHeader>
      <form className="hotel-settlement-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="settlement-scroll">
          <fieldset disabled={working} className="settlement-body">
            <div className="settlement-card">
              <Avatar key={image} image={image} name={name} />
              <div>
                <h3>{name}</h3>
                {single ? <>
                  <p>Reserva #{single.reservationCode}{single.customer && ` · ${single.customer}`}</p>
                  <p>{[single.excursion, single.people > 0 && `${single.people} ${single.people === 1 ? 'pasajero' : 'pasajeros'}`, departure(single)].filter(Boolean).join(' · ')}</p>
                </> : <p>{chosen.length ? `${chosen.length} reservas seleccionadas` : 'Elegí las reservas del movimiento'}</p>}
                {kind === 'hotel_payment' && hotel?.paymentAlias && <div className="finance-detail-alias">
                  <span>Alias</span><HotelPaymentAlias alias={hotel.paymentAlias} hotelName={name} />
                </div>}
              </div>
              {!offset && rows.length > 1 && <button type="button" aria-label="Editar selección de reservas" aria-expanded={editing}
                disabled={!selected.size && editing} onClick={() => setEditing(!editing)}>{editing ? <Check size={18} /> : <PencilSimple size={18} />}</button>}
            </div>
            {offset && <>
              <label className="hotel-settlement-field">Reserva con saldo a pagar por BAFT
                <AdminCatalogSelect label="Reserva del movimiento" required value={single?.id ?? ''} options={rows.map(option)}
                  onValueChange={id => selectOffset(id, id)} />
              </label>
              <label className="hotel-settlement-field">Reserva cuyo dinero debe entregar el hotel
                <AdminCatalogSelect label="Reserva a compensar" required disabled={!single} value={pairedId}
                  options={receivables.map(row => row.id === single?.id ? { ...option(row), label: `La misma reserva · ${row.reservationCode}` } : option(row))}
                  onValueChange={id => selectOffset(single?.id ?? '', id)} />
              </label>
            </>}
            {!offset && editing && <ReservationPicker rows={rows} kind={kind} excursion={excursion} selected={selected}
              setSelected={setSelected} money={money} total={invalid ? null : total} currency={currency} />}
            {provider && chosen.length > 1 && <ul className="settlement-groups" aria-label="Subtotales por proveedor">
              {[...groups].map(([id, group]) => <li key={id} className="settlement-between">
                <h4>{group.name}</h4><strong>{invalid ? '—' : money(group.amount)}</strong>
              </li>)}
            </ul>}
            {provider && single && single.providerCost != null && <p className="settlement-caption">
              Costo: {money(single.providerCost)} · Pagado: {money(single.providerPaid ?? 0)}
            </p>}
            {(!editing || offset) && <SettlementAmount currency={currency} money={money} total={total}
              balance={balance} value={single ? selected.get(single.id) : offset ? '' : undefined} offset={offset} receipt={receipt}
              invalid={invalid && balance > 0} edit={() => setEditing(true)}
              change={value => { if (single) setSelected(new Map([[single.id, value]])); }}
              reset={() => setSelected(new Map(chosen.map((row, index) => [row.id, settlementValue(selection[index].expectedBalance)])))} />}
            {offset ? <div className="settlement-controls"><p>Compensación sin movimiento de dinero.</p>{dateField}</div>
              : <PaymentAllocationFields draft={allocation} total={total} money={money} onChange={setAllocation}
                  methods={receipt ? ['cash', 'transfer'] : undefined} dateField={dateField} />}
            <div className="settlement-extras">
              <button type="button" aria-expanded={showFile} onClick={() => setShowFile(!showFile)}>
                <Paperclip size={17} />{attachment ? 'Comprobante adjunto' : 'Adjuntar comprobante'}
              </button>
              <button type="button" aria-expanded={showNote} onClick={() => setShowNote(!showNote)}>
                <Plus size={17} />{note ? 'Editar nota' : 'Agregar nota'}
              </button>
            </div>
            {showFile && <div className="settlement-reveal">
              <AdminFilePicker label="Comprobante" description="PDF, JPG o PNG" accept={RECEIPT_ACCEPT} maxSize={RECEIPT_MAX_SIZE}
                disabled={busy} busy={uploading} processingLabel={progress === 100 ? 'Verificando comprobante…' : `Subiendo comprobante… ${progress} %`}
                successLabel={preview ? 'Seleccionado en vista de prueba, sin subir' : 'Comprobante adjunto'}
                files={attachment ? [attachment.file] : []} onFilesSelected={async ([file]) => { if (file) await attach(file); }}
                onRemove={() => setAttachment(undefined)} />
              {attachment && <ReceiptPreview file={attachment.file} />}
            </div>}
            {showNote && <label className="hotel-settlement-field settlement-reveal">Nota
              <textarea autoFocus rows={2} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} />
            </label>}
          </fieldset>
        </div>
        <footer className="settlement-footer">
          {error && <div role="alert">{error} <button type="button" disabled={working} className="settlement-link"
            onClick={() => { onClose(); void refresh(); }}>Actualizar saldos</button></div>}
          {selection.length > maximum && <p role="alert">Seleccioná hasta {maximum} reservas por registro.</p>}
          <Button type="button" variant="outline" disabled={working} onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={working || !valid}><CheckCircle size={18} />{busy ? 'Registrando…' : action}</Button>
        </footer>
      </form>
    </DialogContent>
  </Dialog>;
}

function ReservationPicker({ rows, kind, excursion, selected, setSelected, money, total, currency }: {
  rows: Row[]; kind: SettlementTarget['kind']; excursion: string; selected: Map<string, string>;
  setSelected: (selection: Map<string, string>) => void; money: (amount: number) => string; total: number | null; currency: string;
}) {
  const [allExcursions, setAllExcursions] = useState(!excursion);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [query, setQuery] = useState('');
  const search = normalizeCatalogSearch(query);
  const visible = rows.filter(row => {
    if (selectedOnly) return selected.has(row.id);
    if (!allExcursions && row.excursion !== excursion) return false;
    return !search || search.split(' ').every(term =>
      normalizeCatalogSearch(`${row.reservationCode} ${row.name} ${row.excursion} ${row.customer} ${departure(row)}`).includes(term));
  });
  const allVisibleSelected = visible.length > 0 && visible.every(row => selected.has(row.id));
  const hiddenCount = selected.size - visible.filter(row => selected.has(row.id)).length;
  function setChecked(items: Row[], checked: boolean) {
    const next = new Map(selected);
    for (const row of items) {
      if (!checked) next.delete(row.id);
      else if (!next.has(row.id)) next.set(row.id, settlementValue(paymentLimit(kind, row)));
    }
    setSelected(next);
  }
  return <section aria-label="Reservas habilitadas" className="settlement-reveal min-w-0 space-y-3">
    <label className="hotel-settlement-field">Buscar reservas
      <Input type="search" value={query} disabled={selectedOnly} placeholder="Código, excursión o pasajero…"
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} onChange={event => setQuery(event.target.value)} />
    </label>
    {excursion && <label className="flex flex-wrap items-center gap-2">
      <input type="checkbox" checked={allExcursions} disabled={selectedOnly} onChange={event => setAllExcursions(event.target.checked)} />
      Ver todas las excursiones
      {!allExcursions && <span className="finance-detail-caption">Filtro: {excursion}</span>}
    </label>}
    <div className="hotel-settlement-select-all">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={allVisibleSelected} disabled={!visible.length} onChange={event => setChecked(visible, event.target.checked)} />
        Seleccionar todas las visibles
      </label>
      {(selected.size > 0 || selectedOnly) && <Button type="button" size="sm" variant="ghost" aria-pressed={selectedOnly}
        onClick={() => setSelectedOnly(!selectedOnly)}>{selectedOnly ? 'Volver a la lista' : 'Ver seleccionadas'}</Button>}
    </div>
    {visible.length ? <ul aria-label="Reservas del movimiento" className="hotel-settlement-reservations">
      {visible.map(row => {
        const saved = selected.get(row.id);
        const balance = paymentLimit(kind, row);
        const amount = parseHotelSettlementAmount(saved ?? '');
        const invalid = saved !== undefined && (!amount || amount > balance);
        const hint = `settlement-amount-${row.id}`;
        return <li key={row.id} data-selected={saved !== undefined}>
          <label className="hotel-settlement-reservation">
            <input type="checkbox" aria-label={`Seleccionar ${row.reservationCode}`} checked={saved !== undefined}
              onChange={event => setChecked([row], event.target.checked)} />
            <span><strong>{row.reservationCode} · {row.excursion || 'Sin excursión'}</strong>
              <span className="finance-detail-caption">{[kind === 'provider_payment' && row.name, row.customer, departure(row)].filter(Boolean).join(' · ')}</span>
            </span>
          </label>
          <div className="hotel-settlement-value">
            <span className="finance-detail-caption">Pendiente: <strong>{money(balance)}</strong></span>
            {saved !== undefined && <>
              <SettlementInput label={`Importe de ${row.reservationCode}`} value={saved} invalid={invalid} hint={invalid ? hint : undefined}
                change={value => setSelected(new Map(selected).set(row.id, value))} />
              {invalid ? <span id={hint} className="admin-balance-review">Ingresá un importe mayor a cero y hasta {money(balance)}.</span>
                : amount && amount < balance ? <span className="finance-detail-caption">Restante: {money(balance - amount)}</span> : null}
            </>}
          </div>
        </li>;
      })}
    </ul> : <p className="finance-detail-empty">No hay reservas con saldo disponible para esta selección.</p>}
    <p className="hotel-settlement-total" aria-live="polite">
      {selected.size} {selected.size === 1 ? 'reserva seleccionada' : 'reservas seleccionadas'} · <strong>Total: {total === null ? '—' : `${money(total)} ${currency}`}</strong>
      {hiddenCount > 0 && <span className="finance-detail-caption"> · {hiddenCount} fuera de la vista</span>}
    </p>
  </section>;
}
