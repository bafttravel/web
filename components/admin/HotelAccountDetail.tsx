'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { adminDateLabel, adminDateTimeOrDateLabel } from '@/lib/admin/dates';
import { hotelReceiptExplanation, paymentEntryLabels } from '@/lib/admin/payments';
import type { FinanceDetailTarget } from '@/lib/operations/finance-detail';
import type { HotelBalanceObligation } from '@/lib/operations/finance';
import { canSettleHotelReservation, type HotelAccount, type HotelAccountMovement } from '@/lib/operations/hotel-accounts';
import { paymentMethodLabel } from '@/lib/operations/labels';
import type { LedgerEntry } from '@/lib/operations/types';

export type HotelAccountSection = 'pending' | 'reservations' | 'history';

export type HotelAccountDetailProps = {
  account: HotelAccount;
  section: HotelAccountSection;
  setSection: (section: HotelAccountSection) => void;
  ledger: LedgerEntry[];
  reservationNames: ReadonlyMap<string, string>;
  money: (amount: number) => string;
  busy: boolean;
  settle: (kind: HotelAccountMovement, hotelId: string, reservation?: HotelBalanceObligation) => void;
  reverse: (movement: LedgerEntry) => void;
  openRecord: (target: FinanceDetailTarget) => void;
};

const accountSections = [
  { id: 'pending', label: 'Reservas pendientes' },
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
      <FinanceAmountCard label="Hotel debe a BAFT" value={sideValue(account.receivable, account.receivableNeedsReview)}
        note={sideNote(account.receivable, account.receivableNeedsReview, 'Por cobrar a este hotel')} tone="receivable" />
      <FinanceAmountCard label="BAFT debe al hotel" value={sideValue(account.payable, account.payableNeedsReview)}
        note={sideNote(account.payable, account.payableNeedsReview, 'Por pagar a este hotel')} tone="payable" />
      <FinanceAmountCard label="Saldo neto" value={account.status === 'review' ? 'Por revisar' : money(net)} note={netNote} tone="net" />
    </dl>
    {account.status === 'review' && <p className="finance-detail-review">Los importes pendientes de revisión no se incluyen en los saldos. Consultá las reservas marcadas abajo.</p>}
    {!account.inCatalog && <p className="finance-detail-review">El hotel no figura en el catálogo. Se muestran sus reservas y movimientos registrados.</p>}
  </section>;
}

function AccountReservations({ account, section, money, busy, settle, openRecord }: HotelAccountDetailProps) {
  const rows = section === 'reservations' ? account.reservations : account.reservations.filter((row) =>
    row.provisional || row.receiptStatus === 'review' || row.receivable > 0 || row.payable > 0);
  if (!rows.length && !account.missingCurrency.length) {
    return <p className="finance-detail-empty">{section === 'pending'
      ? 'No hay reservas con saldo pendiente para esta moneda.' : 'No hay reservas de este hotel en esta moneda.'}</p>;
  }

  return <ul className="finance-detail-records" aria-label="Reservas del hotel">
    {rows.map((row) => <li key={row.id} className="finance-detail-record">
      <div className="finance-detail-record-heading">
        <div>
          <span className="finance-detail-record-code">{row.reservationCode}</span>
          <h4>{row.excursion || 'Sin excursión'}</h4>
          <p>{row.customer || 'Sin informar'} · {row.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(row.date)}</p>
        </div>
        <dl className="finance-detail-record-balances">
          <div><dt>Por cobrar al hotel</dt><dd>{row.receiptStatus === 'review' ? 'Por revisar' : money(row.receivable)}</dd></div>
          <div><dt>Por pagar al hotel</dt><dd>{row.provisional ? 'Por revisar' : money(row.payable)}</dd></div>
        </dl>
      </div>
      {(row.provisional || row.receiptStatus === 'review') && <div className="finance-detail-review">
        {row.provisional && <p>Comisión por revisar: verificá la comisión aplicada o la moneda de los movimientos.</p>}
        {row.receiptStatus === 'review' && <p>Entrega pendiente de revisión: faltan datos para calcular lo que debe entregar el hotel.</p>}
      </div>}
      {row.receiptStatus === 'not_collected' && <p className="finance-detail-caption">{hotelReceiptExplanation(row.receiptStatus)}</p>}
      <div className="finance-detail-record-actions">
        <Button size="sm" variant="outline" aria-label={`Ver detalle de la reserva ${row.reservationCode}`}
          onClick={() => openRecord({ reservationId: row.reservationId })}>Ver reserva</Button>
        {account.inCatalog && canSettleHotelReservation(row, 'hotel_receipt') && <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => settle('hotel_receipt', account.id, row)}>Registrar recepción</Button>}
        {account.inCatalog && canSettleHotelReservation(row, 'hotel_payment') && <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => settle('hotel_payment', account.id, row)}>Registrar pago</Button>}
        {row.receiptStatus === 'not_collected' && <Link href={`/admin/ventas/${row.reservationId}`} className="finance-detail-link">Ver cobros del pasajero</Link>}
      </div>
    </li>)}
    {account.missingCurrency.map((row) => <li key={row.reservationId} className="finance-detail-record">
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
          <span className="admin-hotel-account-status" data-status={reversal ? 'review' : undefined}>{reversal ? 'Anulado' : 'Registrado'}</span>
        </div>
      </div>
      <dl className="finance-detail-record-meta">
        <div><dt>Reserva</dt><dd>{reservationNames.get(movement.reservationId) ?? 'Reserva no disponible'}</dd></div>
        {movement.pairedReservationId && movement.pairedReservationId !== movement.reservationId &&
          <div><dt>Compensada con</dt><dd>{reservationNames.get(movement.pairedReservationId) ?? 'Reserva no disponible'}</dd></div>}
        <div><dt>Registrado por</dt><dd>{movement.recordedBy || 'Usuario sin informar'}</dd></div>
        {movement.note?.trim() && <div><dt>Detalle</dt><dd>{movement.note}</dd></div>}
      </dl>
      {reversal && <p className="finance-detail-review"><strong>Motivo de anulación:</strong> {reversal.note?.trim() || 'Sin informar'} · {adminDateTimeOrDateLabel(reversal.occurredAt)}</p>}
      <div className="finance-detail-record-actions">
        <Button size="sm" variant="outline" aria-label={`Ver detalle de ${paymentEntryLabels[kind].toLowerCase()}`}
          onClick={() => openRecord({ movementId: movement.id })}>Ver movimiento</Button>
        {movement.receiptUrl && <a href={movement.receiptUrl} className="finance-detail-link" target="_blank" rel="noopener noreferrer">Comprobante</a>}
        {!reversal && kind !== 'offset' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => reverse(movement)}>Anular</Button>}
      </div>
    </li>)}
  </ul>;
}

export default function HotelAccountDetail(props: HotelAccountDetailProps) {
  const { account, money, section, setSection } = props;
  return <section className="space-y-4" aria-label={`Cuenta de ${account.name}`}>
    <AccountSummary account={account} money={money} />
    <nav className="finance-detail-sections" aria-label={`Detalle de ${account.name}`}>
      {accountSections.map(({ id, label }) => <button type="button" key={id}
        aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>{label}</button>)}
    </nav>
    <section aria-label={accountSections.find(({ id }) => id === section)?.label}>
      {section === 'history' ? <AccountHistory {...props} /> : <AccountReservations {...props} />}
    </section>
  </section>;
}
