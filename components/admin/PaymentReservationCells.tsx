import type { ReactNode } from 'react';
import { adminDateLabel } from '@/lib/admin/dates';
import { paymentColumnLabel, type PaymentReservationFields } from '@/lib/operations/payment-table';

export default function PaymentReservationCells({ fields, selection, grouped = false }: {
  fields: PaymentReservationFields; selection?: ReactNode; grouped?: boolean;
}) {
  const { created, date, to, dateNote, reservation, pax, people, excursion, channelLabel, count } = fields;
  const passengers = people == null ? null : `${people} ${people === 1 ? 'pasajero' : 'pasajeros'}`;
  return <>
    <td role="cell" className="payment-date" data-label={paymentColumnLabel('created')}>
      <div className={selection ? 'payment-date-selection' : undefined}>
        {selection}<span title={grouped ? 'Última reserva del grupo' : undefined}>{adminDateLabel(created)}</span>
      </div>
    </td>
    <td role="cell" className="payment-date" data-label={paymentColumnLabel('date')}><div>
      <span>{date ? adminDateLabel(date) : dateNote}</span>
      {to && to !== date && <> – <span>{adminDateLabel(to)}</span></>}
      {date && dateNote && <p className="admin-cell-secondary">{dateNote}</p>}
    </div></td>
    <td role="cell" className="payment-info" data-label={paymentColumnLabel('reservation')}><div>
      <strong>{grouped ? (count === 1 ? '1 reserva' : reservation) : pax[0] || 'Sin informar'}</strong>
      <p className="admin-cell-secondary">{[count === 1 && reservation, passengers].filter(Boolean).join(' · ')}</p>
      {!grouped && pax.length > 1 && <p className="admin-cell-secondary">{pax.slice(1).join(', ')}</p>}
    </div></td>
    <td role="cell" className="payment-info" data-label={paymentColumnLabel('excursion')}><div>
      <strong>{excursion || 'Sin excursión'}</strong>
      {fields.extraNames?.map(name => <p key={name} className="admin-cell-secondary">+ {name}</p>)}
      <p className="admin-cell-secondary">{channelLabel}</p>
      {fields.excursionNote && <p className="admin-cell-secondary">{fields.excursionNote}</p>}
    </div></td>
  </>;
}
