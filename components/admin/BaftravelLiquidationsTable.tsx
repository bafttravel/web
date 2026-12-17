'use client';

import { Fragment, useId, useState, type ReactNode } from 'react';
import { ArrowDownLeft, ArrowUpRight, Buildings, CaretDown, ChartBar, ChartLineUp, CheckCircle, CircleHalf, Clock, Handshake, Hourglass, UserCircle, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { adminDateLabel } from '@/lib/admin/dates';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { liquidationPaymentLabels, summarizeBaftravelLiquidation, type LiquidationReservation } from '@/lib/operations/finance';
import { moneyMethodLabels, paymentPartsTotal } from '@/lib/operations/payment-allocation';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';
import { paymentColumns, type PaymentTable } from '@/lib/operations/payment-table';
import { PaymentHeaders, type PaymentSort } from './PaymentSort';
import SettlementActions, { type StartMovement } from './SettlementActions';

const amountLabel = (value: number | null, money: (amount: number) => string) => value === null ? 'Por revisar' : money(value);
type PaymentStatus = keyof typeof liquidationPaymentLabels;
const statusIcons = { payable: ArrowUpRight, receivable: ArrowDownLeft, partial: CircleHalf, settled: CheckCircle, review: WarningCircle, waiting: Hourglass, service: Clock, gain: ChartLineUp };
type Hotel = NonNullable<LiquidationReservation['hotel']>;
type Seller = NonNullable<LiquidationReservation['vendor']>;
type Provider = LiquidationReservation['providers'][number];

function Status({ status, party }: { status: PaymentStatus | 'receivable'; party?: 'provider' | 'hotel' | 'vendor' }) {
  const tone = status === 'waiting' && party === 'provider' ? 'service' : status;
  const Icon = statusIcons[tone];
  const waitingLabels = { provider: 'Servicio sin realizar', vendor: 'Pendiente de devengar', hotel: liquidationPaymentLabels.waiting };
  return <span className="liquidation-status" data-status={tone}>
    <Icon size={14} weight="bold" aria-hidden="true" />
    {status === 'receivable' ? 'Por cobrar' : status === 'waiting' && party ? waitingLabels[party] : liquidationPaymentLabels[status]}
  </span>;
}

export function LiquidationTotals({ buckets }: {
  buckets: { liquidations: LiquidationReservation[]; code: string; format: (amount: number) => string }[];
}) {
  const summaries = buckets.map(({ liquidations, code, format }) => ({ ...summarizeBaftravelLiquidation(liquidations), code, format }));
  const amounts = (key: 'payable' | 'receivable' | 'providersPayable' | 'hotelsPayable' | 'vendorsPayable' | 'commission') =>
    summaries.map(summary => <span className="block" key={summary.code}>{key === 'commission' && summary.count === summary.commissionNeedsReview
      ? `${summary.code} · Por revisar` : summary.format(summary[key])}</span>);
  const count = summaries.reduce((sum, item) => sum + item.count, 0);
  const calculated = summaries.reduce((sum, item) => sum + item.count - item.commissionNeedsReview, 0);
  const reservationCount = `${count} ${count === 1 ? 'reserva' : 'reservas'}`;
  const cards = [
    { id: 'payable', label: 'Por pagar ahora', value: amounts('payable'), icon: ArrowUpRight },
    { id: 'receivable', label: 'Por cobrar a hoteles', value: amounts('receivable'), icon: ArrowDownLeft },
    { id: 'review', label: 'Reservas por revisar', value: summaries.reduce((sum, item) => sum + item.needsReview, 0), icon: WarningCircle },
  ];
  return <section className="liquidation-summary" aria-label="Saldos de las liquidaciones listadas">
    <div className="liquidation-totals">
      {cards.map(({ id, label, value, icon: Icon }) => (
        <article key={id} data-tone={id} aria-label={label}>
          <span className="liquidation-total-main">
            <span className="liquidation-total-label"><Icon size={19} weight="bold" aria-hidden="true" />{label}</span>
            <strong>{value}</strong>
          </span>
          {id === 'payable' && <span className="liquidation-totals-breakdown">
            <span><Handshake aria-hidden="true" />Proveedores <b>{amounts('providersPayable')}</b></span>
            <span><Buildings aria-hidden="true" />Hoteles <b>{amounts('hotelsPayable')}</b></span>
            <span><UserCircle aria-hidden="true" />Vendedores <b>{amounts('vendorsPayable')}</b></span>
          </span>}
        </article>
      ))}
      <article data-tone="result" aria-label="Resultado BAFT">
        <div className="liquidation-total-main">
          <span className="liquidation-total-label"><ChartBar size={19} weight="bold" aria-hidden="true" />Resultado BAFT</span>
          <strong>{amounts('commission')}</strong>
          <span className="liquidation-total-action">
            {!calculated ? `${reservationCount} sin calcular`
              : calculated < count ? `Parcial · ${calculated} de ${reservationCount}` : reservationCount}
          </span>
        </div>
      </article>
    </div>
  </section>;
}

type Money = (amount: number) => string;

function Amount({ tone, label, value, date }: { tone: keyof typeof statusIcons; label: string; value: string; date?: string | null }) {
  const Icon = statusIcons[tone];
  const description = `${label}: ${value}${date ? ` · ${adminDateLabel(date)}` : ''}`;
  return <span className="liquidation-amount" data-tone={tone} title={description}>
    <Icon size={15} weight="bold" aria-hidden="true" /><span className="sr-only">{label}: </span>{value}
  </span>;
}

function HotelBalances({ hotel, money }: { hotel: Hotel; money: Money }) {
  return <>
    <Amount tone={hotel.payable === null ? 'review' : 'payable'} label="Por pagar al hotel" value={amountLabel(hotel.payable, money)} />
    <Amount tone={hotel.receivable === null ? 'review' : 'receivable'} label="Por cobrar al hotel" value={amountLabel(hotel.receivable, money)} />
  </>;
}

function hotelBalanceStatus(hotel: Hotel) {
  if (hotel.receivable === null) return 'review';
  if (hotel.status === 'settled' && hotel.receivable > 0) return 'receivable';
  return hotel.status;
}

function PartyAmounts({ item, money }: { item: Provider | Seller; money: Money }) {
  const { status, paid, payable, paymentDate, amount } = item;
  const showPaid = paid !== null && paid > 0;
  const tone = status === 'waiting' && 'rule' in item ? 'service' : status === 'partial' ? 'payable' : status;
  return <>
    {status === 'review' && amount !== null && amount !== paid && <Amount tone="review" label="Importe por revisar" value={money(amount)} />}
    {status !== 'review' && payable !== null && (payable > 0 || !showPaid) &&
      <Amount tone={tone} label={status === 'waiting' ? 'Aún no habilitado' : status === 'settled' ? 'Saldo' : 'Por pagar'} value={money(payable)} />}
    {showPaid && <Amount tone="settled" label="Pagado" value={money(paid)} date={paymentDate} />}
  </>;
}

function ReservationSettlement({ row, money, start }: { row: PaymentTable['liquidations'][number]; money: Money; start: StartMovement }) {
  const { providers, hotel, vendor } = row;
  const actions = { reservationId: row.reservationId, currency: row.book.code, start };
  const vendorMoney = vendor?.currency ? paymentMoneyFormatter(vendor.currency, true) : money;

  return <div className="liquidation-breakdown">
    <section aria-label="Proveedores de la reserva">
      <h3><Handshake size={18} aria-hidden="true" /> {providers.length === 1 ? 'Proveedor' : 'Proveedores'}</h3>
      {providers.length ? providers.map((provider) => <article key={provider.id}>
        <div className="liquidation-detail-party"><h4>{provider.name}</h4><Status status={provider.status} party="provider" /></div>
        <p>Comisión de BAFT: {providerRuleLabel(provider.rule)}{provider.commission !== null && ` · ${money(provider.commission)}`}</p>
        <div className="liquidation-balances">
          <PartyAmounts item={provider} money={money} />
          {!!provider.paymentExcess && <Amount tone="review" label="Pago excedente" value={money(provider.paymentExcess)} />}
        </div>
        <SettlementActions {...actions} participant="provider" partyId={provider.id} status={provider.status} payable={provider.payable} />
      </article>) : <p>Sin proveedor</p>}
    </section>
    {hotel && <section aria-label="Hotel de la reserva">
      <h3><Buildings size={18} aria-hidden="true" /> Hotel</h3>
      <article>
        <div className="liquidation-detail-party"><h4>{hotel.name}</h4><Status status={hotelBalanceStatus(hotel)} party="hotel" /></div>
        <p>{hotel.rates.map(({ method, rule, share }) =>
          `${moneyMethodLabels[method]} · ${providerRuleLabel(rule)}${share !== null && share !== paymentPartsTotal ? ` (${share / 100}% de la base)` : ''}`
        ).join(' / ') || 'Sin tarifa'}</p>
        <div className="liquidation-balances">
          <HotelBalances hotel={hotel} money={money} />
          {!!hotel.paymentExcess && <Amount tone="review" label="Pago excedente" value={money(hotel.paymentExcess)} />}
          {!!hotel.receiptExcess && <Amount tone="review" label="Cobro excedente" value={money(hotel.receiptExcess)} />}
        </div>
        <SettlementActions {...actions} participant="hotel" partyId={row.hotelId} status={hotel.status} payable={hotel.payable} receivable={hotel.receivable} />
      </article>
    </section>}
    {vendor && <section aria-label="Vendedor de la reserva">
      <h3><UserCircle size={18} aria-hidden="true" /> Vendedor</h3>
      <article>
        <div className="liquidation-detail-party"><h4>{vendor.name}</h4><Status status={vendor.status} party="vendor" /></div>
        <p>Comisión{vendor.rate && ` · ${providerRuleLabel({ ...vendor.rate, currency: vendor.currency })}`} · {amountLabel(vendor.baseCommission, vendorMoney)}</p>
        {!!vendor.bonusPercent && <>
          <p>Plus BAFT · {vendor.bonusPercent.toLocaleString('es-AR')}% de {amountLabel(vendor.bonusBase, money)} · {amountLabel(vendor.bonusAmount, vendorMoney)}</p>
          <strong>Total vendedor: {amountLabel(vendor.amount, vendorMoney)}</strong>
        </>}
        {!!vendor.paymentExcess && <Amount tone="review" label="Pago excedente" value={vendorMoney(vendor.paymentExcess)} />}
        <div className="liquidation-balances"><PartyAmounts item={vendor} money={vendorMoney} /></div>
        <SettlementActions {...actions} participant="vendor" partyId={vendor.id} status={vendor.status} payable={vendor.payable} />
      </article>
    </section>}
  </div>;
}

export default function BaftravelLiquidationsTable({ rows, sort, emptyMessage, viewDetail, start }: {
  start: StartMovement;
  rows: PaymentTable['liquidations'];
  sort: PaymentSort;
  emptyMessage: string;
  viewDetail: (row: LiquidationReservation) => ReactNode;
}) {
  const prefix = useId();
  const [expanded, setExpanded] = useState<string>();

  return <div className="admin-data-table admin-baftravel-liquidation-table overflow-x-auto">
    <table aria-label="Liquidaciones BAFT" role="table">
      <thead role="rowgroup"><tr role="row"><PaymentHeaders view="liquidaciones" {...sort} /></tr></thead>
      <tbody role="rowgroup">
        {rows.map((row) => {
          const { hotel, vendor, providers, reservationId, reservationCode } = row;
          const { format: money, code } = row.book;
          const provider = providers.length === 1 ? providers[0] : null;
          const key = `${code}:${reservationId}`;
          const isOpen = expanded === key;
          const detailId = `${prefix}-${key}`;
          return <Fragment key={key}>
            <tr role="row" className="liquidation-reservation-row" data-currency={code} data-expanded={isOpen}>
              <td role="cell" data-label="Fecha de excursión">{row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</td>
              <td role="cell" data-label="Reserva / pasajeros"><strong>{row.pax[0] || 'Sin informar'}</strong>
                <p className="admin-cell-secondary">{reservationCode} · {row.people} {row.people === 1 ? 'pasajero' : 'pasajeros'}</p>
                {row.pax.length > 1 && <p className="admin-cell-secondary">{row.pax.slice(1).join(', ')}</p>}
              </td>
              <td role="cell" data-label="Excursión / canal"><strong>{row.excursion}</strong><p className="admin-cell-secondary">{salesChannelLabel(row.channel)}</p></td>
              <td role="cell" data-label="Venta neta" className="admin-liquidation-amount">
                {row.total === null ? <Status status="review" /> : <strong>{money(row.total)}</strong>}
              </td>
              <td role="cell" data-label="Proveedores">{providers.length ? <>
                <p>{providers.map(({ name }) => name).join(' · ')}</p>
                {!provider || provider.commission === null ? <p className="admin-balance-review">Por revisar</p> : <>
                  <Amount tone={provider.payable === null ? 'review' : 'payable'} label="Por pagar al proveedor" value={amountLabel(provider.payable, money)} />
                  <Amount tone="gain" label="Ganancia bruta BAFT" value={money(provider.commission)} />
                </>}
              </> : 'Sin proveedor'}</td>
              <td role="cell" data-label="Hotel">{hotel ? <>
                <strong>{hotel.name}</strong>
                <HotelBalances hotel={hotel} money={money} />
              </> : 'Sin hotel'}</td>
              <td role="cell" data-label="Vendedor">{vendor ? <>
                <strong>{vendor.name}</strong>
                {!!vendor.bonusPercent && <div className="liquidation-vendor-bonus">
                  <span>Comisión: {amountLabel(vendor.baseCommission, money)}</span>
                  <span>Plus BAFT: {amountLabel(vendor.bonusAmount, money)}</span>
                  <strong>Total: {amountLabel(vendor.amount, money)}</strong>
                </div>}
                {(!vendor.bonusPercent || vendor.status === 'partial') && <div><PartyAmounts item={vendor} money={vendor.currency ? paymentMoneyFormatter(vendor.currency, true) : money} /></div>}
                <Status status={vendor.status} party="vendor" />
              </> : 'Sin vendedor'}</td>
              <td role="cell" data-label="Resultado BAFT" className="admin-liquidation-amount">{row.commission === null ? <Status status="review" /> : <strong data-result={row.commission < 0 ? 'loss' : 'gain'}>{money(row.commission)}</strong>}
                {row.commission !== null && !!row.total && <p className="admin-cell-secondary">{(100 * row.commission / row.total).toLocaleString('es-AR', { maximumFractionDigits: 2 })}% neto</p>}
                {row.commissionReviewReason && <p className="admin-balance-review">{row.commissionReviewReason}</p>}
              </td>
              <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
                <Button type="button" size="sm" variant="outline" aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined} title={isOpen ? 'Ocultar desglose' : 'Ver desglose'}
                  aria-label={`${isOpen ? 'Ocultar' : 'Ver'} desglose de la reserva ${reservationCode}`}
                  onClick={() => setExpanded(isOpen ? undefined : key)}>
                  <CaretDown size={14} aria-hidden="true" className={isOpen ? 'rotate-180' : undefined} /><span>{isOpen ? 'Ocultar' : 'Desglose'}</span>
                </Button>
                {viewDetail(row)}
              </div></td>
            </tr>
            {isOpen && <tr role="row" id={detailId} className="liquidation-expanded-row">
              <td role="cell" colSpan={paymentColumns.liquidaciones.length + 1}><ReservationSettlement row={row} money={money} start={start} /></td>
            </tr>}
          </Fragment>;
        })}
      </tbody>
    </table>
    {!rows.length && <p className="dash-empty">{emptyMessage}</p>}
  </div>;
}
