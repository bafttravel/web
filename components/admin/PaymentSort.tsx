import { ArrowDown, ArrowUp, ArrowsDownUp } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import type { PaymentView } from '@/lib/admin/payments';
import { paymentColumnLabel, paymentColumns, type PaymentOrder } from '@/lib/operations/payment-table';

export type PaymentSort = { order: PaymentOrder; setOrder: (order: PaymentOrder) => void };

export function PaymentOrderSelect({ view, order, setOrder }: PaymentSort & { view: PaymentView }) {
  return <label className="payment-order"><span><ArrowsDownUp aria-hidden="true" />Orden</span>
    <select aria-label="Orden" value={order} onChange={event => setOrder(event.target.value as PaymentOrder)}>
      <option value="default" title="Más recientes primero">↓ Fecha de reserva</option>
      {paymentColumns[view].map(key => <optgroup label={paymentColumnLabel(key)} key={key}>
        <option value={`${key}:asc`}>↑ ASC · {paymentColumnLabel(key)}</option>
        {key !== 'created' && <option value={`${key}:desc`}>↓ DESC · {paymentColumnLabel(key)}</option>}
      </optgroup>)}
    </select>
  </label>;
}

export function PaymentHeaders({ view, order, setOrder, selection }: PaymentSort & { view: PaymentView; selection?: ReactNode }) {
  return <>{paymentColumns[view].map(key => {
    const asc = order === `${key}:asc`;
    const desc = order === `${key}:desc` || (order === 'default' && key === 'created');
    const Icon = asc ? ArrowUp : desc ? ArrowDown : ArrowsDownUp;
    const label = paymentColumnLabel(key);
    const button = <button type="button" className="payment-sort" aria-label={`Ordenar por ${label}`} title={`Ordenar por ${label} · ${asc ? 'Descendente' : 'Ascendente'}`}
      onClick={() => setOrder(key === 'created' && asc ? 'default' : `${key}:${asc ? 'desc' : 'asc'}`)}>
      {label}<Icon size={14} weight="bold" aria-hidden="true" />
    </button>;
    return <th scope="col" role="columnheader" key={key} data-column={key} aria-label={label} aria-sort={asc ? 'ascending' : desc ? 'descending' : undefined}>
      {key === 'created' && selection ? <div className="payment-date-selection">{selection}{button}</div> : button}
    </th>;
  })}<th scope="col" role="columnheader">Acciones</th></>;
}
