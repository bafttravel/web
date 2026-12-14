'use client';

import { Fragment, useId, useState, type ReactNode } from 'react';
import { Buildings, CaretDown, Handshake, UserCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { adminDateLabel } from '@/lib/admin/dates';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { liquidationPaymentLabels, type LiquidationReservation } from '@/lib/operations/finance';
import { moneyMethodLabels, paymentPartsTotal } from '@/lib/operations/payment-allocation';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';

const headings = ['Fecha de excursión', 'Reserva / pasajeros', 'Excursión / canal', 'Proveedores', 'Hotel', 'Vendedor', 'Venta neta', 'Resultado BAFT', 'Acciones'];
const amountLabel = (value: number | null, money: (amount: number) => string) => value === null ? 'Por revisar' : money(value);
type PaymentStatus = keyof typeof liquidationPaymentLabels;

function Status({ status, waitingLabel }: { status: PaymentStatus; waitingLabel?: string }) {
  return <span className="liquidation-status" data-status={status}>
    {status === 'waiting' && waitingLabel ? waitingLabel : liquidationPaymentLabels[status]}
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
        <div className="liquidation-detail-party"><h4>{provider.name}</h4><Status status={provider.status} waitingLabel="Servicio sin realizar" /></div>
        <p>{providerRuleLabel(provider.rule)}</p>
        <Values money={money} rows={[[ 'Costo acordado', provider.amount ], [ 'Pagado', provider.paid ], [ 'Por pagar', provider.payable ]]} />
        {!!provider.paymentExcess && <p>Pago excedente por revisar: {money(provider.paymentExcess)}.</p>}
        {provider.paymentDate && <p>Último pago: {adminDateLabel(provider.paymentDate)}</p>}
      </article>) : <p>Sin proveedor registrado. El costo queda por revisar.</p>}
    </section>
    <section aria-label="Hotel de la reserva">
      <h3><Buildings size={18} aria-hidden="true" /> Hotel</h3>
      {hotel ? <article>
        <div className="liquidation-detail-party"><h4>{hotel.name}</h4><Status status={hotel.status} /></div>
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
        <div className="liquidation-detail-party"><h4>{vendor.name}</h4><Status status={vendor.status} waitingLabel="Pendiente de devengar" /></div>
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
            <tr role="row" className="liquidation-reservation-row">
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
                <p className="admin-cell-secondary">Por pagar: {amountLabel(hotel.payable, money)}</p>
                <p className="admin-cell-secondary">Por cobrar: {amountLabel(hotel.receivable, money)}</p>
              </> : 'Sin hotel'}</td>
              <td role="cell" data-label="Vendedor">{vendor ? <>
                <strong>{vendor.name}</strong>
                <p className="admin-cell-secondary">{amountLabel(vendor.amount, vendor.currency ? paymentMoneyFormatter(vendor.currency) : money)}</p>
                <Status status={vendor.status} waitingLabel="Pendiente de devengar" />
              </> : 'Sin vendedor'}</td>
              <td role="cell" data-label="Venta neta" className="admin-liquidation-amount">{amountLabel(row.total, money)}</td>
              <td role="cell" data-label="Resultado BAFT" className="admin-liquidation-amount"><strong>{amountLabel(row.commission, money)}</strong>
                {row.commissionReviewReason && <p className="admin-balance-review">{row.commissionReviewReason}</p>}
              </td>
              <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
                <Button type="button" size="sm" variant="outline" aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined}
                  aria-label={`${isOpen ? 'Ocultar' : 'Ver'} desglose de la reserva ${reservationCode}`}
                  onClick={() => setExpanded(isOpen ? undefined : reservationId)}>
                  <CaretDown size={14} aria-hidden="true" className={isOpen ? 'rotate-180' : undefined} />{isOpen ? 'Ocultar' : 'Desglose'}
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
