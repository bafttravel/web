import { ArrowDownLeft, ArrowUpRight, Building2, ChartPie, Handshake, PencilLine, ReceiptText, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { adminDateTimeOrDateLabel } from '@/lib/admin/dates';
import { paymentMoneyFormatter } from '@/lib/admin/payments';
import type { FinanceReservationDetail } from '@/lib/operations/finance-detail';
import { moneyMethodLabels } from '@/lib/operations/payment-allocation';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';
import SettlementActions, { type StartMovement } from './SettlementActions';

type Props = {
  detail: FinanceReservationDetail;
  amount: (value: number | null) => string;
  editHotel?: () => void;
  start: StartMovement;
};

const percent = (value: number | null, base: number | null) =>
  value !== null && base !== null && base > 0 && Number.isFinite(value)
    ? `${(100 * value / base).toLocaleString('es-AR', { maximumFractionDigits: 2 })}%` : null;

function Summary({ detail }: Pick<Props, 'detail'>) {
  const { settlement, providers, hotel, referral, reservation, sale } = detail;
  if (!settlement) return null;
  const { total, result, providerCost, payable, partial, review } = settlement;
  const money = reservation?.currency ? paymentMoneyFormatter(reservation.currency) : null;
  const display = (value: number | null) => money && value !== null && Number.isSafeInteger(value) ? money(value) : 'Por revisar';
  const loss = result !== null && result < 0;
  const margin = percent(result, total);
  const hotelRule = hotel?.rates[0]?.rule;
  const hotelPercent = hotelRule?.type === 'percent' && hotel?.rates.every(({ rule }) =>
    rule?.type === 'percent' && rule.value === hotelRule.value) ? providerRuleLabel(hotelRule) : null;
  const adjusted = !!sale && (sale.adjustments.length > 0 || !!sale.refunded);
  type Line = { key: string; label: string; value: number | null; note?: string; deduction?: boolean; subtotal?: boolean; rate?: string };
  const lines: Line[] = (sale?.components ?? []).map(({ label, amount, net }) => ({
    key: 'component', label, value: amount,
    note: net != null && net !== amount ? `Neto proporcional: ${display(net)}` : undefined,
  }));
  lines.push({ key: adjusted ? 'original' : 'sale', label: 'Total de la venta', value: adjusted ? sale.baseTotal : total, subtotal: true,
    note: providers.length && settlement.extras > 0 && !lines.length ? `Adicionales incluidos en la venta neta: ${display(settlement.extras)}` : undefined });
  if (adjusted) {
    sale.adjustments.forEach(({ label, amount }) => lines.push({ key: 'adjustment', label, value: amount }));
    if (sale.refunded) lines.push({ key: 'refund', label: 'Reintegros', value: -sale.refunded });
    lines.push({ key: 'sale', label: 'Venta neta', value: total, subtotal: true });
  }
  const split = providers.some(p => p.services?.length);
  if (split) {
    for (const provider of providers) for (const service of provider.services ?? []) {
      const included = service.includedExtras?.length ? ` · Incluye ${service.includedExtras.join(', ')}` : '';
      lines.push({ key: 'provider', label: service.label, note: `${provider.name} · sobre ${display(service.net)}${included}`,
        rate: service.percent === null ? 'Fijo' : `${service.percent.toLocaleString('es-AR', { maximumFractionDigits: 4 })}%`,
        value: service.cost, deduction: true });
    }
    lines.push({ key: 'costs', label: 'Total costos de proveedores', value: providerCost, subtotal: true });
  } else if (providers.length) lines.push({ key: 'provider', label: 'Costo del proveedor', note: providers.map(p => p.name).join(' · '), value: providerCost, deduction: true });
  if (settlement.passThrough > 0) lines.push({ key: 'extras', label: 'Adicionales sin proveedor', value: settlement.passThrough, deduction: true });
  lines.push({ key: 'gross', label: 'Ganancia bruta BAFT', value: settlement.grossProfit, subtotal: true });
  if (hotel) lines.push({ key: 'hotel', label: 'Comisión del hotel', note: hotel.name, value: hotel.commission, deduction: true });
  if (referral) {
    lines.push({ key: 'vendor', label: 'Comisión del vendedor', note: referral.name, value: referral.baseCommission, deduction: true });
    if (referral.bonusPercent) lines.push({ key: 'bonus', label: 'Plus del vendedor', value: referral.bonusAmount, deduction: true,
      note: `${referral.bonusPercent.toLocaleString('es-AR')}% de ${display(referral.bonusBase)} de ganancia bruta` });
  }
  lines.push({ key: loss ? 'loss' : 'result', label: 'Resultado BAFT', value: result, subtotal: true });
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
      <header><h3>Distribución de la venta</h3></header>
      {total !== null && total > 0 && result !== null && !loss &&
        <div className="settlement-bar" aria-hidden="true">
          {lines.map(({ key, value, deduction }) => (deduction || key === 'result') && value !== null && value > 0 &&
            <span key={key} data-part={key} style={{ width: `${100 * value / total}%` }} />)}
        </div>}
      <dl className="settlement-shares">
        {lines.map(({ key, label, value, note, deduction, subtotal, rate }, index) => <div key={index} data-part={key} data-subtotal={subtotal}
          data-negative={value !== null && (deduction ? value > 0 : value < 0)}>
          <dt><span>{label}{note && <small>{note}</small>}</span></dt>
          <dd>{['component', 'original', 'adjustment', 'refund', 'result', 'loss'].includes(key) ? ''
            : key === 'hotel' && hotelPercent ? hotelPercent : rate ?? percent(value, total) ?? '—'}</dd>
          <dd>{display((deduction || key === 'costs') && value ? -value : value)}</dd>
        </div>)}
      </dl>
      {loss && total !== null && <p className="settlement-loss">Los costos{!providers.length && settlement.extras > 0 ? ', los adicionales' : ''} y las comisiones superan la venta neta en {display(-result)}.</p>}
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

export default function ReservationSettlement({ detail, amount, editHotel, start }: Props) {
  const { providers, hotel, referral, settlement, reservation } = detail;
  const actions = { reservationId: reservation?.id ?? '', currency: reservation?.currency ?? '', start };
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
    <Summary detail={detail} />
    {(providers.length > 0 || hotel || referral) && <h3>Saldos por participante</h3>}
    {providers.length > 0 && <section aria-label="Proveedores" className="settlement-providers">
      {providers.map(provider => <article key={provider.id} className="settlement-party" data-part="provider">
        <header><h4><Handshake size={18} aria-hidden="true" />Proveedor · {provider.name}</h4></header>
        {provider.services?.length ? provider.services.map((service, i) => <p key={i}>
          {service.label} · {service.percent === null ? `Comisión BAFT: ${providerRuleLabel(provider.rule)}` :
            `${service.percent.toLocaleString('es-AR')}% de ${amount(service.net)}`} · Costo: {amount(service.cost)}
        </p>) : <p>Comisión acordada para BAFT: {providerRuleLabel(provider.rule)}{provider.rateOrigin && ` · ${provider.rateOrigin}`}</p>}
        <Fields rows={[
          ['Comisión de BAFT', amount(provider.commission)], ['Costo del proveedor', amount(provider.cost)], ['Pagado', amount(provider.paid)],
        ]} />
        <dl className="settlement-balances"><Balance label="Saldo por pagar al proveedor" value={amount(provider.payable)} /></dl>
        {provider.servicePending && !!provider.payable && <p>El pago se habilita cuando el servicio figure como realizado.</p>}
        {!!provider.paymentExcess && <p className="finance-detail-review">Pago excedente por revisar: {amount(provider.paymentExcess)}</p>}
        {provider.payable === null && !detail.providerCostIssue && <p className="finance-detail-review">Revisá la moneda de los movimientos del proveedor.</p>}
        <SettlementActions {...actions} participant="provider" partyId={provider.id} status={provider.status} payable={provider.payable} />
      </article>)}
      {!settlement && detail.providerCostIssue && <p className="finance-detail-review">{detail.providerCostIssue}</p>}
    </section>}
    {hotel && <section className="settlement-party" data-part="hotel" aria-label={`Hotel · ${hotel.name}`}>
      <header>
        <h4><Building2 size={18} aria-hidden="true" />Hotel · {hotel.name}</h4>
        {editHotel && <Button type="button" variant="outline" size="sm" onClick={editHotel}><PencilLine aria-hidden="true" />Editar comisión</Button>}
      </header>
      <p>{hotelRate ? `Tarifa: ${hotelRate}` : 'Comisión del hotel'}
        {hotel.rates.length === 1 && hotel.rates[0].rule?.type === 'percent'
          ? ' sobre la venta neta' : hotelPercent && ` · ${hotelPercent} de la venta neta`}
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
      <SettlementActions {...actions} participant="hotel" partyId={hotel.id} status={hotel.status} payable={hotel.payable} receivable={hotel.receivable} />
      {hotel.rates.length > 0 && <details className="settlement-rates">
        <summary>Cómo se calculó la comisión</summary>
        {hotel.rates.map(({ method, rule, share }) => {
          const part = hotel.commissionParts.find(item => item.method === method);
          return <p key={method}>{moneyMethodLabels[method]}{share !== null && ` · ${share / 100}% de la venta neta`} · {providerRuleLabel(rule)}
            {part && <strong> · {amount(part.amount)}</strong>}</p>;
        })}
      </details>}
    </section>}
    {referral && <section className="settlement-party" data-part="vendor" aria-label="Comisión de vendedor">
      <header><h4><UserRound size={18} aria-hidden="true" />Vendedor referido · {referral.name}</h4></header>
      <p>{vendorRate && `Tarifa: ${vendorRate} · `}{referral.status}{!!referral.paidAt && ` · ${adminDateTimeOrDateLabel(referral.paidAt)}`}</p>
      {!!referral.bonusPercent && <Fields rows={[['Comisión habitual', amount(referral.baseCommission)],
        [`Plus BAFT · ${referral.bonusPercent.toLocaleString('es-AR')}% de ${amount(referral.bonusBase)}`, amount(referral.bonusAmount)]]} />}
      <Fields rows={[['Total vendedor', amount(referral.amount)], ['Pagado', amount(referral.paid)]]} />
      <dl className="settlement-balances"><Balance label="Saldo por pagar al vendedor" value={amount(referral.payable)} /></dl>
      {referral.waiting && <p>La comisión todavía no está habilitada para el pago.</p>}
      {referral.payable === null && <p className="finance-detail-review">Revisá el importe, la moneda y el estado de la comisión del vendedor.</p>}
      {!!referral.paymentExcess && <p className="finance-detail-review">Pago excedente: {amount(referral.paymentExcess)}</p>}
      <SettlementActions {...actions} participant="vendor" partyId={referral.id} status={referral.paymentStatus} payable={referral.payable} />
    </section>}
  </div>;
}
