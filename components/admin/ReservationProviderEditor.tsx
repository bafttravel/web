'use client';

import type { Reservation } from '@/components/landing-reserva/types';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import { assignedProviderSplit, providerCostIssueLabels, providerSplit, reservationFinancials } from '@/lib/operations/calculations';
import { currencyCode } from '@/lib/operations/currency';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { providerRatesRevision, providerRuleLabel, type ReservationOperationDraft } from '@/lib/operations/reservation-provider';
import { currencySchema } from '@/lib/operations/schemas';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';
import ReservationProviderField, { type ReservationCatalogState } from './ReservationProviderField';

export default function ReservationProviderEditor({ reservation, payments, value, onChange, catalog }: {
  reservation: Reservation;
  payments: readonly ReservaPaymentEvent[];
  value: ReservationOperationDraft;
  onChange: (value: ReservationOperationDraft) => void;
  catalog: ReservationCatalogState;
}) {
  const assigned = reservation.operations?.providers ?? [];
  const cancelled = reservation.status === 'cancelled';
  const multiple = assigned.length > 1;
  const serviceExecuted = reservationServiceExecuted(reservation);
  const selectionLocked = !multiple && (cancelled || serviceExecuted);
  const currency = currencyCode(reservation.currency);
  const supportedCurrency = currencySchema.safeParse(currency);
  const money = supportedCurrency.success ? paymentMoneyFormatter(currency) : null;
  const costLabel = (amount: number | null) => money && amount !== null && Number.isSafeInteger(amount) ? money(amount) : 'Por completar';
  const { mainNet: netSale, allocation } = reservationFinancials({
    id: reservation.id, date: reservation.date, people: reservation.people, status: reservation.status, currency,
    amountTotal: reservation.amountTotal, baseSubtotalAmount: reservation.baseSubtotalAmount, extrasTotalAmount: reservation.extrasTotalAmount,
    selectedExtras: reservation.selectedExtras, operations: reservation.operations,
  }, payments.map(({ id, method, status, currency, amount, movementType, includedInTotal, correctedBy }) => ({
    id, method, status, currency, amount, movementType, includedInTotal, correctedBy: correctedBy ?? undefined, reservationId: reservation.id,
  })));

  const choices = multiple ? { ...catalog, providers: catalog.providers.filter(({ id }) => assigned.some((p) => p.providerId === id)) } : catalog;
  const replacement = choices.providers.find((provider) => provider.id === value.providerId);
  const list = replacement ? [{ providerId: replacement.id, name: replacement.name, rule: replacement.rule }] : multiple ? [] : assigned;
  const edit = value.providerRate;
  const previous = assignedProviderSplit(reservation.operations, netSale, reservation.people, currency);

  return <div className="space-y-3">
    <ReservationProviderField catalog={choices} value={value.providerId} existing={assigned} disabled={selectionLocked || !supportedCurrency.success}
      onChange={(providerId) => {
        const selected = choices.providers.find((provider) => provider.id === providerId);
        if (!selected || (assigned.length === 1 && assigned[0].providerId === selected.id)) {
          onChange({ ...value, providerId: undefined, providerRate: undefined });
          return;
        }
        onChange({ ...value, providerId: selected.id, providerRate: selected.rule ? {
          providerId: selected.id, source: 'current', rule: selected.rule,
          expected: providerRatesRevision(reservation.operations), confirmZero: !selected.zeroCommissionUnconfirmed,
        } : undefined });
      }} />
    {multiple && !replacement && <p className="text-sm text-amber-900">Seleccioná el proveedor que realizó el servicio. Hasta entonces, el costo y el saldo quedan en revisión.</p>}
    {selectionLocked && <p className="text-sm text-slate-600">{cancelled
      ? 'No se puede editar el proveedor ni la tarifa de una reserva cancelada.'
      : 'El servicio ya se realizó.'}</p>}
    <p className="text-sm text-slate-600">La comisión se actualiza automáticamente desde la excursión.</p>
    {!cancelled && !supportedCurrency.success && <p className="text-sm text-slate-600">La reserva necesita una moneda válida para actualizar la tarifa.</p>}
    {list.map((provider) => {
      const pending = edit?.providerId === provider.providerId ? edit : undefined;
      const proposed = providerSplit(pending?.rule, netSale, reservation.people, currency);
      return <fieldset key={provider.providerId} className="space-y-3 rounded-xl border border-slate-200 p-4">
        <legend className="px-1 text-sm font-semibold">Tarifa · {provider.name || 'Proveedor sin nombre'}</legend>
        <p className="text-sm">{allocation ? 'Base del proveedor principal' : 'Venta neta'}: <strong>{costLabel(netSale)}</strong></p>
        {allocation?.lines.map(({ term, service }) => <p key={term.index} className="text-sm">
          {service.label} · {term.name} ({term.percent}%): {costLabel(service.cost)}
        </p>)}
        {!multiple && assigned.length > 0 && <p className="text-sm">Comisión de BAFT: <strong>{costLabel(previous.commission)}</strong> · Costo del proveedor: <strong>{costLabel(previous.amount)}</strong></p>}
        {!pending && previous.issue && <p className="text-sm text-amber-900">{providerCostIssueLabels[previous.issue]}</p>}
        <p className="text-sm text-slate-600">Comisión vigente: {provider.rule ? providerRuleLabel(provider.rule) : `Por revisar · falta la tarifa en ${currency}`}</p>
        {pending && <p className="text-sm">BAFT retiene: <strong>{costLabel(proposed.commission)}</strong> · Nuevo costo: <strong>{costLabel(proposed.amount)}</strong></p>}
        {pending && proposed.issue === 'excessive' && <p className="text-sm text-amber-900">{providerCostIssueLabels.excessive}</p>}
        {replacement?.zeroCommissionUnconfirmed && <p className="text-sm text-amber-900">Confirmá la comisión cero en la excursión antes de guardar.</p>}
      </fieldset>;
    })}
  </div>;
}
