'use client';
import { FinancialDistribution } from '../ReservationAddonServices';

import AdminDatePicker from '@/components/admin/AdminDatePicker';

import { collectorForPayment, recordedPaymentCollector } from '@/lib/operations/calculations';

import type { ReservaPaymentEvent } from '@/lib/reservas';
import type { Reservation } from '@/components/landing-reserva/types';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { EllipsisVertical, List, Pencil, Plus, Wallet } from 'lucide-react';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Drawer, FinancialSummary, Panel } from './Workspace';

import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { formatSaleAmount as formatAmount } from '@/lib/utils/currency';

import {
  type PaymentMovementType,
  type PaymentFormState,
  formatDateTime,
  argentinaToday,
  movementLabels,
  methodLabel,
  movementOf,
  canCorrectMovement,
} from './model';

export function PaymentLedger({
  reserva,
  finance,
  moneyDetails,
  savingChanges,
  stale,
  paymentsLoading,
  paymentRows,
  edit,
  showMovementForm,
  setShowMovementForm,
  setDrawer,
  setForm,
  startEditMovement,
}: {
  reserva: Reservation;
  finance: ReturnType<typeof computeVentaFinance>;
  moneyDetails: ReturnType<typeof reservationMoneyDetails> | null;
  savingChanges: boolean;
  stale: boolean;
  paymentsLoading: boolean;
  paymentRows: ReservaPaymentEvent[];
  edit: () => void;
  showMovementForm: boolean;
  setShowMovementForm: (open: boolean) => void;
  setDrawer: (open: boolean) => void;
  setForm: (form: PaymentFormState) => void;
  startEditMovement: (payment: ReservaPaymentEvent) => void;
}) {
  const mpId = String(reserva.mercadoPagoPaymentId ?? '').trim();
  const progress =
    finance.billedTotal > 0 ? Math.max(0, Math.min(100, Math.round((finance.totalPaid / finance.billedTotal) * 100))) : 0;

  return (
    <>
      {' '}
      <Panel
        icon={Wallet}
        title="Progreso de cobro"
        hint="Importes recibidos, pendientes y estado de la venta."
        action={finance.status === 'settled' && <span className="rd-ok">✓ Cobro completo</span>}
      >
        <div className="rd-progress">
          <strong>{progress}%</strong>
          <progress value={progress} max={100} aria-label="Porcentaje cobrado" />
          <b>{formatAmount(finance.totalPaid, finance.currency)}</b> cobrados de {formatAmount(finance.billedTotal, finance.currency)}
        </div>
        <FinancialSummary finance={finance} compact />
        {finance.paidViaReservaFallback && <p>Pago confirmado en la reserva, sin detalle de movimientos.</p>}
        {!paymentsLoading &&
          (moneyDetails ? (
            <details className="mt-4 rounded-xl border border-slate-200 px-4 py-2">
              <summary className="cursor-pointer py-1 text-sm font-semibold text-slate-800">Desglose que verá el cliente</summary>
              {moneyDetails.incomplete && (
                <p className="my-2 text-sm text-amber-800">Desglose incompleto: revisá la tarifa y los adicionales guardados.</p>
              )}
              <dl className="divide-y divide-slate-100">
                {moneyDetails.rows.map(({ label, value, details }, index) => (
                  <div key={`${label}-${index}`} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 text-sm">
                    <dt>
                      {label}
                      {details?.map((detail) => (
                        <span key={detail} className="mt-0.5 block text-slate-600">
                          {detail}
                        </span>
                      ))}
                    </dt>
                    <dd className="font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
              El desglose no está disponible: revisá el total, la moneda y los movimientos.
            </p>
          ))}
        {finance.pendingAmount > 0 && (
          <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200/60">
            Hay {formatAmount(finance.pendingAmount, finance.currency)} en proceso (p. ej. Mercado Pago pendiente). No suma como cobrado
            hasta acreditarse.
          </p>
        )}
        {mpId && <p className="mt-2 font-mono text-[11px] text-slate-400">Referencia de pago de Mercado Pago: {mpId}</p>}
      </Panel>
      <Panel
        icon={List}
        title="Movimientos"
        hint="Registro cronológico de pagos y ajustes vinculados a esta reserva."
        action={
          <button
            className="rd-button"
            disabled={savingChanges || stale}
            onClick={() => {
              edit();
              setShowMovementForm(true);
              setDrawer(true);
              if (!showMovementForm)
                setForm({
                  movementType: 'payment',
                  amount: '',
                  method: 'transfer',
                  reference: '',
                  message: '',
                  occurredAt: argentinaToday(),
                });
            }}
          >
            <Plus size={18} />
            {showMovementForm ? 'Continuar movimiento' : 'Agregar movimiento'}
          </button>
        }
      >
        {paymentsLoading ? (
          <div className="mt-3 space-y-2">
            <div className="h-12 animate-pulse rounded-xl bg-slate-100" />
            <div className="h-12 animate-pulse rounded-xl bg-slate-100" />
          </div>
        ) : paymentRows.length === 0 ? (
          <p className="mt-3 rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-500">
            {finance.paidViaReservaFallback ? 'El pago está acreditado en la reserva.' : 'Todavía no hay cobros registrados.'}
          </p>
        ) : (
          <div className="rd-ledger">
            <div aria-hidden="true">
              <span>Fecha y hora</span>
              <span>Concepto</span>
              <span>Método</span>
              <span>Importe</span>
              <span>Estado</span>
            </div>
            {paymentRows.map((p) => {
              const t = movementOf(p);
              const neg = t === 'discount' || t === 'refund';
              const collector =
                recordedPaymentCollector(reserva.operations?.sellerHotelId, p) === 'hotel'
                  ? reserva.operations?.sellerHotelName || 'el hotel'
                  : 'BAFT';

              const paid = ['paid', 'approved', 'accredited', 'completed', 'manual_confirmed', 'succeeded'].includes(p.status);
              return (
                <div key={p.id}>
                  <span>{formatDateTime(p.occurredAt ?? p.createdAt)}</span>
                  <span>
                    <strong>{movementLabels[t]}</strong>
                    <small>
                      {p.status === 'voided'
                        ? 'Movimiento anulado'
                        : ['payment', 'refund'].includes(t)
                          ? (t === 'refund' ? 'Reintegró ' : 'Recibió ') + collector
                          : ''}
                    </small>
                    <small>
                      {[p.message, p.reference, p.correctsPaymentId && 'Corrección', p.correctionReason].filter(Boolean).join(' · ')}
                    </small>
                  </span>
                  <span>{methodLabel(p.method)}</span>
                  <strong className={p.status === 'voided' ? 'line-through' : neg ? 'text-red-700' : 'text-emerald-700'}>
                    {neg ? '−' : '+'}
                    {formatAmount(Number(p.amount ?? 0), String(p.currency ?? finance.currency))}
                  </strong>
                  <span>
                    <span className={paid ? 'rd-ok' : ''}>
                      {paid
                        ? 'Acreditado'
                        : p.status === 'voided'
                          ? p.correctedBy
                            ? 'Corregido'
                            : 'Anulado'
                          : p.status === 'pending'
                            ? 'Pendiente'
                            : p.status || '—'}
                    </span>
                  </span>
                  {canCorrectMovement(p) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        disabled={savingChanges || showMovementForm || stale}
                        aria-label={'Acciones de movimiento ' + movementLabels[t]}
                      >
                        <EllipsisVertical size={18} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => {
                            edit();
                            startEditMovement(p);
                            setDrawer(true);
                          }}
                        >
                          <Pencil size={16} />
                          Corregir movimiento
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </>
  );
}
export function PaymentEditor({
  preview,
  reserva,
  editingMovementId,
  savingChanges,
  form,
  setForm,
  correctionReason,
  setCorrectionReason,
  cashRefundWithHotel,
  sellerChanged,
  setEditingMovementId,
  setShowMovementForm,
  setDrawer,
  movementDirty,
}: {
  reserva: Reservation;
  editingMovementId: string;
  savingChanges: boolean;
  form: PaymentFormState;
  setForm: React.Dispatch<React.SetStateAction<PaymentFormState>>;
  correctionReason: string;
  setCorrectionReason: (reason: string) => void;
  cashRefundWithHotel: boolean;
  sellerChanged: boolean;
  setEditingMovementId: (value: string) => void;
  setShowMovementForm: (open: boolean) => void;
  setDrawer: (open: boolean) => void;
  movementDirty: boolean;
  preview: ReturnType<typeof import('@/lib/operations/calculations').reservationFinancials> | null;
}) {
  return (
    <Drawer title={editingMovementId ? 'Corregir movimiento' : 'Agregar movimiento'} close={() => setDrawer(false)}>
      <div className="mt-3 grid gap-3 rounded-xl bg-slate-50 p-3.5 ring-1 ring-black/[0.04] sm:grid-cols-2">
        <div className="sm:col-span-2">
          <p className="text-sm font-semibold text-slate-900">{editingMovementId ? 'Corregir movimiento' : 'Registrar movimiento'}</p>
          <p className="mt-1 text-xs text-slate-500">
            {editingMovementId
              ? 'El registro original se conservará marcado como corregido.'
              : 'El movimiento se agregará al historial financiero de esta reserva.'}
          </p>
        </div>
        <div className="space-y-1">
          <Label>Tipo</Label>
          <Select
            value={form.movementType}
            onValueChange={(v) => setForm((c) => ({ ...c, movementType: v as PaymentMovementType, collectedBy: undefined }))}
            disabled={savingChanges}
          >
            <SelectTrigger aria-label="Tipo">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(movementLabels).map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Medio</Label>
          <Select
            value={form.method}
            onValueChange={(v) => setForm((c) => ({ ...c, method: v, collectedBy: undefined }))}
            disabled={savingChanges}
          >
            <SelectTrigger aria-label="Medio">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="transfer">Transferencia</SelectItem>
              <SelectItem value="cash">Efectivo</SelectItem>
              <SelectItem value="card">Tarjeta</SelectItem>
              <SelectItem value="mercadopago">Mercado Pago</SelectItem>
              <SelectItem value="admin">Sin identificar</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {cashRefundWithHotel ? (
          <label className="grid gap-1 self-center text-sm">
            ¿Quién devuelve el efectivo?
            <select
              className="rounded border px-2 py-1"
              disabled={savingChanges}
              value={form.collectedBy ?? 'hotel'}
              onChange={(event) =>
                setForm((current) => ({ ...current, collectedBy: event.target.value === 'baft' ? 'baft' : 'hotel' }))
              }
            >
              <option value="hotel">
                {sellerChanged ? 'Hotel seleccionado' : reserva.operations?.sellerHotelName || 'Hotel vendedor'}
              </option>
              <option value="baft">BAFT</option>
            </select>
          </label>
        ) : (
          ['payment', 'refund'].includes(form.movementType) && (
            <p className="self-center text-sm text-slate-600">
              {form.movementType === 'refund' ? 'Reintegro a cargo de: ' : 'Recibe: '}
              <strong>
                {(editingMovementId && form.collectedBy
                  ? form.collectedBy
                  : collectorForPayment(reserva.operations?.sellerHotelId, form.method)) === 'hotel'
                  ? reserva.operations?.sellerHotelName || 'el hotel'
                  : 'BAFT'}
              </strong>
            </p>
          )
        )}
        <div className="space-y-1">
          <Label>Monto</Label>
          <Input
            aria-label="Monto"
            value={form.amount}
            onChange={(e) => setForm((c) => ({ ...c, amount: e.target.value }))}
            placeholder="0,00"
            inputMode="decimal"
            disabled={savingChanges}
          />
        </div>
        <div className="space-y-1">
          <Label>Fecha del movimiento</Label>
          <AdminDatePicker
            aria-label="Fecha del movimiento"
            required
            max={argentinaToday()}
            value={form.occurredAt}
            onValueChange={(occurredAt) => setForm((current) => ({ ...current, occurredAt }))}
            disabled={savingChanges}
          />
        </div>
        <div className="space-y-1">
          <Label>Referencia (opcional)</Label>
          <Input
            aria-label="Referencia"
            value={form.reference}
            onChange={(e) => setForm((c) => ({ ...c, reference: e.target.value }))}
            placeholder="Opcional"
            disabled={savingChanges}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Detalle / referencia (opcional)</Label>
          <Textarea
            aria-label="Detalle"
            value={form.message}
            onChange={(e) => setForm((c) => ({ ...c, message: e.target.value }))}
            placeholder="Ej. seña por transferencia"
            rows={2}
            disabled={savingChanges}
          />
        </div>
        {editingMovementId && (
          <div className="space-y-1 sm:col-span-2">
            <Label>Motivo de la corrección</Label>
            <Input
              aria-label="Motivo de la corrección"
              value={correctionReason}
              onChange={(e) => setCorrectionReason(e.target.value)}
              placeholder="Ej. se corrigió el medio de pago"
              maxLength={160}
              disabled={savingChanges}
            />
          </div>
        )}
        {preview && form.movementType !== 'payment' && <div className="sm:col-span-2">
          <FinancialDistribution finance={preview} currency={reserva.currency} />
        </div>}
        <p className="text-xs text-slate-500 sm:col-span-2">
          El movimiento se aplicará junto con el resto de los cambios al usar el botón Guardar.
        </p>

        <button
          className="rd-button"
          disabled={savingChanges}
          onClick={() => {
            setEditingMovementId('');
            setShowMovementForm(false);
            setDrawer(false);
            setCorrectionReason('');
          }}
        >
          Descartar movimiento
        </button>
        <button className="rd-button rd-primary" disabled={savingChanges || !movementDirty} onClick={() => setDrawer(false)}>
          Revisar cambios
        </button>
      </div>
    </Drawer>
  );
}
