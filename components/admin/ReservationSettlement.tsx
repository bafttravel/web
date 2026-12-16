import { ArrowDownLeft, ArrowUpRight, Building2, ChartPie, Handshake, PencilLine, ReceiptText, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { adminDateTimeOrDateLabel } from '@/lib/admin/dates';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import type { FinanceReservationDetail } from '@/lib/operations/finance-detail';
import { moneyMethodLabels } from '@/lib/operations/payment-allocation';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';

type Props = {
  detail: FinanceReservationDetail;
  amount: (value: number | null) => string;
  editHotel?: () => void;
};

const percent = (value: number | null, base: number | null) =>
  value !== null && base !== null && base > 0 && Number.isFinite(value)
    ? `${(100 * value / base).toLocaleString('es-AR', { maximumFractionDigits: 2 })}%` : null;

function Summary({ detail, amount }: Pick<Props, 'detail' | 'amount'>) {
  const { settlement, providers, hotel, referral, reservation, sale } = detail;
  if (!settlement) return null;
  const { total, result, providerCost, payable, partial, review, base } = settlement;
  const money = reservation?.currency ? paymentMoneyFormatter(reservation.currency) : null;
  const display = (value: number | null) => money && value !== null && Number.isSafeInteger(value) ? money(value) : 'Por revisar';
  const loss = result !== null && result < 0;
  const margin = percent(result, total);
  const gross = providers.length === 1 ? providers[0].commission : null;
  const grossRate = percent(gross, base);
  const items = [
    ...(!providers.length && settlement.extras > 0 ? [{ key: 'extras', label: 'Adicionales sin margen', value: settlement.extras }] : []),
    ...(providers.length ? [{ key: 'provider', label: 'Costo del proveedor', value: providerCost }] : []),
    ...(hotel ? [{ key: 'hotel', label: 'Comisión del hotel', value: hotel.commission }] : []),
    ...(referral ? [{ key: 'vendor', label: 'Comisión del vendedor', value: referral.amount }] : []),
    { key: loss ? 'loss' : 'result', label: 'Resultado BAFT', value: result },
  ];
  const waiting = providers.some(provider => provider.servicePending && provider.payable) || referral?.waiting;
  const cards = [
    { key: 'sale', label: 'Venta neta', value: total, icon: ReceiptText,
      note: sale?.refunded ? `Reintegros: ${display(sale.refunded)}` : 'Total de la reserva' },
    ...(providers.length || hotel || referral ? [
      { key: 'payable', label: 'Por pagar', value: payable, icon: ArrowUpRight,
        note: partial ? payable === null ? 'Datos incompletos' : 'Parcial · faltan saldos' : waiting ? 'Incluye pagos no habilitados' : 'Saldo pendiente' },
    ] : []),
    ...(hotel ? [{ key: 'receivable', label: 'Por cobrar', value: hotel.receivable, icon: ArrowDownLeft, note: 'Del hotel a BAFT' }] : []),
    { key: loss ? 'loss' : 'result', label: 'Resultado BAFT', value: result, icon: ChartPie,
      note: margin ? `${margin} de la venta neta` : result === null ? 'Datos incompletos' : 'Venta neta en cero' },
  ];
  return <section className="settlement-summary" aria-label="Resumen económico">
    {settlement.estimate && <p className="finance-detail-review">Estimación de una reserva sin confirmar.</p>}
    <dl className="settlement-totals">
      {cards.map(({ key, label, value, icon: Icon, note }) => <div key={key} data-part={key}>
        <dt><Icon size={16} aria-hidden="true" />{label}</dt>
        <dd>{display(value)}</dd>
        <dd>{note}</dd>
      </div>)}
    </dl>
    <section className="settlement-split" aria-label="Distribución de la venta">
      {sale && (sale.adjustments.length > 0 || !!sale.refunded) && <details className="settlement-rates mb-2">
        <summary>Cómo se calculó la venta neta</summary>
        <dl className="settlement-price">
          <div><dt>Importe original</dt><dd>{display(sale.baseTotal)}</dd></div>
          {sale.adjustments.map(({ label, amount }, index) => <div key={index}><dt>{label}</dt><dd>{display(amount)}</dd></div>)}
          {!!sale.refunded && <div><dt>Reintegros</dt><dd>{display(-sale.refunded)}</dd></div>}
          <div><dt>Venta neta</dt><dd>{display(total)}</dd></div>
        </dl>
      </details>}
      <header><h3>Distribución de la venta</h3><span>Porcentajes sobre la venta neta</span></header>
      {total !== null && total > 0 && result !== null && !loss &&
        <div className="settlement-bar" aria-hidden="true">
          {items.map(({ key, value }) => value !== null && value > 0 &&
            <span key={key} data-part={key} style={{ width: `${100 * value / total}%` }} />)}
        </div>}
      <dl className="settlement-shares">
        {items.map(({ key, label, value }) => <div key={key} data-part={key}>
          <dt>{label}</dt><dd>{percent(value, total) ?? '—'}</dd><dd>{display(value)}</dd>
        </div>)}
      </dl>
      {providerCost !== null && providers.length === 1 && settlement.extras > 0 && <p className="settlement-gross">
        El costo del proveedor incluye <strong>{display(settlement.extras)}</strong> de adicionales sin margen.
      </p>}
      {gross !== null && <p className="settlement-gross">
        Comisión bruta de BAFT: <strong>{amount(gross)}</strong>{grossRate && <> · {grossRate} sobre la base de la excursión ({amount(base)})</>}.
      </p>}
      {loss && total !== null && <p className="settlement-loss">Los costos y las comisiones superan la venta neta{!providers.length && settlement.extras > 0 ? ' sin adicionales' : ''} en {display(-result)}.</p>}
      {review && <p className="finance-detail-review">{review}</p>}
    </section>
  </section>;
}

function Fields({ rows }: { rows: [string, string][] }) {
  return <dl className="settlement-fields">
    {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

function Balance({ label, value, incoming = false }: { label: string; value: string; incoming?: boolean }) {
  const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
  return <div className="settlement-balance" data-part={incoming ? 'receivable' : 'payable'}>
    <dt><Icon size={15} aria-hidden="true" />{label}</dt><dd>{value}</dd>
  </div>;
}

export default function ReservationSettlement({ detail, amount, editHotel }: Props) {
  const { providers, hotel, referral, settlement } = detail;
  const hotelRate = hotel?.rates.length === 1 ? providerRuleLabel(hotel.rates[0].rule) : null;
  const hotelPercent = percent(hotel?.commission ?? null, settlement?.base ?? null);
  const hotelRows: [string, string][] = hotel ? [
    ['Comisión del hotel', amount(hotel.commission)],
    ['Cobrado por el hotel', amount(hotel.collected)],
    ['Comisión retenida', amount(hotel.retained)],
    ['Entregado a BAFT', amount(hotel.received)],
    ['Pagado al hotel', amount(hotel.paid)],
  ] : [];
  if (hotel?.compensatedPayable) hotelRows.push(['Compensado por pagar', amount(hotel.compensatedPayable)]);
  if (hotel?.compensatedReceivable) hotelRows.push(['Compensado por cobrar', amount(hotel.compensatedReceivable)]);
  const vendorRate = referral?.rate ? providerRuleLabel({ ...referral.rate, currency: referral.currency }) : null;
  return <div className="reservation-settlement">
    <Summary detail={detail} amount={amount} />
    {(providers.length > 0 || hotel || referral) && <h3>Saldos por participante</h3>}
    {providers.length > 0 && <section aria-label="Proveedores" className="settlement-providers">
      {providers.map(provider => <article key={provider.id} className="settlement-party" data-part="provider">
        <header><h4><Handshake size={18} aria-hidden="true" />Proveedor · {provider.name}</h4></header>
        <p>Comisión acordada para BAFT: {providerRuleLabel(provider.rule)}{provider.rateOrigin && ` · ${provider.rateOrigin}`}</p>
        <Fields rows={[
          ['Comisión de BAFT', amount(provider.commission)], ['Costo del proveedor', amount(provider.cost)], ['Pagado', amount(provider.paid)],
        ]} />
        <dl className="settlement-balances"><Balance label="Saldo por pagar al proveedor" value={amount(provider.payable)} /></dl>
        {provider.servicePending && !!provider.payable && <p>El pago se habilita cuando el servicio figure como realizado.</p>}
        {!!provider.paymentExcess && <p className="finance-detail-review">Pago excedente por revisar: {amount(provider.paymentExcess)}</p>}
        {provider.payable === null && !detail.providerCostIssue && <p className="finance-detail-review">Revisá la moneda de los movimientos del proveedor.</p>}
      </article>)}
      {!settlement && detail.providerCostIssue && <p className="finance-detail-review">{detail.providerCostIssue}</p>}
    </section>}
    {hotel && <section className="settlement-party" data-part="hotel" aria-label={`Hotel · ${hotel.name}`}>
      <header>
        <h4><Building2 size={18} aria-hidden="true" />Hotel · {hotel.name}</h4>
        {editHotel && <Button type="button" variant="outline" size="sm" onClick={editHotel}><PencilLine aria-hidden="true" />Editar comisión</Button>}
      </header>
      <p>{hotelRate ? `Tarifa: ${hotelRate}` : 'Comisión del hotel'}
        {hotelPercent && hotelPercent !== hotelRate && ` · ${hotelPercent} de la base de excursión`}
        {hotel.rateOrigin && ` · ${hotel.rateOrigin}`}</p>
      <Fields rows={hotelRows} />
      <dl className="settlement-balances">
        <Balance label="Saldo por pagar al hotel" value={amount(hotel.payable)} />
        <Balance label="Saldo por recibir del hotel" value={amount(hotel.receivable)} incoming />
      </dl>
      {(hotel.receivable === null || hotel.payable === null) &&
        <p className="finance-detail-review">Revisá la comisión del hotel y la moneda de sus movimientos.</p>}
      {!!hotel.paymentExcess && <p className="finance-detail-review">Pago excedente por revisar: {amount(hotel.paymentExcess)}</p>}
      {!!hotel.receiptExcess && <p className="finance-detail-review">Entrega excedente por revisar: {amount(hotel.receiptExcess)}</p>}
      {hotel.rates.length > 0 && <details className="settlement-rates">
        <summary>Cómo se calculó la comisión</summary>
        {hotel.rates.map(({ method, rule, share }) => {
          const part = hotel.commissionParts.find(item => item.method === method);
          return <p key={method}>{moneyMethodLabels[method]}{share !== null && ` · ${share / 100}% de la base`} · {providerRuleLabel(rule)}
            {part && <strong> · {amount(part.amount)}</strong>}</p>;
        })}
      </details>}
    </section>}
    {referral && <section className="settlement-party" data-part="vendor" aria-label="Comisión de vendedor">
      <header><h4><UserRound size={18} aria-hidden="true" />Vendedor referido · {referral.name}</h4></header>
      <p>{vendorRate && `Tarifa: ${vendorRate} · `}{referral.status}{!!referral.paidAt && ` · ${adminDateTimeOrDateLabel(referral.paidAt)}`}</p>
      <Fields rows={[['Comisión del vendedor', amount(referral.amount)], ['Pagado', amount(referral.paid)]]} />
      <dl className="settlement-balances"><Balance label="Saldo por pagar al vendedor" value={amount(referral.payable)} /></dl>
      {referral.waiting && <p>La comisión todavía no está habilitada para el pago.</p>}
      {referral.payable === null && <p className="finance-detail-review">Revisá el importe, la moneda y el estado de la comisión del vendedor.</p>}
    </section>}
  </div>;
}
