'use client';

import type { Reservation } from '@/components/landing-reserva/types';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import { providerCostIssueLabels, reservationFinancials } from '@/lib/operations/calculations';
import { selectedAddonRates } from '@/lib/operations/addon-rates';
import { serviceCatalog, type ServiceInfo } from './ReservationAddonServices';
import { EMPTY_RESERVATION_OPERATIONS } from '@/lib/operations/types';
import { currencyCode } from '@/lib/operations/currency';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { providerRatesRevision, providerRuleLabel, type ReservationOperationDraft } from '@/lib/operations/reservation-provider';
import { currencySchema } from '@/lib/operations/schemas';
import { reservationServiceExecuted } from '@/lib/reservas/business-status';
import ReservationProviderField, { type ReservationCatalogState } from './ReservationProviderField';

export default function ReservationProviderEditor({ reservation, payments, value, onChange, catalog, serviceInfo }: {
  serviceInfo?: ServiceInfo;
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
  const sale = {
    id: reservation.id, date: reservation.date, people: reservation.people, status: reservation.status, currency,
    amountTotal: reservation.amountTotal, baseSubtotalAmount: reservation.baseSubtotalAmount, extrasTotalAmount: reservation.extrasTotalAmount,
    selectedExtras: reservation.selectedExtras, operations: reservation.operations,
  };
  const records = payments.map(({ id, method, status, currency, amount, movementType, includedInTotal, correctedBy }) => ({
    id, method, status, currency, amount, movementType, includedInTotal, correctedBy: correctedBy ?? undefined, reservationId: reservation.id,
  }));
  const current = reservationFinancials(sale, records);

  const choices = multiple ? { ...catalog, providers: catalog.providers.filter(({ id }) => assigned.some((p) => p.providerId === id)) } : catalog;
  const replacement = choices.providers.find((provider) => provider.id === value.providerId);
  const list = replacement ? [{ providerId: replacement.id, name: replacement.name, rule: replacement.rule }] : multiple ? [] : assigned;
  const edit = value.providerRate;
  const packageId = reservation.packageId || reservation.experienceId;
  const { parties, excursions } = serviceCatalog(serviceInfo);
  for (const item of catalog.addonProviders ?? []) parties.set(item.providerId,
    { id: item.providerId, name: item.name, kind: 'provider', active: item.active !== false });
  const proposed = replacement ? reservationFinancials({ ...sale, operations: {
    ...EMPTY_RESERVATION_OPERATIONS, version: 1, sellerHotelName: '', pickupHotelName: '', commissions: null,
    ...reservation.operations, costsComplete: !replacement.zeroCommissionUnconfirmed,
    providers: [{ providerId: replacement.id, name: replacement.name, rule: replacement.rule ?? null }],
    addonProviders: selectedAddonRates(sale.selectedExtras, packageId, { providerId: replacement.id, name: replacement.name },
      catalog.addonProviders, excursions, { parties, previous: sale.operations?.addonProviders }),
  } }, records) : current;
  const { mainNet: netSale, allocation } = proposed;
  const previous = current.providers[0];

  return <div className="space-y-3">
    <ReservationProviderField catalog={choices} value={value.providerId} existing={assigned} disabled={selectionLocked || !supportedCurrency.success}
      onChange={(providerId) => {
        const selected = choices.providers.find((provider) => provider.id === providerId);
        if (!selected || (assigned.length === 1 && assigned[0].providerId === selected.id)) {
          onChange({ ...value, providerId: undefined, providerName: undefined, providerRate: undefined });
          return;
        }
        onChange({ ...value, providerId: selected.id, providerName: selected.name, providerRate: selected.rule ? {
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
      return <fieldset key={provider.providerId} className="space-y-3 rounded-xl border border-slate-200 p-4">
        <legend className="px-1 text-sm font-semibold">Tarifa · {provider.name || 'Proveedor sin nombre'}</legend>
        <p className="text-sm">{allocation ? 'Base con tarifa habitual' : 'Venta neta'}: <strong>{costLabel(netSale)}</strong></p>
        {allocation?.lines.map(({ term, service }) => <p key={term.index} className="text-sm">
          {service.label} · {term.name}{service.percent !== null && ` (${service.percent}%)`}: {costLabel(service.cost)}
        </p>)}
        {!multiple && previous && <p className="text-sm">Comisión de BAFT: <strong>{costLabel(previous.commission)}</strong> · Costo del proveedor: <strong>{costLabel(previous.amount)}</strong></p>}
        {pending && <p className="text-sm">BAFT retiene: <strong>{costLabel(proposed.providers[0].commission)}</strong> · Nuevo costo: <strong>{costLabel(proposed.providers[0].amount)}</strong></p>}
        {proposed.providerCostIssue && <p className="text-sm text-amber-900">{providerCostIssueLabels[proposed.providerCostIssue]}</p>}
        <p className="text-sm text-slate-600">Comisión vigente: {provider.rule ? providerRuleLabel(provider.rule) : `Por revisar · falta la tarifa en ${currency}`}</p>
        {replacement?.zeroCommissionUnconfirmed && <p className="text-sm text-amber-900">Confirmá la comisión cero en la excursión antes de guardar.</p>}
      </fieldset>;
    })}
  </div>;
}
