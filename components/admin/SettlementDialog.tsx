'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { CaretDown, Check, CheckCircle, Paperclip, PencilSimple, Plus, UsersThree, X } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import AdminCatalogSelect from './AdminCatalogSelect';
import { HotelPaymentAlias } from './HotelAccountsList';
import PaymentAllocationFields, { paymentAllocation, singlePayment } from './PaymentAllocationFields';
import SettlementAmount, { invalidSettlementAmount, settlementValue } from './SettlementAmount';
import SettlementReservationList from './SettlementReservationList';
import SettlementSummary from './SettlementSummary';

type Row = Omit<FinanceData['obligations'][number], 'type'>;
export type SettlementTarget = {
  data: Pick<FinanceData, 'currency' | 'counterparties' | 'reservations' | 'baftravelLiquidation'>;
  rows: Row[]; initialIds: string[]; batch: boolean; excursion: string;
} & ({ kind: 'provider_payment'; clearSelection: () => void } | {
  kind: 'vendor_payment'; baseCommission: number; bonusAmount: number; bonusPercent: number; paid: number;
} | {
  kind: HotelAccountMovement; hotel: HotelAccount;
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
const revealFile = (element: HTMLDivElement | null) => element?.scrollIntoView({ block: 'end' });

export default function SettlementDialog({ target, preview, onClose, onCloseFocus, refresh }: Props) {
  const { kind, data, initialIds, excursion } = target;
  const { currency } = data;
  const provider = kind === 'provider_payment';
  const vendor = kind === 'vendor_payment';
  const receipt = kind === 'hotel_receipt';
  const offset = kind === 'offset';
  const hotel = provider || vendor ? undefined : target.hotel;
  const [batch, setBatch] = useState(target.batch);
  const [changing, setChanging] = useState(false);
  const groupsRef = useRef<HTMLUListElement>(null);
  const maximum = vendor ? 200 : provider ? MAX_PROVIDER_BATCH_SIZE : MAX_HOTEL_BATCH_SIZE;
  // The source list decides which reservations start checked, not which ones can be added.
  const initial = useMemo(() => new Set(initialIds), [initialIds]);
  const initialParties = useMemo(() => new Set(hotel ? [hotel.id] :
    target.rows.filter(row => initial.has(row.id)).map(row => row.counterpartyId)), [hotel, target.rows, initial]);
  const multipleProviders = (vendor || provider) && initialParties.size > 1;
  const [partyId, setPartyId] = useState(() => [...initialParties][0]);
  const parties = useMemo(() => {
    if (vendor) return [];
    const available = new Set(target.rows.filter(row => !excursion || row.excursion === excursion).map(row => row.counterpartyId));
    return data.counterparties.filter(item => item.kind === (provider ? 'provider' : 'hotel') && available.has(item.id))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es'));
  }, [target.rows, data, excursion, provider, vendor]);
  const party = parties.find(item => item.id === partyId);
  const rows = useMemo(() => target.rows
    .filter(row => multipleProviders ? initialParties.has(row.counterpartyId) : row.counterpartyId === partyId)
    .sort((a, b) => Number(initial.has(b.id)) - Number(initial.has(a.id))),
  [target.rows, multipleProviders, initialParties, partyId, initial]);
  const money = useMemo(() => paymentMoneyFormatter(currency), [currency]);
  const receivables = useMemo(() => offset ? hotel!.reservations.filter(row =>
    !row.provisional && canSettleHotelReservation(row, 'hotel_receipt')) : [], [offset, hotel]);
  const [selected, setSelected] = useState(() => {
    const scoped = rows.filter(row => !excursion || row.excursion === excursion);
    const checked = initial.size ? rows.filter(row => initial.has(row.id)) : scoped.length === 1 ? scoped : [];
    // A provider group may be larger than a single batch. Let the operator choose its first lot.
    return new Map((checked.length > maximum ? [] : checked).map(row => [row.id, settlementValue(paymentLimit(kind, row))]));
  });
  const [pairedId, setPairedId] = useState(() => receivables.find(row => selected.has(row.id))?.id ?? '');
  const paired = receivables.find(row => row.id === pairedId);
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
  const represented = chosen.length ? chosen : rows.filter(row => !excursion || row.excursion === excursion);
  const singleExtras = single && data.reservations.find(row => row.id === single.reservationId)?.extraNames;
  const sameExcursion = represented[0]?.excursion && represented.every(row => row.excursion === represented[0].excursion);
  const image = (batch && party?.image) || (sameExcursion ? data.reservations.find(r => r.id === represented[0].reservationId)?.image : undefined);
  const selection = chosen.map(row => ({
    reservationId: row.reservationId, counterpartyId: row.counterpartyId,
    amount: parseHotelSettlementAmount(selected.get(row.id)!) ?? 0,
    expectedBalance: offset ? Math.min(row.payable, paired?.receivable ?? 0) : paymentLimit(kind, row),
  }));
  const balance = selection.reduce((sum, row) => sum + row.expectedBalance, 0);
  const total = selection.reduce((sum, row) => sum + row.amount, 0);
  const invalid = selection.some(row => invalidSettlementAmount(row.amount, row.expectedBalance));
  const repeated = new Set(chosen.map(row => row.id)).size !== selection.length;
  const parts = paymentAllocation(allocation, invalid ? 0 : total);
  const valid = selection.length > 0 && selection.length <= maximum && !repeated && !invalid && !!parts;
  const groups = new Map<string, { name: string; amount: number }>();
  chosen.forEach(({ counterpartyId, name }, index) => {
    groups.set(counterpartyId, { name, amount: (groups.get(counterpartyId)?.amount ?? 0) + selection[index].amount });
  });
  const name = multipleProviders ? vendor ? `${groups.size} ${groups.size === 1 ? 'vendedor' : 'vendedores'}` : `${groups.size} ${groups.size === 1 ? 'proveedor seleccionado' : 'proveedores seleccionados'}`
    : party?.name || rows[0]?.name || hotel?.name || 'Seleccioná las reservas';
  const title = multipleProviders ? vendor ? 'Pago a vendedores' : 'Pago a proveedores' : batch && receipt ? 'Cobro a hotel' : paymentEntryLabels[kind];
  const action = offset ? 'Confirmar compensación' : chosen.length > 1
    ? `Registrar ${chosen.length} ${receipt ? 'cobros' : 'pagos'}` : receipt ? 'Registrar cobro' : 'Registrar pago';
  const dateField = <label className="hotel-settlement-field">{batch ? receipt ? 'Fecha de cobro' : 'Fecha de pago' : 'Fecha'}
    <AdminDatePicker aria-label="Fecha del movimiento" required max={argentinaDateKey()} value={date} onValueChange={setDate} />
  </label>;

  function changeParty(id: string) {
    if (lock.current || !id || id === partyId) return;
    setPartyId(id);
    setChanging(false);
    setSelected(new Map());
    setAllocation(singlePayment(receipt ? 'cash' : 'transfer'));
    setAttachment(undefined);
    setShowFile(false);
    setShowNote(false);
    setNote('');
    setError('');
  }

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
      const path = vendor ? '/api/admin/referidos/payout' : offset ? '/api/admin/finanzas' : `/api/admin/finanzas/pagos-${provider ? 'proveedores' : 'hoteles'}`;
      const body = offset ? { ...common, kind, ...selection[0], method: 'credit_balance',
        pairedReservationId: pairedId === single?.id ? '' : paired?.reservationId }
        : { ...common, method: parts[0].method, items, ...(hotel && { kind, counterpartyId: partyId }) };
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

  const controls = <>
    {offset ? <div className="settlement-controls"><p>Compensación sin movimiento de dinero.</p>{dateField}</div>
      : <PaymentAllocationFields draft={allocation} total={invalid ? 0 : total} money={money} onChange={setAllocation}
          receipt={receipt} methods={receipt ? ['cash', 'transfer'] : undefined} dateField={dateField} />}
    <div className="settlement-extras">
      <button type="button" aria-expanded={showFile} onClick={() => setShowFile(!showFile)}>
        <Paperclip size={17} />{attachment ? 'Comprobante adjunto' : 'Adjuntar comprobante'}
      </button>
      <button type="button" aria-expanded={showNote} onClick={() => setShowNote(!showNote)}>
        <Plus size={17} />{note ? 'Editar nota' : 'Agregar nota'}
      </button>
    </div>
    {showFile && <div className="settlement-reveal" ref={revealFile}>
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
  </>;

  return <Dialog open onOpenChange={open => { if (!open && !lock.current) onClose(); }}>
    <DialogContent className={`settlement-dialog${batch ? ' settlement-batch' : ''}`} showCloseButton={false}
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
              {multipleProviders ? <span className="settlement-avatar"><UsersThree size={26} aria-hidden="true" /></span>
                : <Avatar key={image} image={image} name={name} />}
              <div>
                <h3>{name}</h3>
                {!batch && (single ? <>
                  <p>Reserva #{single.reservationCode}{single.customer && ` · ${single.customer}`}</p>
                  <p>{[single.excursion, single.people > 0 && `${single.people} ${single.people === 1 ? 'pasajero' : 'pasajeros'}`, departure(single)].filter(Boolean).join(' · ')}</p>
                  {single.services?.length ? <p>Servicios: {single.services.map(s => s.label).join(' · ')}</p> :
                    !!singleExtras?.length && <p>Adicionales: {singleExtras.join(' · ')}</p>}
                </> : <p>Elegí las reservas del movimiento</p>)}
                {kind === 'hotel_payment' && party?.paymentAlias && <div className="finance-detail-alias">
                  <span>Alias</span><HotelPaymentAlias alias={party.paymentAlias} hotelName={name} />
                </div>}
              </div>
              {!batch && !offset && rows.length > 1 && <button type="button" aria-label="Editar selección de reservas"
                onClick={() => { setBatch(true); heading.current?.focus(); }}><PencilSimple size={18} /></button>}
              {batch && multipleProviders && groups.size > 0 && <button type="button" className="batch-change"
                onClick={() => groupsRef.current?.focus()}>Ver detalle <CaretDown size={16} /></button>}
              {batch && !multipleProviders && parties.length > 1 && <button type="button" className="batch-change"
                aria-expanded={changing} onClick={() => setChanging(!changing)}>Cambiar <CaretDown size={16} /></button>}
              {changing && <AdminCatalogSelect label={provider ? 'Cambiar proveedor' : 'Cambiar hotel'} value={partyId}
                options={parties.map(item => ({ value: item.id, label: item.name }))} onValueChange={changeParty} disabled={working} />}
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
            {batch ? <div className="batch-panels">
              <SettlementReservationList key={partyId} rows={rows} kind={kind} excursion={excursion} selected={selected}
                reservations={data.baftravelLiquidation.reservations}
                setSelected={setSelected} money={money} currency={currency} maximum={maximum} multipleProviders={multipleProviders} />
              <SettlementSummary key={`summary:${partyId}`} vendor={vendor} receipt={receipt} count={selection.length} currency={currency}
                total={invalid ? null : total} balance={balance} money={money} groups={multipleProviders ? groups : undefined} groupsRef={groupsRef}>
                {controls}
              </SettlementSummary>
            </div> : <>
              {vendor && <dl className="vendor-payment-detail">
                <div className="settlement-between"><dt>Comisión habitual</dt><dd>{money(target.baseCommission)}</dd></div>
                {!!target.bonusPercent && <div className="settlement-between"><dt>Plus BAFT · {target.bonusPercent.toLocaleString('es-AR')}%</dt><dd>{money(target.bonusAmount)}</dd></div>}
                {!!target.paid && <div className="settlement-between"><dt>Ya pagado</dt><dd>{money(target.paid)}</dd></div>}
              </dl>}
              {provider && single && single.providerCost != null && <p className="settlement-caption">
                Costo: {money(single.providerCost)} · Pagado: {money(single.providerPaid ?? 0)}
              </p>}
              <SettlementAmount currency={currency} money={money} total={total}
                balance={balance} value={single ? selected.get(single.id) ?? '' : ''} offset={offset} receipt={receipt}
                invalid={invalid && balance > 0}
                change={value => { if (single) setSelected(new Map([[single.id, value]])); }}
                reset={() => { if (single) setSelected(new Map([[single.id, settlementValue(balance)]])); }} />
              {controls}
            </>}
          </fieldset>
        </div>
        <footer className="settlement-footer">
          {error && <div role="alert">{error} <button type="button" disabled={working} className="settlement-link"
            onClick={() => { onClose(); void refresh(); }}>Actualizar saldos</button></div>}
          {repeated && <p role="alert">Hay un saldo seleccionado más de una vez en este lote.</p>}
          {batch && <div className="batch-mobile-total">Total <strong>{invalid ? '—' : money(total)} {currency}</strong></div>}
          <Button type="button" variant={batch ? 'ghost' : 'outline'} disabled={working} onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={working || !valid}>{batch ? <Check size={19} weight="bold" /> : <CheckCircle size={18} />}{busy ? 'Registrando…' : action}</Button>
        </footer>
      </form>
    </DialogContent>
  </Dialog>;
}
