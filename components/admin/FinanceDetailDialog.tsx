'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { adminDateLabel, adminDateTimeLabel } from '@/lib/admin/dates';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { moneyLabel } from '@/lib/operations/currency';
import { paymentMethodLabel } from '@/lib/operations/labels';
import type { FinanceDetailTarget, FinanceReservationDetail } from '@/lib/operations/finance-detail';

export type FinanceDetailLoader = (target: FinanceDetailTarget, signal: AbortSignal) => Promise<FinanceReservationDetail>;

function amountLabel(amount: number | null, currency: string) {
  const label = moneyLabel(amount, currency);
  return label === 'Por completar' ? 'Por revisar' : label;
}

function dateTimeLabel(value: unknown) {
  const label = adminDateTimeLabel(value);
  return label === 'Sin fecha' ? adminDateLabel(value) : label;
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
  const status = 'status' in movement ? movement.status : movement.reversal ? 'Anulado' : 'Registrado';
  const amount = 'type' in movement && (movement.type === 'refund' || movement.type === 'discount') ? -Math.abs(movement.amount) : movement.amount;
  return <>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h4 className="text-sm font-semibold text-slate-900">{movement.title}</h4>
      <strong className="text-sm tabular-nums text-slate-900">{amountLabel(amount, movement.currency)}</strong>
    </div>
    <p className="text-sm text-slate-700">{[subtitle, movement.method ? paymentMethodLabel(movement.method) : 'Medio sin informar', status].filter(Boolean).join(' · ')}</p>
    <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">
      Movimiento: {dateTimeLabel(movement.occurredAt)} · Carga: {dateTimeLabel(movement.createdAt)} · {movement.recordedBy || 'Usuario sin informar'}
    </p>
    {movement.note && <p className="whitespace-pre-wrap text-sm text-slate-700 [overflow-wrap:anywhere]">{movement.note}</p>}
    {'reference' in movement && movement.reference && <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">Referencia: {movement.reference}</p>}
    {'correctionReason' in movement && movement.correctionReason && <p className="text-xs text-slate-700 [overflow-wrap:anywhere]">Motivo de corrección: {movement.correctionReason}</p>}
    {'correctsPaymentId' in movement && movement.correctsPaymentId && <p className="text-xs text-slate-600">Reemplaza un movimiento anterior.</p>}
    {'offsetSide' in movement && movement.offsetSide && <p className="text-xs text-slate-700">
      {movement.offsetSide === 'payable' ? 'Compensación aplicada al saldo por pagar' : 'Compensación aplicada al saldo por recibir'}
    </p>}
    {'pairedReservationCode' in movement && movement.pairedReservationCode && <p className="text-sm text-slate-700 [overflow-wrap:anywhere]">
      Reserva vinculada: <strong>{movement.pairedReservationCode}</strong>
    </p>}
    {'reversal' in movement && movement.reversal && <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-900 [overflow-wrap:anywhere]">
      <p><strong>Motivo de anulación:</strong> {movement.reversal.note || 'Sin informar'}</p>
      <p className="text-xs">Movimiento: {dateTimeLabel(movement.reversal.occurredAt)} · Carga: {dateTimeLabel(movement.reversal.createdAt)} · {movement.reversal.recordedBy || 'Usuario sin informar'}</p>
    </div>}
    {movement.receiptUrl && <a className="inline-block text-sm font-medium text-blue-800 underline underline-offset-2" href={movement.receiptUrl} target="_blank" rel="noopener noreferrer">Ver comprobante</a>}
  </>;
}

function FinanceDetailBody({ detail, movementId }: { detail: FinanceReservationDetail; movementId?: string }) {
  const { reservation, sale, providers, hotel, referral } = detail;
  const selected = useRef<HTMLLIElement>(null);
  const originals = new Set(detail.movements.map(({ id }) => id));
  const movements = detail.movements.filter((entry) => entry.id === movementId || !entry.reversalOf || !originals.has(entry.reversalOf));
  const hasSelectedMovement = movementId && movements.some(({ id }) => id === movementId);
  const amount = (value: number | null) => amountLabel(value, reservation?.currency ?? '');
  return <div className="min-w-0 space-y-5">
    {detail.archived && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
      Reserva archivada. Eliminada el {dateTimeLabel(detail.archived.deletedAt)}{detail.archived.deletedBy ? ` por ${detail.archived.deletedBy}` : ''}. Se muestra la información conservada en el archivo.
    </p>}
    {!reservation && !detail.archived && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">No hay una reserva disponible para este movimiento.</p>}
    {reservation && <section aria-labelledby="finance-detail-reservation" className="space-y-3">
      <h3 id="finance-detail-reservation" className="text-base font-semibold text-slate-900">Reserva · {reservation.code}</h3>
      <DetailFields fields={[
        ['Excursión', reservation.excursion], ['Salida', reservation.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(reservation.date)],
        ['Titular', reservation.customer], ['Pasajeros', reservation.people ?? 'Sin informar'],
        ['Estado de la reserva', reservation.status || 'Por revisar'],
        ['Canal de venta', reservation.channel ? salesChannelLabel(reservation.channel) : 'Sin informar'],
        ['Hotel vendedor', reservation.seller || 'Sin informar'],
        ['Fecha de creación', dateTimeLabel(reservation.createdAt)],
        ...(reservation.serviceExecuted !== undefined ? [['Servicio', reservation.serviceExecuted ? 'Realizado' : 'Sin realizar'] as [string, string]] : []),
        ...(detail.archived ? [['Total archivado', amount(reservation.archivedTotal)] as [string, string]] : []),
      ]} />
    </section>}
    {hasSelectedMovement && <Button type="button" variant="outline" size="sm" onClick={() => {
      selected.current?.focus({ preventScroll: true });
      selected.current?.scrollIntoView({ block: 'nearest' });
    }}>Ir al movimiento seleccionado</Button>}
    {(reservation || detail.passengerMovements.length > 0) && <section aria-labelledby="finance-detail-passenger" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="finance-detail-passenger" className="text-base font-semibold text-slate-900">Cobros del pasajero</h3>
      {sale && <div className="rounded-xl bg-slate-50 p-3">
        <DetailFields fields={[
          ['Total de la reserva', amount(sale.billedTotal)],
          ['Cobrado neto', amount(sale.totalPaid)],
          [sale.balance !== null && sale.balance < 0 ? 'Saldo a favor' : 'Saldo pendiente', amount(sale.balance === null ? null : Math.abs(sale.balance))],
        ]} />
        {sale.pendingAmount > 0 && <p className="mt-2 text-xs text-slate-700">Cobros sin acreditar: {amount(sale.pendingAmount)}.</p>}
        {sale.paidViaReservaFallback && <p className="mt-2 text-xs text-slate-700">Cobro acreditado según la constancia de la reserva.</p>}
      </div>}
      {detail.passengerMovements.length ? <ul className="space-y-2">
        {detail.passengerMovements.map((movement) => <li key={movement.id} className="space-y-1 rounded-xl border border-slate-200 p-3"><MovementContent movement={movement} /></li>)}
      </ul> : <p className="text-sm text-slate-600">No hay movimientos del pasajero registrados.</p>}
    </section>}
    {reservation && !detail.archived && <section aria-labelledby="finance-detail-providers" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="finance-detail-providers" className="text-base font-semibold text-slate-900">Proveedores</h3>
      {detail.providerCostsIncomplete && <p className="text-sm text-amber-900">Hay costos de proveedores por revisar.</p>}
      {providers.length ? <ul className="space-y-2">{providers.map((provider) => <li key={provider.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
        <h4 className="font-semibold text-slate-900 [overflow-wrap:anywhere]">{provider.name}</h4>
        <DetailFields fields={[['Costo', amount(provider.cost)], ['Pagado', amount(provider.paid)], ['Saldo por pagar', amount(provider.payable)]]} />
        {provider.servicePending && <p className="text-xs text-slate-600">Disponible para pagar al registrar el servicio realizado.</p>}
      </li>)}</ul> : <p className="text-sm text-slate-600">No hay proveedores asociados.</p>}
    </section>}
    {hotel && <section aria-labelledby="finance-detail-hotel" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="finance-detail-hotel" className="text-base font-semibold text-slate-900">Hotel · {hotel.name}</h3>
      <DetailFields fields={[
        ['Medio para la comisión', hotel.commissionMethod ? paymentMethodLabel(hotel.commissionMethod) : 'Sin definir'],
        ['Comisión del hotel', amount(hotel.commission)], ['Comisión retenida', amount(hotel.retained)],
        ['Cobrado por el hotel', amount(hotel.collected)], ['Pagado al hotel', amount(hotel.paid)],
        ['Entregado a BAFT', amount(hotel.received)], ['Saldo por pagar al hotel', amount(hotel.payable)],
        ['Saldo por recibir del hotel', amount(hotel.receivable)],
        ...(hotel.compensatedPayable ? [['Compensado por pagar', amount(hotel.compensatedPayable)] as [string, string]] : []),
        ...(hotel.compensatedReceivable ? [['Compensado por recibir', amount(hotel.compensatedReceivable)] as [string, string]] : []),
      ]} />
    </section>}
    {referral && <section aria-labelledby="finance-detail-referral" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="finance-detail-referral" className="text-base font-semibold text-slate-900">Comisión de vendedor</h3>
      <DetailFields fields={[
        ['Vendedor', referral.name], ['Comisión', amountLabel(referral.amount, referral.currency)], ['Estado de pago', referral.status],
        ...(referral.paidAt ? [['Fecha de pago', dateTimeLabel(referral.paidAt)] as [string, string]] : []),
      ]} />
    </section>}
    <section aria-labelledby="finance-detail-movements" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="finance-detail-movements" className="text-base font-semibold text-slate-900">Movimientos de hoteles y proveedores</h3>
      {movements.length ? <ul className="space-y-2">{movements.map((movement) => {
        const highlighted = movement.id === movementId;
        return <li key={movement.id} ref={highlighted ? selected : undefined} tabIndex={highlighted ? -1 : undefined} aria-current={highlighted || undefined}
          className={`space-y-1 rounded-xl border p-3 ${highlighted ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`}>
          {highlighted && <p className="text-xs font-semibold text-blue-900">Movimiento seleccionado</p>}
          <MovementContent movement={movement} />
        </li>;
      })}</ul> : <p className="text-sm text-slate-600">No hay movimientos de hoteles ni proveedores registrados.</p>}
    </section>
    {detail.attachments.length > 0 && <section aria-labelledby="finance-detail-attachments" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="finance-detail-attachments" className="text-base font-semibold text-slate-900">Comprobantes de la reserva</h3>
      <ul className="space-y-2 text-sm">{detail.attachments.map((attachment) => <li key={attachment.id} className="[overflow-wrap:anywhere]">
        {attachment.href ? <a className="font-medium text-blue-800 underline underline-offset-2" href={attachment.href} target="_blank" rel="noopener noreferrer">{attachment.name}</a>
          : <span>{attachment.name} · Enlace no disponible</span>} <span className="text-xs text-slate-600"> · {attachment.label}</span>
      </li>)}</ul>
    </section>}
  </div>;
}

export default function FinanceDetailDialog({ target, loader, onClose, restoreFocus }: {
  target: FinanceDetailTarget | null;
  loader: FinanceDetailLoader;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [result, setResult] = useState<{ target: FinanceDetailTarget; detail?: FinanceReservationDetail; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    loader(target, controller.signal).then((detail) => {
      if (!controller.signal.aborted) setResult({ target, detail });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setResult({ target, error: error instanceof Error ? error.message : 'No se pudo cargar el detalle' });
    });
    return () => controller.abort();
  }, [target, attempt, loader]);
  const current = result?.target === target ? result : undefined;
  const reservation = current?.detail?.reservation;

  return <Dialog open={!!target} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} className="max-h-[90dvh] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-4 sm:max-w-4xl sm:p-6"
      onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
      <DialogHeader className="text-left">
        <DialogTitle className="text-lg">Detalle financiero</DialogTitle>
        <DialogDescription className="text-sm">Reserva, cobros y movimientos asociados.</DialogDescription>
      </DialogHeader>
      <div key={target?.reservationId || target?.movementId} className="min-h-0 overflow-y-auto overscroll-contain px-1 py-1">
        {current?.detail ? <FinanceDetailBody detail={current.detail} movementId={target?.movementId} />
          : current?.error ? <div role="alert" className="space-y-3 text-sm text-rose-800">
            <p>{current.error}</p>
            <Button variant="outline" onClick={() => { setResult(undefined); setAttempt((value) => value + 1); }}>Reintentar</Button>
          </div> : <p role="status" className="text-sm text-slate-600">Cargando detalle financiero…</p>}
      </div>
      <DialogFooter className="border-t border-slate-200 pt-3">
        <DialogClose asChild><Button variant="outline">Cerrar</Button></DialogClose>
        {reservation && !current?.detail?.archived && <Button asChild><Link href={`/admin/ventas/${reservation.id}`}>Abrir reserva</Link></Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
