'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, CalendarDays, ChevronDown, PencilLine, ReceiptText, UserRound, UsersRound, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { adminDateLabel, adminDateTimeOrDateLabel as dateTimeLabel } from '@/lib/admin/dates';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { currencyCode } from '@/lib/operations/currency';
import { fractionDigitsForCents } from '@/lib/utils/currency';
import { paymentMethodLabel } from '@/lib/operations/labels';
import type { FinanceDetailTarget, FinanceReservationDetail } from '@/lib/operations/finance-detail';
import { hotelAccountStatusLabels } from '@/lib/operations/hotel-accounts';
import HotelAccountDetail, { type HotelAccountDetailProps, type HotelAccountListFilter } from './HotelAccountDetail';
import { HotelPaymentAlias } from './HotelAccountsList';
import FinanceCorrectionForm, { type FinanceEditTarget } from './FinanceCorrectionForm';
import ReservationSettlement from './ReservationSettlement';
import type { StartMovement } from './SettlementActions';

export type FinanceDetailLoader = (target: FinanceDetailTarget, signal: AbortSignal) => Promise<FinanceReservationDetail>;

function amountLabel(amount: number | null, currency: string) {
  const code = currencyCode(currency);
  if (!code || amount === null || !Number.isSafeInteger(amount)) return 'Por revisar';
  return `${(amount / 100).toLocaleString('es-AR', fractionDigitsForCents(amount))} ${code}`;
}

function DetailFields({ fields }: { fields: Array<[string, ReactNode]> }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
    {fields.map(([label, value]) => <div key={label} className="min-w-0">
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold text-slate-900 [overflow-wrap:anywhere]">{value}</dd>
    </div>)}
  </dl>;
}

type Movement = FinanceReservationDetail['passengerMovements'][number] | FinanceReservationDetail['movements'][number];
type ProviderDetailActions = { paymentIds: ReadonlySet<string>; busy: boolean; reversePayment: (id: string) => void };

function DetailSection({ label, count, open, focus, children }: { label: string; count?: number; open?: boolean; focus?: boolean; children: ReactNode }) {
  const summary = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    summary.current?.focus({ preventScroll: true });
    summary.current?.scrollIntoView({ block: 'start' });
  }, [focus]);
  return <section aria-label={label} className="finance-detail-section">
    <details open={open}>
      <summary ref={summary}><span>{label}</span>{count !== undefined && <small>{count}</small>}<ChevronDown size={16} aria-hidden="true" /></summary>
      <div className="finance-detail-section-content">{children}</div>
    </details>
  </section>;
}

function MovementContent({ movement }: { movement: Movement }) {
  let subtitle: string | null;
  if ('collector' in movement) {
    const collectorLabel = movement.type === 'refund'
      ? (movement.accredited ? 'Reintegró' : 'Reintegro a cargo de')
      : (movement.accredited ? 'Recibió' : 'Cobrador');
    subtitle = movement.collector && `${collectorLabel}: ${movement.collector}`;
  } else {
    subtitle = movement.counterparty;
  }
  const status = 'status' in movement ? movement.status : movement.reversal ? (movement.reversal.correction ? 'Corregido' : 'Anulado') : 'Registrado';
  const amount = 'type' in movement && (movement.type === 'refund' || movement.type === 'discount') ? -Math.abs(movement.amount) : movement.amount;
  return <>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h4 className="text-sm font-semibold text-slate-900">{movement.title}</h4>
      <strong className="text-sm tabular-nums text-slate-900">{amountLabel(amount, movement.currency)}</strong>
    </div>
    <p className="text-sm text-slate-700">{[subtitle, movement.method ? paymentMethodLabel(movement.method) : 'Medio sin informar', status].filter(Boolean).join(' · ')}</p>
    {'vendorTerms' in movement && movement.vendorTerms && <p className="finance-detail-caption">
      Comisión habitual: {amountLabel(movement.vendorTerms.baseCommission, movement.currency)} · Plus BAFT ({movement.vendorTerms.bonusPercent.toLocaleString('es-AR')}%): {amountLabel(movement.vendorTerms.bonusAmount, movement.currency)}
    </p>}
    <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">
      Movimiento: {dateTimeLabel(movement.occurredAt)} · Carga: {dateTimeLabel(movement.createdAt)} · {movement.recordedBy || 'Usuario sin informar'}
    </p>
    {movement.note && <p className="whitespace-pre-wrap text-sm text-slate-700 [overflow-wrap:anywhere]">{movement.note}</p>}
    {'reference' in movement && movement.reference && <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">Referencia: {movement.reference}</p>}
    {'correctionReason' in movement && movement.correctionReason && <p className="text-xs text-slate-700 [overflow-wrap:anywhere]">Motivo de corrección: {movement.correctionReason}</p>}
    {'correctsPaymentId' in movement && movement.correctsPaymentId && <p className="text-xs text-slate-600">Reemplaza un movimiento anterior.</p>}
    {'correction' in movement && movement.correction && <p className="finance-detail-caption">Reemplaza un movimiento anterior.</p>}
    {'offsetSide' in movement && movement.offsetSide && <p className="text-xs text-slate-700">
      {movement.offsetSide === 'payable' ? 'Compensación aplicada al saldo por pagar' : 'Compensación aplicada al saldo por recibir'}
    </p>}
    {'pairedReservationCode' in movement && movement.pairedReservationCode && <p className="text-sm text-slate-700 [overflow-wrap:anywhere]">
      Reserva vinculada: <strong>{movement.pairedReservationCode}</strong>
    </p>}
    {'reversal' in movement && movement.reversal && <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-900 [overflow-wrap:anywhere]">
      <p><strong>{movement.reversal.correction ? 'Motivo de corrección:' : 'Motivo de anulación:'}</strong> {movement.reversal.note || 'Sin informar'}</p>
      <p className="text-xs">Movimiento: {dateTimeLabel(movement.reversal.occurredAt)} · Carga: {dateTimeLabel(movement.reversal.createdAt)} · {movement.reversal.recordedBy || 'Usuario sin informar'}</p>
    </div>}
    {movement.receiptUrl && <a className="inline-block text-sm font-medium text-blue-800 underline underline-offset-2" href={movement.receiptUrl} target="_blank" rel="noopener noreferrer">Ver comprobante</a>}
  </>;
}

type SettlementHandlers = { start: StartMovement; reverseVendor: (id: string) => void };

function FinanceDetailBody({ detail, movementId, passengerOpen, providerDetail, onEdit, start, reverseVendor }: SettlementHandlers & {
  detail: FinanceReservationDetail; movementId?: string; passengerOpen: boolean;
  providerDetail?: ProviderDetailActions; onEdit: (target: FinanceEditTarget) => void;
}) {
  const { reservation, sale, hotel } = detail;
  const selected = useRef<HTMLLIElement>(null);
  const originals = new Set(detail.movements.map(({ id }) => id));
  const movements = detail.movements.filter((entry) => entry.id === movementId || !entry.reversalOf || !originals.has(entry.reversalOf));
  const hasSelectedMovement = movementId && movements.some(({ id }) => id === movementId);
  const amount = (value: number | null) => amountLabel(value, reservation?.currency ?? '');
  return <div className="min-w-0 space-y-3">
    {detail.archived && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
      Reserva archivada. Eliminada el {dateTimeLabel(detail.archived.deletedAt)}{detail.archived.deletedBy ? ` por ${detail.archived.deletedBy}` : ''}. Se muestra la información conservada en el archivo.
    </p>}
    {!reservation && !detail.archived && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">No hay una reserva disponible para este movimiento.</p>}
    <div className="finance-detail-reservation">
      {reservation && <>
        <span><UserRound aria-hidden="true" />{reservation.customer}</span>
        {reservation.people != null && <span><UsersRound aria-hidden="true" />{reservation.people} {reservation.people === 1 ? 'pasajero' : 'pasajeros'}</span>}
        <span><CalendarDays aria-hidden="true" />{reservation.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(reservation.date)}</span>
        <span className="finance-detail-currency">{reservation.status || 'Por revisar'}</span>
        {reservation.currency && <span className="finance-detail-currency">{reservation.currency}</span>}
      </>}
      {hasSelectedMovement && <button type="button" className="finance-detail-link" onClick={() => {
        const group = selected.current?.closest('details');
        if (group) group.open = true;
        selected.current?.focus({ preventScroll: true });
        selected.current?.scrollIntoView({ block: 'nearest' });
      }}>Ir al movimiento seleccionado</button>}
    </div>
    {reservation && !detail.archived && <ReservationSettlement detail={detail} amount={amount} start={start}
      editHotel={hotel?.commissionEditable ? () => onEdit({ kind: 'commission', hotel }) : undefined} />}
    {detail.archived && detail.referral && <DetailSection label="Comisión de vendedor">
      <DetailFields fields={[
        ['Vendedor', detail.referral.name], ['Comisión archivada', amountLabel(detail.referral.amount, detail.referral.currency)],
        ['Estado de pago', detail.referral.status],
      ]} />
    </DetailSection>}
    {(reservation || detail.passengerMovements.length > 0) && <DetailSection label="Cobros del pasajero"
      count={detail.passengerMovements.length} open={passengerOpen} focus={passengerOpen}>
      {sale && <div className="rounded-xl bg-slate-50 p-3">
        <DetailFields fields={[
          [sale.refunded ? 'Total antes de reintegros' : 'Total de la reserva', amount(sale.billedTotal)],
          ['Cobrado neto', amount(sale.totalPaid)],
          [sale.balance !== null && sale.balance < 0 ? 'Saldo a favor' : 'Saldo pendiente', amount(sale.balance === null ? null : Math.abs(sale.balance))],
        ]} />
        {sale.pendingAmount > 0 && <p className="mt-2 text-xs text-slate-700">Cobros sin acreditar: {amount(sale.pendingAmount)}.</p>}
        {sale.paidViaReservaFallback && <p className="mt-2 text-xs text-slate-700">Cobro acreditado según la constancia de la reserva.</p>}
      </div>}
      {detail.passengerMovements.length ? <ul className="space-y-2">
        {detail.passengerMovements.map((movement) => <li key={movement.id} className="finance-detail-record">
          <MovementContent movement={movement} />
          {movement.editable && <div><Button type="button" size="sm" variant="outline"
            onClick={() => onEdit({ kind: 'passenger', movement })}><PencilLine aria-hidden="true" />Editar movimiento</Button></div>}
        </li>)}
      </ul> : <p className="text-sm text-slate-600">No hay movimientos del pasajero registrados.</p>}
    </DetailSection>}
    {movements.length > 0 && <DetailSection label={movements.some(item => item.kind === 'vendor_payment') ? 'Movimientos de hoteles, proveedores y vendedores' : 'Movimientos de hoteles y proveedores'} count={movements.length} open={!!movementId || !!providerDetail}>
      <ul className="space-y-2">{movements.map((movement) => {
        const highlighted = movement.id === movementId;
        return <li key={movement.id} ref={highlighted ? selected : undefined} tabIndex={highlighted ? -1 : undefined} aria-current={highlighted || undefined}
          className={`space-y-1 rounded-xl border p-3 ${highlighted ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`}>
          {highlighted && <p className="text-xs font-semibold text-blue-900">Movimiento seleccionado</p>}
          <MovementContent movement={movement} />
          <div className="finance-detail-record-actions">
            {movement.editable && <Button type="button" size="sm" variant="outline" disabled={providerDetail?.busy}
              onClick={() => onEdit({ kind: 'ledger', movement })}><PencilLine aria-hidden="true" />Editar movimiento</Button>}
            {providerDetail?.paymentIds.has(movement.id) && !movement.reversal && !detail.archived &&
              <Button size="sm" variant="ghost" disabled={providerDetail.busy} onClick={() => providerDetail.reversePayment(movement.id)}>Anular pago</Button>}
            {movement.kind === 'vendor_payment' && !movement.reversal && !detail.archived &&
              <Button size="sm" variant="ghost" onClick={() => reverseVendor(movement.id)}>Anular pago al vendedor</Button>}
          </div>
        </li>;
      })}</ul>
    </DetailSection>}
    {detail.attachments.length > 0 && <DetailSection label="Comprobantes de la reserva" count={detail.attachments.length}>
      <ul className="space-y-2 text-sm">{detail.attachments.map((attachment) => <li key={attachment.id} className="[overflow-wrap:anywhere]">
        {attachment.href ? <a className="font-medium text-blue-800 underline underline-offset-2" href={attachment.href} target="_blank" rel="noopener noreferrer">{attachment.name}</a>
          : <span>{attachment.name} · Enlace no disponible</span>} <span className="text-xs text-slate-600"> · {attachment.label}</span>
      </li>)}</ul>
    </DetailSection>}
    {reservation && <DetailSection label="Datos de la reserva">
      <DetailFields fields={[
        ['Canal de venta', reservation.channel ? salesChannelLabel(reservation.channel) : 'Sin informar'],
        ...(reservation.seller ? [['Venta a través de', reservation.seller] as [string, string]] : []),
        ['Fecha de creación', dateTimeLabel(reservation.createdAt)],
        ...(reservation.serviceExecuted !== undefined ? [['Servicio', reservation.serviceExecuted ? 'Realizado' : 'Sin realizar'] as [string, string]] : []),
        ...(detail.archived ? [['Total archivado', amount(reservation.archivedTotal)] as [string, string]] : []),
      ]} />
    </DetailSection>}
  </div>;
}

export default function FinanceDetailDialog({ target, hotelDetail, providerDetail, loader, onClose, restoreFocus, onEdited, start, reverseVendor, suspended = false, demo = false }: SettlementHandlers & {
  target: FinanceDetailTarget | null;
  hotelDetail?: HotelAccountDetailProps & { currency: string; excursion?: string; onBack: () => void; viewLiquidation: () => void };
  providerDetail?: ProviderDetailActions;
  loader: FinanceDetailLoader;
  onClose: () => void;
  restoreFocus: () => void;
  onEdited?: () => void;
  suspended?: boolean;
  demo?: boolean;
}) {
  const [result, setResult] = useState<{ target: FinanceDetailTarget; attempt: number; detail?: FinanceReservationDetail; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<FinanceEditTarget | null>(null);
  const [filters, setFilters] = useState<{ id?: string; query: string; filter: HotelAccountListFilter }>({ query: '', filter: 'all' });
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const editTrigger = useRef<HTMLElement | null>(null);
  const accountAction = useRef<string | undefined>(undefined);
  const participantAction = useRef<string | undefined>(undefined);
  const account = hotelDetail?.account;
  const accountId = account?.id;
  const atAccount = !!hotelDetail && !target;
  const filterState = filters.id === accountId ? filters : { id: accountId, query: '', filter: 'all' as const };
  const key = atAccount ? `${accountId}:${hotelDetail.section}` : `record:${target?.reservationId ?? target?.movementId ?? ''}`;
  const current = result?.target === target && result.attempt === attempt ? result : undefined;
  const restoreParticipant = useCallback(() => {
    const container = scroll.current;
    if (!container || !participantAction.current || !current?.detail || suspended) return;
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-settlement-action]'))
      .find(element => element.dataset.settlementAction === participantAction.current);
    participantAction.current = undefined;
    container.scrollTop = scrollPositions.current.get(key) ?? 0;
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  }, [key, current, suspended]);
  useLayoutEffect(() => {
    if (scroll.current && !suspended && (atAccount || current?.detail)) scroll.current.scrollTop = editing ? 0 : scrollPositions.current.get(key) ?? 0;
    restoreParticipant();
  }, [key, suspended, editing, current, atAccount, restoreParticipant]);
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    loader(target, controller.signal).then((detail) => {
      if (!controller.signal.aborted) setResult({ target, attempt, detail });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setResult({ target, attempt, error: error instanceof Error ? error.message : 'No se pudo cargar el detalle' });
    });
    return () => controller.abort();
  }, [target, attempt, loader]);
  useEffect(() => {
    if (suspended) return;
    const lastAction = !editing && atAccount && accountAction.current && Array.from(
      scroll.current?.querySelectorAll<HTMLButtonElement>('[data-finance-record-action]') ?? [],
    ).find((button) => button.dataset.financeRecordAction === accountAction.current);
    (lastAction || heading.current)?.focus({ preventScroll: true });
  }, [accountId, target, suspended, editing, atAccount]);
  const reservation = current?.detail?.reservation;
  const finishEdit = (saved: boolean) => {
    setEditing(null);
    if (saved) {
      setAttempt((value) => value + 1);
      onEdited?.();
    }
    requestAnimationFrame(() => {
      if (editTrigger.current?.isConnected) editTrigger.current.focus({ preventScroll: true });
      else heading.current?.focus({ preventScroll: true });
    });
  };
  const close = () => {
    setEditing(null);
    setFilters({ query: '', filter: 'all' });
    scrollPositions.current.clear();
    accountAction.current = undefined;
    participantAction.current = undefined;
    onClose();
  };
  const rememberAccountAction = () => {
    if (document.activeElement instanceof HTMLElement) accountAction.current = document.activeElement.dataset.financeRecordAction;
  };

  return <Dialog open={!suspended && (!!target || !!account)} onOpenChange={(open) => { if (!open && !editing) close(); }}>
    <DialogContent showCloseButton={false} className={`finance-detail-dialog ${account ? 'finance-detail-dialog-hotel' : ''}`}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        heading.current?.focus({ preventScroll: true });
        if (scroll.current) scroll.current.scrollTop = scrollPositions.current.get(key) ?? 0;
        restoreParticipant();
      }}
      onCloseAutoFocus={(event) => { event.preventDefault(); if (!suspended) restoreFocus(); }}>
      <DialogHeader className="finance-detail-header text-left">
        <div className="finance-detail-header-title">
          <span className="finance-detail-header-icon"><ReceiptText size={20} aria-hidden="true" /></span>
          <div><DialogTitle ref={heading} tabIndex={-1}>Detalle financiero</DialogTitle>
            {reservation ? <DialogDescription asChild>
              <div className="finance-detail-identity"><h3>Reserva · {reservation.code}</h3><span>{reservation.excursion}</span></div>
            </DialogDescription> : <DialogDescription>{account ? <>Cuenta de <strong>{account.name}</strong></>
              : 'Reserva, cobros y movimientos asociados.'}</DialogDescription>}</div>
          {!editing && <DialogClose asChild><Button variant="ghost" size="icon-sm" aria-label="Salir del detalle financiero"><X aria-hidden="true" /></Button></DialogClose>}
        </div>
        {atAccount && account && <div className="finance-detail-account-meta">
          <span className="finance-detail-currency">{hotelDetail.currency}</span>
          <span className="admin-hotel-account-status" data-status={account.status}>{hotelAccountStatusLabels[account.status]}</span>
          {hotelDetail.excursion && <span className="finance-detail-caption">Excursión: <strong>{hotelDetail.excursion}</strong></span>}
          {account.paymentAlias && <div className="finance-detail-alias">
            <span>Alias</span><HotelPaymentAlias alias={account.paymentAlias} hotelName={account.name} />
          </div>}
        </div>}
      </DialogHeader>
      <div ref={scroll} className={`finance-detail-scroll ${atAccount ? 'finance-detail-account-scroll' : ''}`}
        onScroll={(event) => { if (!editing && !suspended && (atAccount || current?.detail)) scrollPositions.current.set(key, event.currentTarget.scrollTop); }}>
        {atAccount ? <HotelAccountDetail key={accountId} {...hotelDetail} query={filterState.query} filter={filterState.filter}
          onQuery={(query) => { setFilters({ ...filterState, query }); if (scroll.current) scroll.current.scrollTop = 0; }}
          onFilter={(filter) => { setFilters({ ...filterState, filter }); if (scroll.current) scroll.current.scrollTop = 0; }}
          settle={(...args) => { rememberAccountAction(); hotelDetail.settle(...args); }}
          openRecord={(record) => { rememberAccountAction(); hotelDetail.openRecord(record); }} />
          : current?.detail ? <>
            <div hidden={!!editing}><FinanceDetailBody key={key} detail={current.detail} movementId={target?.movementId} start={action => {
              if (scroll.current) scrollPositions.current.set(key, scroll.current.scrollTop);
              participantAction.current = `${action.kind}:${action.partyId}`;
              start(action);
            }} reverseVendor={reverseVendor}
            passengerOpen={target?.section === 'passenger'} providerDetail={providerDetail} onEdit={(edit) => {
              editTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setEditing(edit);
            }} /></div>
            {editing && <FinanceCorrectionForm detail={current.detail} target={editing} demo={demo}
              onCancel={() => finishEdit(false)} onSaved={() => finishEdit(true)} />}
          </>
          : current?.error ? <div role="alert" className="space-y-3 text-sm text-rose-800">
            <p>{current.error}</p>
            <Button variant="outline" onClick={() => { setResult(undefined); setAttempt((value) => value + 1); }}>Reintentar</Button>
          </div> : <p role="status" className="text-sm text-slate-600">Cargando detalle financiero…</p>}
      </div>
      {!editing && <DialogFooter className="finance-detail-footer">
        {hotelDetail && (atAccount
          ? <Button className="finance-detail-footer-context" variant="ghost" onClick={hotelDetail.viewLiquidation}>Ver liquidación</Button>
          : <Button className="finance-detail-footer-context" variant="ghost" onClick={hotelDetail.onBack}><ArrowLeft size={16} aria-hidden="true" />Volver a la cuenta</Button>)}
        <DialogClose asChild><Button variant="outline">Cerrar</Button></DialogClose>
        {reservation && !current?.detail?.archived && <Button asChild><Link href={`/admin/ventas/${reservation.id}`}>Abrir reserva</Link></Button>}
      </DialogFooter>}
    </DialogContent>
  </Dialog>;
}
