'use client';

import { Button } from '@/components/ui/button';
import type { Reservation } from '@/components/landing-reserva/types';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import { assignedProviderSplit, providerCostIssueLabels, providerSplit, reservationFinancials } from '@/lib/operations/calculations';
import { currencyCode } from '@/lib/operations/currency';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { providerRatesRevision, providerRuleLabel, type ReservationOperationDraft, type ReservationProviderRateEdit } from '@/lib/operations/reservation-provider';
import { commissionRuleSchema, currencySchema } from '@/lib/operations/schemas';
import { EMPTY_RULE, type CommissionRule } from '@/lib/operations/types';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';
import CommissionRuleEditor from './CommissionRuleEditor';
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
  const resolvingLocked = multiple && (cancelled || serviceExecuted);
  const currency = currencyCode(reservation.currency);
  const supportedCurrency = currencySchema.safeParse(currency);
  const money = supportedCurrency.success ? paymentMoneyFormatter(currency) : null;
  const costLabel = (amount: number | null) => money && amount !== null && Number.isSafeInteger(amount) ? money(amount) : 'Por completar';
  const { base } = reservationFinancials({
    id: reservation.id, date: reservation.date, people: reservation.people, status: reservation.status, currency,
    amountTotal: reservation.amountTotal, baseSubtotalAmount: reservation.baseSubtotalAmount, extrasTotalAmount: reservation.extrasTotalAmount,
  }, payments.map(({ id, method, status, currency, amount, movementType, correctedBy }) => ({
    id, method, status, currency, amount, movementType, correctedBy: correctedBy ?? undefined, reservationId: reservation.id,
  })));

  const choices = multiple ? { ...catalog, providers: catalog.providers.filter(({ id }) => assigned.some((p) => p.providerId === id)) } : catalog;
  const replacement = choices.providers.find((provider) => provider.id === value.providerId);
  const list = replacement ? [{ providerId: replacement.id, name: replacement.name, rule: replacement.rule }] : multiple ? [] : assigned;
  const edit = value.providerRate;
  const previous = assignedProviderSplit(reservation.operations, base, reservation.people, currency);
  const split = (rule?: CommissionRule) => providerSplit(rule, base, reservation.people, currency);
  const usableRule = (rule?: CommissionRule) => commissionRuleSchema.safeParse(rule).success && split(rule).amount !== null;
  const draftRate = (providerId: string, source: ReservationProviderRateEdit['source'], rule?: CommissionRule): ReservationProviderRateEdit => ({
    providerId, source, rule: source === 'current' && rule ? rule : {
      ...(rule ?? { ...EMPTY_RULE, type: 'per_booking', value: NaN }), currency: supportedCurrency.data ?? 'ARS',
    },
    expected: providerRatesRevision(reservation.operations), confirmZero: false,
  });

  return <div className="space-y-3">
    <ReservationProviderField catalog={choices} value={value.providerId} existing={assigned} disabled={selectionLocked || !supportedCurrency.success}
      onChange={(providerId) => {
        const selected = choices.providers.find((provider) => provider.id === providerId);
        if (!selected || (assigned.length === 1 && assigned[0].providerId === selected.id)) {
          onChange({ ...value, providerId: undefined, providerRate: undefined });
          return;
        }
        const rule = resolvingLocked || usableRule(selected.rule) ? selected.rule : undefined;
        onChange({ ...value, providerId: selected.id, providerRate: draftRate(selected.id, rule ? 'current' : 'manual', rule) });
      }} />
    {multiple && !replacement && <p className="text-sm text-amber-900">Seleccioná el proveedor que realizó el servicio. Hasta entonces, el costo y el saldo quedan en revisión.</p>}
    {selectionLocked && <p className="text-sm text-slate-600">{cancelled
      ? 'No se puede editar el proveedor ni la tarifa de una reserva cancelada.'
      : 'El servicio ya se realizó. Podés corregir la tarifa del proveedor asignado.'}</p>}
    {!cancelled && !supportedCurrency.success && <p className="text-sm text-slate-600">La reserva necesita una moneda válida para actualizar la tarifa.</p>}
    {list.map((provider) => {
      const current = catalog.providers.find((option) => option.id === provider.providerId)?.rule;
      const pending = edit?.providerId === provider.providerId ? edit : undefined;
      const saved = assigned.find((item) => item.providerId === provider.providerId);
      const proposed = split(pending?.rule);
      const editingAnother = !!edit && !pending;
      const startEdit = (source: ReservationProviderRateEdit['source'], rule?: CommissionRule) =>
        onChange({ ...value, providerRate: draftRate(provider.providerId, source, rule) });
      return <fieldset key={provider.providerId} className="space-y-3 rounded-xl border border-slate-200 p-4">
        <legend className="px-1 text-sm font-semibold">Tarifa · {provider.name || 'Proveedor sin nombre'}</legend>
        <p className="text-sm">Base sin adicionales: <strong>{costLabel(base)}</strong></p>
        {!multiple && assigned.length > 0 && <p className="text-sm">Comisión guardada de BAFT: <strong>{costLabel(previous.commission)}</strong> · Costo del proveedor: <strong>{costLabel(previous.amount)}</strong></p>}
        {!pending && previous.issue && <p className="text-sm text-amber-900">{providerCostIssueLabels[previous.issue]}</p>}
        {!replacement && saved?.rule && Number.isFinite(saved.rule.value) && <p className="text-sm text-slate-600">Comisión configurada: {providerRuleLabel(saved.rule)}</p>}
        {pending?.source === 'current' && <p className="text-sm text-slate-600">Comisión vigente: {providerRuleLabel(pending.rule)}</p>}
        {pending && <p className="text-sm">BAFT retiene: <strong>{costLabel(proposed.commission)}</strong> · Nuevo costo: <strong>{costLabel(proposed.amount)}</strong></p>}
        {pending && proposed.issue === 'excessive' && <p className="text-sm text-amber-900">{providerCostIssueLabels.excessive}</p>}
        {!cancelled && !resolvingLocked && supportedCurrency.success && <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={editingAnother || !current || !usableRule(current) || pending?.source === 'current'}
            onClick={() => startEdit('current', current)}>Usar tarifa vigente</Button>
          <Button type="button" size="sm" variant="outline" disabled={editingAnother || pending?.source === 'manual'}
            onClick={() => startEdit('manual', pending?.rule ?? (usableRule(provider.rule) ? provider.rule : undefined))}>
            Editar tarifa para esta reserva
          </Button>
          {pending && !replacement && <Button type="button" size="sm" variant="ghost"
            onClick={() => onChange({ ...value, providerRate: undefined })}>Conservar tarifa guardada</Button>}
        </div>}
        {pending?.source === 'manual' && !cancelled && <CommissionRuleEditor
          value={pending.rule} allowBlank currencyLocked label={`Comisión de BAFT con ${provider.name}`}
          onChange={(rule) => onChange({ ...value, providerRate: { ...pending, rule, confirmZero: false } })} />}
        {pending?.rule.value === 0 && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={pending.confirmZero}
            onChange={(event) => onChange({ ...value, providerRate: { ...pending, confirmZero: event.target.checked } })} />
          Confirmo que BAFT no retiene comisión y el proveedor recibe el 100% de la base
        </label>}
      </fieldset>;
    })}
  </div>;
}
