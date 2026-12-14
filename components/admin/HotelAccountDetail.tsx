'use client';

import Link from 'next/link';
import { ArrowDownLeft, ArrowUpRight, Eye, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { adminDateLabel, adminDateTimeOrDateLabel } from '@/lib/admin/dates';
import { hotelReceiptExplanation, paymentEntryLabels } from '@/lib/admin/payments';
import type { FinanceDetailTarget } from '@/lib/operations/finance-detail';
import type { HotelBalanceObligation } from '@/lib/operations/finance';
import { canSettleHotelReservation, type HotelAccount, type HotelAccountMovement } from '@/lib/operations/hotel-accounts';
import { paymentMethodLabel } from '@/lib/operations/labels';
import type { LedgerEntry } from '@/lib/operations/types';
import { normalizeCatalogSearch } from './AdminCatalogSelect';

export type HotelAccountSection = 'pending' | 'reservations' | 'history';
export type HotelAccountListFilter = 'all' | 'receivable' | 'payable' | 'review';

export type HotelAccountDetailProps = {
  account: HotelAccount;
  section: HotelAccountSection;
  setSection: (section: HotelAccountSection) => void;
  ledger: LedgerEntry[];
  reservationNames: ReadonlyMap<string, string>;
  excursion?: string;
  money: (amount: number) => string;
  busy: boolean;
  settle: (kind: HotelAccountMovement, hotelId: string, reservation?: HotelBalanceObligation) => void;
  reverse: (movement: LedgerEntry) => void;
  openRecord: (target: FinanceDetailTarget) => void;
};

const accountSections = [
  { id: 'pending', label: 'Pendientes' },
  { id: 'reservations', label: 'Todas las reservas' },
  { id: 'history', label: 'Historial' },
] as const;

export function FinanceAmountCard({ label, value, note, tone }: {
  label: string; value: string; note?: string; tone: 'receivable' | 'payable' | 'net';
}) {
  return <div className="finance-detail-amount" data-tone={tone}>
    <dt>{label}</dt>
    <dd>{value}</dd>
    {note && <dd className="finance-detail-amount-note">{note}</dd>}
  </div>;
}

function AccountSummary({ account, money }: Pick<HotelAccountDetailProps, 'account' | 'money'>) {
  const net = account.receivable - account.payable;
  const netNote = account.status === 'review' ? 'Faltan datos para calcular el saldo neto'
    : net > 0 ? 'A favor de BAFT'
    : net < 0 ? 'A favor del hotel'
    : account.status === 'offset' ? 'Hay saldos pendientes en ambos sentidos' : 'Sin importes pendientes';
  const sideValue = (amount: number, review: boolean) => review && !amount ? 'Por revisar' : money(amount);
  const sideNote = (amount: number, review: boolean, direction: string) => review && amount > 0 ? 'Importe parcial · Por revisar' : direction;

  return <section aria-label="Saldos de la cuenta" className="space-y-3">
    <dl className="finance-detail-amounts">
      <FinanceAmountCard label="El hotel le debe a BAFT" value={sideValue(account.receivable, account.receivableNeedsReview)}
        note={sideNote(account.receivable, account.receivableNeedsReview, 'Por cobrar a este hotel')} tone="receivable" />
      <FinanceAmountCard label="BAFT le debe al hotel" value={sideValue(account.payable, account.payableNeedsReview)}
        note={sideNote(account.payable, account.payableNeedsReview, 'Por pagar a este hotel')} tone="payable" />
      <FinanceAmountCard label="Saldo neto" value={account.status === 'review' ? 'Por revisar' : money(net)} note={netNote} tone="net" />
    </dl>
  </section>;
}

function AccountReservations({ account, section, money, busy, settle, openRecord, query, filter, excursion }: HotelAccountDetailProps & {
  query: string; filter: HotelAccountListFilter;
}) {
  const terms = normalizeCatalogSearch(query).split(' ').filter(Boolean);
  const matches = (...values: Array<string | undefined>) => terms.every((term) => normalizeCatalogSearch(values.join(' ')).includes(term));
  const rows = account.reservations.filter((row) => {
    const review = row.provisional || row.receiptStatus === 'review' || row.paymentExcess || row.receiptExcess;
    if (section === 'pending' && !(review || row.receivable > 0 || row.payable > 0)) return false;
    if (filter === 'review' && !review || filter === 'receivable' && !(row.receivable > 0) ||
        filter === 'payable' && !(row.payable > 0)) return false;
    return matches(row.reservationCode, row.customer, row.excursion);
  });
  const missingCurrency = filter === 'all' || filter === 'review'
    ? account.missingCurrency.filter((row) => matches(row.reservationCode, row.excursion)) : [];
  if (!rows.length && !missingCurrency.length) {
    return <p className="finance-detail-empty">{section === 'pending'
      && !terms.length && filter === 'all' ? 'No hay reservas con saldo pendiente para esta moneda.'
      : 'No encontramos reservas con esta búsqueda y este filtro.'}</p>;
  }

  return <ul className="finance-detail-records" aria-label="Reservas del hotel">
    {rows.map((row) => <li key={row.id} className="finance-detail-record">
      <div className="finance-detail-record-heading">
        <div>
          <span className="finance-detail-record-code">{row.reservationCode}</span>
          {row.excursion !== excursion && <h4>{row.excursion || 'Sin excursión'}</h4>}
          <p>{row.customer || 'Sin informar'} · {row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</p>
        </div>
        <dl className="finance-detail-record-balances">
          <div data-tone="receivable"><dt>Por cobrar al hotel</dt><dd>{row.receiptStatus === 'review' ? 'Por revisar' : row.receivable > 0 ? money(row.receivable) : 'Sin saldo'}</dd>
            {account.inCatalog && canSettleHotelReservation(row, 'hotel_receipt') && <Button size="sm" variant="outline" disabled={busy}
              data-finance-record-action={`receipt:${row.id}`}
              onClick={() => settle('hotel_receipt', account.id, row)}><ArrowDownLeft aria-hidden="true" />Registrar entrega del hotel</Button>}
          </div>
          <div data-tone="payable"><dt>Por pagar al hotel</dt><dd>{row.provisional ? 'Por revisar' : row.payable > 0 ? money(row.payable) : 'Sin saldo'}</dd>
            {account.inCatalog && canSettleHotelReservation(row, 'hotel_payment') && <Button size="sm" variant="outline" disabled={busy}
              data-finance-record-action={`payment:${row.id}`}
              onClick={() => settle('hotel_payment', account.id, row)}><ArrowUpRight aria-hidden="true" />Registrar pago al hotel</Button>}
          </div>
        </dl>
      </div>
      {(row.provisional || row.receiptStatus === 'review') && <div className="finance-detail-review">
        {row.provisional && <p>Comisión por revisar: verificá la comisión aplicada o la moneda de los movimientos.</p>}
        {row.receiptStatus === 'review' && <p>Entrega pendiente de revisión: faltan datos para calcular lo que debe entregar el hotel.</p>}
      </div>}
      {(!!row.paymentExcess || !!row.receiptExcess) && <div className="finance-detail-review">
        {!!row.paymentExcess && <p>Pago excedente por revisar: {money(row.paymentExcess)}.</p>}
        {!!row.receiptExcess && <p>Entrega excedente por revisar: {money(row.receiptExcess)}.</p>}
      </div>}
      {row.receiptStatus === 'not_collected' && <p className="finance-detail-caption">{hotelReceiptExplanation(row.receiptStatus)}</p>}
      <div className="finance-detail-record-actions">
        <Button size="sm" variant="ghost" aria-label={`Ver detalle de la reserva ${row.reservationCode}`} data-finance-record-action={`record:${row.id}`}
          onClick={() => openRecord({ reservationId: row.reservationId })}><Eye aria-hidden="true" />Ver reserva</Button>
        {row.receiptStatus === 'not_collected' && <Button type="button" size="sm" variant="ghost" data-finance-record-action={`passenger:${row.id}`}
          onClick={() => openRecord({ reservationId: row.reservationId, section: 'passenger' })}>Ver cobros del pasajero</Button>}
      </div>
    </li>)}
    {missingCurrency.map((row) => <li key={row.reservationId} className="finance-detail-record">
      <div className="finance-detail-record-heading">
        <div><span className="finance-detail-record-code">{row.reservationCode}</span><h4>{row.excursion || 'Sin excursión'}</h4></div>
        <span className="admin-hotel-account-status" data-status="review">Sin moneda válida</span>
      </div>
      <p className="finance-detail-review">La reserva no se incluye en los saldos de ninguna moneda.</p>
      <Link href={`/admin/ventas/${row.reservationId}`} className="finance-detail-link">Revisar reserva</Link>
    </li>)}
  </ul>;
}

function AccountHistory({ account, ledger, reservationNames, money, busy, reverse, openRecord }: HotelAccountDetailProps) {
  const entries = ledger.filter((entry) => entry.counterpartyId === account.id);
  const ids = new Set(entries.map((entry) => entry.id));
  const reversals = new Map(entries.filter((entry) => entry.reversalOf).map((entry) => [entry.reversalOf, entry]));
  const corrected = new Set(entries.map(({ correctsMovementId }) => correctsMovementId).filter(Boolean));
  const history = entries.flatMap((movement) => {
    const { kind, id, offsetSide } = movement;
    if (kind !== 'hotel_payment' && kind !== 'hotel_receipt' && kind !== 'offset') return [];
    // The paired receivable entry represents the same operation as its payable entry.
    if (kind === 'offset' && offsetSide === 'receivable' && id.endsWith('_receive') && ids.has(id.slice(0, -'_receive'.length))) return [];
    return [{ movement, kind, reversal: reversals.get(id) }];
  });
  if (!history.length) return <p className="finance-detail-empty">Todavía no hay movimientos de este hotel en esta moneda.</p>;

  return <ul className="finance-detail-records" aria-label="Movimientos del hotel">
    {history.map(({ movement, kind, reversal }) => <li key={movement.id} className="finance-detail-record">
      <div className="finance-detail-record-heading">
        <div>
          <h4>{paymentEntryLabels[kind]}</h4>
          <p>{adminDateTimeOrDateLabel(movement.occurredAt)} · {movement.method ? paymentMethodLabel(movement.method) : 'Medio sin informar'}</p>
        </div>
        <div className="finance-detail-record-money">
          <strong>{money(movement.amount)}</strong>
          <span className="admin-hotel-account-status" data-status={reversal ? 'review' : undefined}>
            {reversal ? corrected.has(movement.id) ? 'Corregido' : 'Anulado' : 'Registrado'}
          </span>
        </div>
      </div>
      <dl className="finance-detail-record-meta">
        <div><dt>Reserva</dt><dd>{reservationNames.get(movement.reservationId) ?? 'Reserva no disponible'}</dd></div>
        {movement.pairedReservationId && movement.pairedReservationId !== movement.reservationId &&
          <div><dt>Compensada con</dt><dd>{reservationNames.get(movement.pairedReservationId) ?? 'Reserva no disponible'}</dd></div>}
        <div><dt>Registrado por</dt><dd>{movement.recordedBy || 'Usuario sin informar'}</dd></div>
        {movement.note?.trim() && <div><dt>Detalle</dt><dd>{movement.note}</dd></div>}
      </dl>
      {reversal && <p className="finance-detail-review"><strong>{corrected.has(movement.id) ? 'Motivo de corrección:' : 'Motivo de anulación:'}</strong>{' '}
        {reversal.note?.trim() || 'Sin informar'} · {adminDateTimeOrDateLabel(reversal.occurredAt)}</p>}
      <div className="finance-detail-record-actions">
        <Button size="sm" variant="outline" aria-label={`Ver detalle de ${paymentEntryLabels[kind].toLowerCase()}`} data-finance-record-action={`movement:${movement.id}`}
          onClick={() => openRecord({ movementId: movement.id })}>Ver movimiento</Button>
        {movement.receiptUrl && <a href={movement.receiptUrl} className="finance-detail-link" target="_blank" rel="noopener noreferrer">Comprobante</a>}
        {!reversal && kind !== 'offset' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => reverse(movement)}>Anular</Button>}
      </div>
    </li>)}
  </ul>;
}

export default function HotelAccountDetail(props: HotelAccountDetailProps & {
  query: string; filter: HotelAccountListFilter; onQuery: (query: string) => void; onFilter: (filter: HotelAccountListFilter) => void;
}) {
  const { account, money, section, setSection, query, filter, onQuery, onFilter } = props;
  return <section className="space-y-4" aria-label={`Cuenta de ${account.name}`}>
    <div className="finance-account-sticky">
      <AccountSummary account={account} money={money} />
      <nav className="finance-detail-sections" aria-label={`Detalle de ${account.name}`}>
        {accountSections.map(({ id, label }) => <button type="button" key={id}
          aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>{label}</button>)}
      </nav>
    </div>
    {account.status === 'review' && <p className="finance-detail-review">El resumen solo suma importes calculados. Usá «Por revisar» para ver qué falta antes de liquidar.</p>}
    {!account.inCatalog && <p className="finance-detail-review">El hotel no figura en el directorio. Sus reservas y movimientos siguen disponibles.</p>}
    {section !== 'history' && <div className="finance-account-filters">
      <label>Buscar reservas<span><Search size={15} aria-hidden="true" /><Input type="search" value={query}
        onChange={(event) => onQuery(event.target.value)} placeholder="Código, titular o excursión" /></span></label>
      <label>Saldo<select aria-label="Saldo" value={filter} onChange={(event) => onFilter(event.target.value as HotelAccountListFilter)}>
        <option value="all">Todos</option><option value="receivable">Por cobrar</option><option value="payable">Por pagar</option><option value="review">Por revisar</option>
      </select></label>
    </div>}
    <section aria-label={accountSections.find(({ id }) => id === section)?.label}>
      {section === 'history' ? <AccountHistory {...props} /> : <AccountReservations {...props} />}
    </section>
  </section>;
}
