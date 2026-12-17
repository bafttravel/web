'use client';

import { useMemo, useState } from 'react';
import { Info, MagnifyingGlass } from '@phosphor-icons/react';
import { Input } from '@/components/ui/input';
import { adminDateLabel } from '@/lib/admin/dates';
import { paymentLimit } from '@/lib/admin/payments';
import type { FinanceData } from '@/lib/operations/payment-list';
import { parseHotelSettlementAmount } from '@/lib/operations/hotel-accounts';
import { normalizeCatalogSearch } from './AdminCatalogSelect';
import { invalidSettlementAmount, SettlementInput, settlementSymbol, settlementValue } from './SettlementAmount';
import type { SettlementTarget } from './SettlementDialog';

type Props = Pick<SettlementTarget, 'rows' | 'kind' | 'excursion'> & {
  selected: Map<string, string>;
  setSelected: (selection: Map<string, string>) => void;
  money: (amount: number) => string;
  currency: string;
  maximum: number;
  multipleProviders: boolean;
  reservations: FinanceData['baftravelLiquidation']['reservations'];
};

export default function SettlementReservationList({ rows, kind, excursion, selected, setSelected, money, currency, maximum, multipleProviders, reservations }: Props) {
  const [allExcursions, setAllExcursions] = useState(!excursion);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [query, setQuery] = useState('');
  const receipt = kind === 'hotel_receipt';
  const symbol = settlementSymbol(currency);
  const terms = normalizeCatalogSearch(query).replaceAll('#', '').split(' ').filter(Boolean);
  const entries = useMemo(() => {
    const passengers = new Map(reservations.map(row => [row.reservationId, row.pax.join(' ')]));
    return rows.map(row => {
      const date = row.date && row.date !== 'sin-fecha' ? adminDateLabel(row.date) : 'A coordinar';
      const detail = [`#${row.reservationCode}`, row.customer, row.people > 0 && `${row.people} pax`, date].filter(Boolean).join(' · ');
      const search = normalizeCatalogSearch(`${detail} ${row.name} ${row.excursion} ${passengers.get(row.reservationId) ?? ''}`);
      return { row, detail, balance: paymentLimit(kind, row), search };
    });
  }, [rows, kind, reservations]);
  const visible = entries.filter(({ row, search }) => selectedOnly ? selected.has(row.id)
    : (allExcursions || row.excursion === excursion) && terms.every(term => search.includes(term)));
  const marked = visible.filter(({ row }) => selected.has(row.id)).length;
  const hidden = selected.size - marked;
  const allMarked = marked > 0 && marked === visible.length;
  const atLimit = selected.size >= maximum;
  const used = new Set(rows.filter(row => selected.has(row.id)).map(row => row.reservationId));

  function check(items: typeof entries, checked: boolean) {
    const next = new Map(selected);
    const taken = new Set(used);
    for (const { row, balance } of items) {
      if (!checked) next.delete(row.id);
      else if (next.size < maximum && !taken.has(row.reservationId)) {
        taken.add(row.reservationId);
        next.set(row.id, settlementValue(balance));
      }
    }
    setSelected(next);
  }

  return <section className="batch-reservations" aria-label="Reservas habilitadas">
    <div className="batch-tools">
      <div className="settlement-between">
        <h3>Reservas pendientes <span>{visible.length}</span></h3>
        {(selectedOnly || (selected.size > 0 && (!allMarked || hidden > 0))) &&
          <button className="settlement-link" type="button" aria-pressed={selectedOnly} onClick={() => setSelectedOnly(!selectedOnly)}>
            {selectedOnly ? 'Volver a la lista' : 'Ver seleccionadas'}
          </button>}
      </div>
      <div className="batch-search">
        <MagnifyingGlass size={19} aria-hidden="true" />
        <Input type="search" aria-label="Buscar reservas" value={query} disabled={selectedOnly} placeholder="Buscar por código, excursión o pasajero"
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} onChange={event => setQuery(event.target.value)} />
      </div>
      {excursion && <label className="batch-check">
        <input type="checkbox" checked={allExcursions} disabled={selectedOnly} onChange={event => setAllExcursions(event.target.checked)} />
        Ver todas las excursiones
        {!allExcursions && !selectedOnly && <span className="settlement-caption">Filtro: {excursion}</span>}
      </label>}
      {hidden > 0 && <p className="batch-notice" role="status">{hidden} {hidden === 1 ? 'seleccionada' : 'seleccionadas'} fuera de la vista · {hidden === 1 ? 'Incluida' : 'Incluidas'} en el total</p>}
      {rows.length > maximum && <p className="batch-notice" role="status">Hasta {maximum} reservas por lote · {maximum - selected.size} disponibles para agregar</p>}
      <div className="batch-columns">
        <label className="batch-check">
          <input type="checkbox" checked={allMarked} disabled={!visible.length || (atLimit && !marked)}
            ref={element => { if (element) element.indeterminate = marked > 0 && !allMarked; }}
            aria-label={atLimit && marked ? 'Desmarcar todas las visibles' : 'Seleccionar todas las visibles'}
            onChange={event => check(visible, event.target.checked && !atLimit)} />
          {atLimit && marked ? 'Desmarcar visibles' : visible.length - marked > maximum - selected.size
            ? `Seleccionar hasta ${maximum}` : terms.length ? 'Seleccionar visibles' : 'Seleccionar todas'}
        </label>
        <span>Importe a {receipt ? 'cobrar' : 'pagar'}</span>
      </div>
    </div>
    {visible.length ? <ul aria-label="Reservas del movimiento" className="batch-rows">
      {visible.map(entry => {
        const { row, detail, balance } = entry;
        const saved = selected.get(row.id);
        const amount = parseHotelSettlementAmount(saved ?? '');
        const invalid = saved !== undefined && invalidSettlementAmount(amount, balance);
        const duplicate = saved === undefined && used.has(row.reservationId);
        const hint = `settlement-amount-${row.id}`;
        return <li key={row.id} data-selected={saved !== undefined}>
          <label className="batch-check">
            <input type="checkbox" aria-label={`Seleccionar ${row.reservationCode}`} checked={saved !== undefined}
              disabled={saved === undefined && (atLimit || duplicate)} onChange={event => check([entry], event.target.checked)} />
            <span>
              <strong>{row.excursion || 'Sin excursión'}</strong>
              <span className="batch-detail">{detail}</span>
              {multipleProviders && <span className="batch-detail">{row.name}</span>}
              {duplicate && <span className="admin-balance-review">Ya seleccionada con otro proveedor.</span>}
            </span>
          </label>
          <div className="batch-value">
            {saved === undefined ? <span className="batch-pending">{money(balance)}</span> : <>
              <label className="batch-input" data-invalid={invalid}>
                <span aria-hidden="true">{symbol}</span>
                <SettlementInput label={`Importe de ${row.reservationCode}`} value={saved} invalid={invalid}
                  hint={invalid || amount !== balance ? hint : undefined}
                  change={value => setSelected(new Map(selected).set(row.id, value))} />
              </label>
              {amount !== balance && <div id={hint}>
                {invalid ? <span className="admin-balance-review">Ingresá más de cero y hasta {money(balance)}.</span>
                  : <span>Restante: {money(balance - (amount ?? 0))}</span>}
                <button type="button" className="settlement-link" onClick={() => setSelected(new Map(selected).set(row.id, settlementValue(balance)))}>
                  Usar saldo completo
                </button>
              </div>}
            </>}
          </div>
        </li>;
      })}
    </ul> : <p className="finance-detail-empty">{selectedOnly ? 'No hay reservas seleccionadas.' : 'No hay reservas que coincidan con la búsqueda.'}</p>}
    <p className="batch-help"><Info size={17} aria-hidden="true" />Editá un importe para hacer un {receipt ? 'cobro' : 'pago'} parcial.</p>
  </section>;
}
