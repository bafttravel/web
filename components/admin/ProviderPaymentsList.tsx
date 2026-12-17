'use client';

import { Fragment, useState } from 'react';
import { ArrowUpRight, CaretDown, ChartLineUp, CheckCircle, Clock, CurrencyDollar, Eye, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { adminDateLabel } from '@/lib/admin/dates';
import { MAX_PROVIDER_BATCH_SIZE, providerPaymentStatusLabels, type groupProviderPayments, type ProviderPaymentRow } from '@/lib/operations/provider-payments';

type Props = {
  rows: ProviderPaymentRow[];
  groups?: ReturnType<typeof groupProviderPayments>;
  money: (amount: number) => string;
  busy: boolean;
  emptyMessage: string;
  view: (row: ProviderPaymentRow, trigger: HTMLButtonElement) => void;
  pay: (rows: ProviderPaymentRow[], clearSelection: () => void) => void;
};

function ProviderAmounts({ netSale, commission, pending, money, partial, grouped }: Pick<ProviderPaymentRow, 'netSale' | 'commission' | 'pending'> & Pick<Props, 'money'> & {
  partial?: boolean;
  grouped?: boolean;
}) {
  const totalLabel = grouped ? 'Total acumulado de las reservas' : 'Total de la reserva';
  return <div className="provider-amounts">
    <strong title={totalLabel}><span className="sr-only">{totalLabel}: </span>{netSale == null ? '—' : money(netSale)}</strong>
    {commission !== null && <span className="liquidation-amount" data-tone="gain" title="Ganancia bruta BAFT">
      <ChartLineUp size={15} weight="bold" aria-hidden="true" /><span className="sr-only">Ganancia bruta BAFT: </span>{money(commission)}
    </span>}
    {pending !== null && <span className="liquidation-amount" data-tone="payable" title="Por pagar">
      <ArrowUpRight size={15} weight="bold" aria-hidden="true" />
      <span className="sr-only">Por pagar: </span>{money(pending)}
    </span>}
    {partial && <span className="admin-balance-review">Importe parcial</span>}
  </div>;
}

const statusIcons = { ready: ArrowUpRight, waiting: Clock, settled: CheckCircle, review: WarningCircle, historical: Clock };

function ProviderStatus({ status, count }: { status: ProviderPaymentRow['status']; count?: number }) {
  const Icon = statusIcons[status];
  return <span className="provider-status" data-status={status}>
    <Icon size={14} weight="bold" aria-hidden="true" />
    {providerPaymentStatusLabels[status]}{count !== undefined && ` (${count})`}
  </span>;
}

export default function ProviderPaymentsList({ rows, groups, money, busy, emptyMessage, view, pay }: Props) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<string>();
  const payableRows = rows.filter((row) => row.status === 'ready');
  const selection = payableRows.filter((row) => selected.has(row.id));
  const selectVisible = payableRows.slice(0, MAX_PROVIDER_BATCH_SIZE);
  const allSelected = selectVisible.length > 0 && selectVisible.every((row) => selected.has(row.id));
  const toggle = (items: ProviderPaymentRow[], checked: boolean) => {
    const next = new Set(selection.map((row) => row.id));
    for (const { id } of items) {
      if (!checked) next.delete(id);
      else if (next.size < MAX_PROVIDER_BATCH_SIZE) next.add(id);
    }
    setSelected(next);
  };
  const start = (items: ProviderPaymentRow[]) => pay(items, () => setSelected(new Set()));

  const renderRow = (row: ProviderPaymentRow) => {
    const canPay = row.status === 'ready';
    const checked = canPay && selected.has(row.id);
    return <tr key={row.id} role="row" className={groups ? 'provider-child' : undefined}>
      <td role="cell"><input type="checkbox" aria-label={`Seleccionar ${row.reservationCode} · ${row.name}`} checked={checked}
        disabled={!canPay || busy || (!checked && selection.length >= MAX_PROVIDER_BATCH_SIZE)} onChange={() => toggle([row], !checked)} /></td>
      <td role="cell">{row.name}</td>
      <td role="cell" data-label="Fecha de excursión">{row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</td>
      <td role="cell" data-label="Excursión / reserva"><div><strong>{row.excursion || 'Sin excursión'}</strong>
        <p className="admin-cell-secondary">{[row.reservationCode, row.customer].filter(Boolean).join(' · ')}</p></div></td>
      <td role="cell" data-label="Montos"><ProviderAmounts netSale={row.netSale} money={money} commission={row.commission} pending={row.pending} /></td>
      <td role="cell" data-label="Estado"><div className="provider-statuses">
        <ProviderStatus status={row.status} />
        {!!row.paymentExcess && <span className="admin-balance-review">Pago excedente: {money(row.paymentExcess)}</span>}
      </div></td>
      <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
        {canPay && <Button size="icon-sm" variant="outline" title="Pagar" aria-label="Pagar" aria-haspopup="dialog" disabled={busy} onClick={() => start([row])}>
          <CurrencyDollar size={16} weight="bold" aria-hidden="true" />
        </Button>}
        <Button size="icon-sm" variant="outline" title="Ver detalle" aria-haspopup="dialog" aria-label={`Ver detalle de la reserva ${row.reservationCode}`}
          onClick={(event) => view(row, event.currentTarget)}><Eye size={16} aria-hidden="true" /></Button>
      </div></td>
    </tr>;
  };

  return <div className="space-y-3">
    {selection.length > 0 && <div className="admin-provider-selection">
      <p role="status">{selection.length} {selection.length === 1 ? 'fila seleccionada' : 'filas seleccionadas'} · <strong>{money(selection.reduce((sum, row) => sum + (row.pending ?? 0), 0))}</strong></p>
      <Button disabled={busy} aria-haspopup="dialog" onClick={() => start(selection)}>
        <CurrencyDollar size={16} weight="bold" aria-hidden="true" />Pagar selección ({selection.length})
      </Button>
      <Button variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>Limpiar selección</Button>
    </div>}
    {payableRows.length > MAX_PROVIDER_BATCH_SIZE && <p className="admin-caption">Se pueden registrar hasta {MAX_PROVIDER_BATCH_SIZE} filas por lote.</p>}
    <div className="admin-data-table admin-provider-payments overflow-x-auto">
      <table aria-label="Pagos a proveedores" role="table"><thead role="rowgroup"><tr role="row">
        <th scope="col"><input type="checkbox" aria-label={`Seleccionar hasta ${MAX_PROVIDER_BATCH_SIZE} pagos visibles`} checked={allSelected}
          disabled={busy || !selectVisible.length} onChange={() => setSelected(new Set(allSelected ? [] : selectVisible.map((row) => row.id)))} /></th>
        {['Proveedor', 'Fecha de excursión', 'Excursión / reserva', 'Montos', 'Estado', 'Acciones'].map((label) => <th scope="col" key={label}>{label}</th>)}
      </tr></thead><tbody role="rowgroup">
        {!groups ? rows.map(renderRow) : groups.map(group => {
          const open = expanded === group.id;
          const eligible = group.items.filter(row => row.status === 'ready');
          const chosen = eligible.filter(row => selected.has(row.id));
          const count = chosen.length;
          const paymentRows = count ? chosen : eligible;
          const paymentLabel = count ? `Pagar selección de ${group.name} (${count})` : `Pagar a ${group.name}`;
          const dates = group.items.map(row => row.date).filter(date => date && date !== 'sin-fecha').sort();
          const excursions = new Set(group.items.map(row => row.excursion).filter(Boolean));
          const label = open ? 'Ocultar reservas' : 'Ver reservas';
          return <Fragment key={group.id}>
            <tr role="row" className="provider-group" data-expanded={open}>
              <td role="cell"><input type="checkbox" aria-label={`Seleccionar pagos de ${group.name}`}
                ref={input => { if (input) input.indeterminate = count > 0 && count < eligible.length; }}
                checked={count > 0 && count === eligible.length}
                disabled={busy || !eligible.length || (!count && selection.length >= MAX_PROVIDER_BATCH_SIZE)}
                onChange={() => toggle(eligible, !count)} /></td>
              <td role="cell"><strong>{group.name}</strong></td>
              <td role="cell" data-label="Fecha de excursión">{dates.length ? adminDateLabel(dates[0]) : 'A coordinar'}
                {dates.length && dates[0] !== dates.at(-1) ? ` – ${adminDateLabel(dates.at(-1)!)}` : null}</td>
              <td role="cell" data-label="Excursión / reserva"><div>
                <strong>{excursions.size > 1 ? `${excursions.size} excursiones` : [...excursions][0] || 'Sin excursión'}</strong>
                <p className="admin-cell-secondary">{group.items.length} {group.items.length === 1 ? 'reserva' : 'reservas'}</p>
              </div></td>
              <td role="cell" data-label="Montos"><ProviderAmounts grouped netSale={group.netSale} commission={group.commission} pending={group.pending} money={money} partial={group.partial} /></td>
              <td role="cell" data-label="Estado"><div className="provider-statuses">
                {Array.from(group.statuses, ([status, count]) =>
                  <ProviderStatus key={status} status={status} count={group.statuses.size > 1 ? count : undefined} />)}
              </div></td>
              <td role="cell" data-label="Acciones"><div className="liquidation-row-actions">
                {paymentRows.length > 0 && paymentRows.length <= MAX_PROVIDER_BATCH_SIZE && <Button size="icon-sm" variant="outline"
                  title={paymentLabel} aria-label={paymentLabel} aria-haspopup="dialog" disabled={busy}
                  onClick={() => start(paymentRows)}>
                  <CurrencyDollar size={16} weight="bold" aria-hidden="true" />
                </Button>}
                <Button size="icon-sm" variant="outline" title={label} aria-label={`${label} de ${group.name}`} aria-expanded={open}
                  onClick={() => setExpanded(open ? undefined : group.id)}>
                  <CaretDown size={16} aria-hidden="true" className={open ? 'rotate-180' : undefined} />
                </Button>
              </div></td>
            </tr>
            {open && group.items.map(renderRow)}
          </Fragment>;
        })}
      </tbody></table>
      {!rows.length && <p className="dash-empty">{emptyMessage}</p>}
    </div>
  </div>;
}
