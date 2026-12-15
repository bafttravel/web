'use client';

import { Fragment, useId, useState, type ReactNode } from 'react';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Buildings, CaretDown, CheckCircle, CircleHalf, Clock, Handshake, Hourglass, UserCircle, WarningCircle, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { adminDateLabel } from '@/lib/admin/dates';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { liquidationPaymentLabels, summarizeBaftravelLiquidation, type LiquidationReservation } from '@/lib/operations/finance';
import { moneyMethodLabels, paymentPartsTotal } from '@/lib/operations/payment-allocation';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';

const headings = ['Fecha de excursión', 'Reserva / pasajeros', 'Excursión / canal', 'Proveedores', 'Hotel', 'Vendedor', 'Venta neta', 'Resultado BAFT', 'Acciones'];
const amountLabel = (value: number | null, money: (amount: number) => string) => value === null ? 'Por revisar' : money(value);
type PaymentStatus = keyof typeof liquidationPaymentLabels;
const statusIcons = { payable: ArrowUpRight, partial: CircleHalf, settled: CheckCircle, review: WarningCircle, waiting: Hourglass, service: Clock };

function Status({ status, party }: { status: PaymentStatus; party: 'provider' | 'hotel' | 'vendor' }) {
  const tone = status === 'waiting' && party === 'provider' ? 'service' : status;
  const Icon = statusIcons[tone];
  const waitingLabels = { provider: 'Servicio sin realizar', vendor: 'Pendiente de devengar', hotel: liquidationPaymentLabels.waiting };
  return <span className="liquidation-status" data-status={tone}>
    <Icon size={14} weight="bold" aria-hidden="true" />
    {status === 'waiting' ? waitingLabels[party] : liquidationPaymentLabels[status]}
  </span>;
}

export function LiquidationTotals({ rows, money, state, onStateChange }: {
  rows: LiquidationReservation[];
  money: (amount: number) => string;
  state: string;
  onStateChange: (state: string) => void;
}) {
  const summary = summarizeBaftravelLiquidation(rows);
  const cards = [
    { id: 'payable', label: 'Por pagar ahora', value: money(summary.payable), icon: ArrowUpRight, action: 'Ver pagos' },
    { id: 'receivable', label: 'Por cobrar a hoteles', value: money(summary.receivable), icon: ArrowDownLeft, action: 'Ver cobros' },
    { id: 'review', label: 'Reservas por revisar', value: summary.needsReview, icon: WarningCircle, action: 'Ver reservas' },
  ];
  return <section className="liquidation-summary" aria-label="Saldos de las liquidaciones listadas">
    <div className="liquidation-totals">
      {cards.map(({ id, label, value, icon: Icon, action }) => {
        const active = state === id;
        return <button key={id} type="button" data-tone={id} aria-pressed={active}
          onClick={() => onStateChange(active ? 'all' : id)}>
          <span className="liquidation-total-main">
            <span className="liquidation-total-label"><Icon size={19} weight="bold" aria-hidden="true" />{label}</span>
            <strong>{value}</strong>
            <span className="liquidation-total-action">{active ? <>Quitar filtro <X aria-hidden="true" /></> : <>{action} <ArrowRight aria-hidden="true" /></>}</span>
          </span>
          {id === 'payable' && <span className="liquidation-totals-breakdown">
            <span><Handshake aria-hidden="true" />Proveedores <b>{money(summary.providersPayable)}</b></span>
            <span><Buildings aria-hidden="true" />Hoteles <b>{money(summary.hotelsPayable)}</b></span>
            <span><UserCircle aria-hidden="true" />Vendedores <b>{money(summary.vendorsPayable)}</b></span>
          </span>}
        </button>;
      })}
    </div>
  </section>;
}

function HotelAmount({ direction, value }: { direction: 'payable' | 'receivable'; value: string }) {
  const label = direction === 'payable' ? 'Por pagar al hotel' : 'Por cobrar al hotel';
  const Icon = direction === 'payable' ? ArrowUpRight : ArrowDownLeft;
  return <span className="liquidation-hotel-amount" data-tone={direction} title={`${label}: ${value}`}>
    <Icon size={15} weight="bold" aria-hidden="true" /><span className="sr-only">{label}: </span>{value}
  </span>;
}

function Values({ rows, money }: { rows: [string, number | null][]; money: (amount: number) => string }) {
  return <dl className="liquidation-detail-values">
    {rows.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{amountLabel(amount, money)}</dd></div>)}
  </dl>;
}

function ReservationSettlement({ row, money }: { row: LiquidationReservation; money: (amount: number) => string }) {
  const { providers, hotel, vendor } = row;
  const vendorMoney = vendor?.currency ? paymentMoneyFormatter(vendor.currency) : money;

  return <div className="liquidation-breakdown">
    <section aria-label="Proveedores de la reserva">
      <h3><Handshake size={18} aria-hidden="true" /> Proveedores</h3>
      {providers.length ? providers.map((provider) => <article key={provider.id}>
        <div className="liquidation-detail-party"><h4>{provider.name}</h4><Status status={provider.status} party="provider" /></div>
        <p>{providerRuleLabel(provider.rule)}</p>
        <Values money={money} rows={[[ 'Costo acordado', provider.amount ], [ 'Pagado', provider.paid ], [ 'Por pagar', provider.payable ]]} />
        {!!provider.paymentExcess && <p>Pago excedente por revisar: {money(provider.paymentExcess)}.</p>}
        {provider.paymentDate && <p>Último pago: {adminDateLabel(provider.paymentDate)}</p>}
      </article>) : <p>Sin proveedor registrado. El costo queda por revisar.</p>}
    </section>
    <section aria-label="Hotel de la reserva">
      <h3><Buildings size={18} aria-hidden="true" /> Hotel</h3>
      {hotel ? <article>
        <div className="liquidation-detail-party"><h4>{hotel.name}</h4><Status status={hotel.status} party="hotel" /></div>
        {hotel.rates.length ? <ul className="liquidation-rates">
          {hotel.rates.map(({ method, rule, share }) => <li key={method}>
            <strong>{moneyMethodLabels[method]}</strong> · {providerRuleLabel(rule)}
            {share !== null && share !== paymentPartsTotal && ` · ${share / 100} % de la base`}
          </li>)}
        </ul> : <p>Condición de comisión sin informar.</p>}
        <Values money={money} rows={[
          ['Comisión del hotel', hotel.amount], ['Retenido por el hotel', hotel.retained],
          ['Pagado por BAFT', hotel.paid], ['Compensado a favor del hotel', hotel.compensatedPayable],
          ['Por pagar al hotel', hotel.payable], ['Cobrado por el hotel', hotel.collected],
          ['Entregado a BAFT', hotel.received], ['Compensado a favor de BAFT', hotel.compensatedReceivable],
          ['Por cobrar al hotel', hotel.receivable],
        ]} />
        {!!hotel.paymentExcess && <p>Pago excedente por revisar: {money(hotel.paymentExcess)}.</p>}
        {!!hotel.receiptExcess && <p>Entrega excedente por revisar: {money(hotel.receiptExcess)}.</p>}
        {hotel.paymentDate && <p>Último pago: {adminDateLabel(hotel.paymentDate)}</p>}
        {hotel.receiptDate && <p>Última entrega a BAFT: {adminDateLabel(hotel.receiptDate)}</p>}
      </article> : <p>Sin hotel vendedor vinculado.</p>}
    </section>
    <section aria-label="Vendedor de la reserva">
      <h3><UserCircle size={18} aria-hidden="true" /> Vendedor</h3>
      {vendor ? <article>
        <div className="liquidation-detail-party"><h4>{vendor.name}</h4><Status status={vendor.status} party="vendor" /></div>
        <p>{vendor.rate ? providerRuleLabel({ ...vendor.rate, currency: vendor.currency }) : 'Condición de comisión sin informar.'}
          {vendor.currency && ` · ${vendor.currency}`}</p>
        <Values money={vendorMoney} rows={[
          ['Comisión del vendedor', vendor.amount], ['Pagado', vendor.paid],
          [vendor.status === 'waiting' ? 'Pendiente de devengar' : 'Por pagar', vendor.payable],
        ]} />
        {vendor.paymentDate && <p>Fecha de pago: {adminDateLabel(vendor.paymentDate)}</p>}
      </article> : <p>Sin vendedor vinculado.</p>}
    </section>
  </div>;
}

export default function BaftravelLiquidationsTable({ rows, money, emptyMessage, viewDetail }: {
  rows: LiquidationReservation[];
  money: (amount: number) => string;
  emptyMessage: string;
  viewDetail: (row: LiquidationReservation) => ReactNode;
}) {
  const prefix = useId();
  const [expanded, setExpanded] = useState<string>();

  return <div className="admin-data-table admin-baftravel-liquidation-table overflow-x-auto">
    <table aria-label="Liquidaciones BAFT" role="table">
      <thead role="rowgroup"><tr role="row">{headings.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
      <tbody role="rowgroup">
        {rows.map((row) => {
          const { hotel, vendor, reservationId, reservationCode } = row;
          const isOpen = expanded === reservationId;
          const detailId = `${prefix}-${reservationId}`;
          return <Fragment key={reservationId}>
            <tr role="row" className="liquidation-reservation-row" data-expanded={isOpen}>
              <td role="cell" data-label="Fecha de excursión">{row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</td>
              <td role="cell" data-label="Reserva / pasajeros"><strong>{row.pax[0] || 'Sin informar'}</strong>
                <p className="admin-cell-secondary">{reservationCode} · {row.people} {row.people === 1 ? 'pasajero' : 'pasajeros'}</p>
                {row.pax.length > 1 && <p className="admin-cell-secondary">{row.pax.slice(1).join(', ')}</p>}
              </td>
              <td role="cell" data-label="Excursión / canal"><strong>{row.excursion}</strong><p className="admin-cell-secondary">{salesChannelLabel(row.channel)}</p></td>
              <td role="cell" data-label="Proveedores">
                <p>{row.providers.map(({ name }) => name).join(' · ') || 'Sin proveedor'}</p>
                <strong className="admin-liquidation-amount">{amountLabel(row.providerCost, money)}</strong>
              </td>
              <td role="cell" data-label="Hotel">{hotel ? <>
                <strong>{hotel.name}</strong>
                <HotelAmount direction="payable" value={amountLabel(hotel.payable, money)} />
                <HotelAmount direction="receivable" value={amountLabel(hotel.receivable, money)} />
              </> : 'Sin hotel'}</td>
              <td role="cell" data-label="Vendedor">{vendor ? <>
                <strong>{vendor.name}</strong>
                <p className="admin-cell-secondary liquidation-vendor-amount">{amountLabel(vendor.amount, vendor.currency ? paymentMoneyFormatter(vendor.currency) : money)}</p>
                <Status status={vendor.status} party="vendor" />
              </> : 'Sin vendedor'}</td>
              <td role="cell" data-label="Venta neta" className="admin-liquidation-amount">{amountLabel(row.total, money)}</td>
              <td role="cell" data-label="Resultado BAFT" className="admin-liquidation-amount"><strong>{amountLabel(row.commission, money)}</strong>
                {row.commissionReviewReason && <p className="admin-balance-review">{row.commissionReviewReason}</p>}
              </td>
              <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
                <Button type="button" size="sm" variant="outline" aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined} title={isOpen ? 'Ocultar desglose' : 'Ver desglose'}
                  aria-label={`${isOpen ? 'Ocultar' : 'Ver'} desglose de la reserva ${reservationCode}`}
                  onClick={() => setExpanded(isOpen ? undefined : reservationId)}>
                  <CaretDown size={14} aria-hidden="true" className={isOpen ? 'rotate-180' : undefined} /><span>{isOpen ? 'Ocultar' : 'Desglose'}</span>
                </Button>
                {viewDetail(row)}
              </div></td>
            </tr>
            {isOpen && <tr role="row" id={detailId} className="liquidation-expanded-row">
              <td role="cell" colSpan={headings.length}><ReservationSettlement row={row} money={money} /></td>
            </tr>}
          </Fragment>;
        })}
      </tbody>
    </table>
    {!rows.length && <p className="dash-empty">{emptyMessage}</p>}
  </div>;
}
