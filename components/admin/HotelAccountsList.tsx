'use client';

import { ArrowDownLeft, ArrowUpRight, ArrowsLeftRight, ClockCounterClockwise, Copy, Eye } from '@phosphor-icons/react';
import type { ComponentProps } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { adminDateLabel, dateOnly } from '@/lib/admin/dates';
import type { HotelBalanceObligation } from '@/lib/operations/finance';
import { canOffsetHotelAccount, hotelAccountStatusLabels, type HotelAccount, type HotelAccountMovement } from '@/lib/operations/hotel-accounts';

type Props = {
  accounts: HotelAccount[];
  money: (amount: number) => string;
  busy: boolean;
  settle: (kind: HotelAccountMovement, hotelId: string, reservation?: HotelBalanceObligation) => void;
  openDetail: (accountId: string, trigger: HTMLButtonElement) => void;
  emptyMessage: string;
};

const headers = ['Hotel', 'Fecha de excursión', 'Excursión / reserva', 'Monto', 'Estado', 'Acciones'];
const hotelActions = {
  hotel_receipt: { label: 'Registrar recepción', icon: ArrowDownLeft },
  hotel_payment: { label: 'Registrar pago', icon: ArrowUpRight },
  offset: { label: 'Compensar', icon: ArrowsLeftRight },
  detail: { label: 'Ver detalle', icon: Eye },
  history: { label: 'Ver historial', icon: ClockCounterClockwise },
};

function HotelActionButton({ action, disabled, onClick }: Pick<ComponentProps<typeof Button>, 'disabled' | 'onClick'> & { action: keyof typeof hotelActions }) {
  const { label, icon: Icon } = hotelActions[action];
  return <Button type="button" size="icon-sm" variant="ghost" data-action={action} title={label} aria-label={label} aria-haspopup="dialog"
    disabled={disabled} onClick={onClick}><Icon size={18} aria-hidden="true" /></Button>;
}

function summarizeReservations(account: HotelAccount) {
  const reservations = [...account.reservations, ...account.missingCurrency];
  if (!reservations.length) return { date: '—', excursion: 'Sin reservas' };

  const dates = reservations.map((row) => row.date).filter((date) => dateOnly(date)).sort();
  const first = dates[0];
  const last = dates.at(-1);
  const undated = reservations.length - dates.length;
  const excursions = new Set(reservations.map((row) => row.excursion?.trim()).filter(Boolean));
  const withoutExcursion = reservations.filter((row) => !row.excursion?.trim()).length;
  return {
    date: !first ? (reservations.every((row) => row.date === 'sin-fecha') ? 'A coordinar' : 'Sin fecha')
      : first === last ? adminDateLabel(first) : `${adminDateLabel(first)} – ${adminDateLabel(last)}`,
    dateNote: first && undated ? `${undated} sin fecha` : undefined,
    excursion: excursions.size > 1 ? `${excursions.size} excursiones` : [...excursions][0] ?? 'Sin excursión',
    reservation: reservations.length === 1 ? reservations[0].reservationCode
      : `${reservations.length} reservas${withoutExcursion > 0 && excursions.size > 0 ? ` · ${withoutExcursion} sin excursión` : ''}`,
  };
}

function AccountAmounts({ account, money }: Pick<Props, 'money'> & { account: HotelAccount }) {
  const sides = [
    { side: 'receivable', label: 'Por cobrar', amount: account.receivable, review: account.receivableNeedsReview },
    { side: 'payable', label: 'Por pagar', amount: account.payable, review: account.payableNeedsReview },
  ];
  return <dl className="admin-hotel-account-amounts">
    <div className="admin-hotel-account-net">
      <dt>Saldo neto</dt>
      <dd>{account.status === 'review' ? <span className="admin-balance-review">Por revisar</span> : money(account.receivable - account.payable)}</dd>
    </div>
    {sides.map(({ side, label, amount, review }) => <div key={side} data-side={side}>
      <dt>{label}</dt>
      <dd>
        {(!review || amount > 0) && <span>{money(amount)}</span>}
        {review && <span className="admin-balance-review">{amount > 0 ? 'Importe parcial' : 'Por revisar'}</span>}
      </dd>
    </div>)}
  </dl>;
}

export function HotelPaymentAlias({ alias, hotelName }: { alias: string; hotelName: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(alias);
      toast.success('Alias copiado');
    } catch {
      toast.error('No se pudo copiar el alias');
    }
  };
  return <span className="flex min-w-0 items-center gap-1">
    <span className="truncate" title={alias}>{alias}</span>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Copiar alias de ${hotelName}`} onClick={() => void copy()}><Copy size={15} aria-hidden="true" /></Button>
  </span>;
}

export default function HotelAccountsList({ accounts, money, busy, settle, openDetail, emptyMessage }: Props) {
  return <div className="admin-data-table admin-hotel-accounts overflow-x-auto">
    <table role="table" aria-label="Saldos por hotel">
      <thead role="rowgroup"><tr role="row">{headers.map((header) => <th key={header} scope="col" role="columnheader">{header}</th>)}</tr></thead>
      <tbody role="rowgroup">{accounts.map((account) => {
        const summary = summarizeReservations(account);
        return <tr key={account.id} className="admin-hotel-account-row" role="row">
          <th scope="row" role="rowheader"><strong>{account.name}</strong>{!account.inCatalog && <p className="admin-cell-secondary">Hotel fuera del catálogo</p>}</th>
          <td role="cell" data-label="Fecha de excursión"><div>
            {summary.date}{summary.dateNote && <p className="admin-cell-secondary">{summary.dateNote}</p>}
          </div></td>
          <td role="cell" data-label="Excursión / reserva"><div>
            <strong>{summary.excursion}</strong>{summary.reservation && <p className="admin-cell-secondary">{summary.reservation}</p>}
          </div></td>
          <td role="cell" data-label="Monto"><AccountAmounts account={account} money={money} /></td>
          <td role="cell" data-label="Estado"><span className="admin-hotel-account-status" data-status={account.status}>{hotelAccountStatusLabels[account.status]}</span></td>
          <td role="cell"><div className="admin-hotel-account-actions">
            {account.inCatalog && account.receivable > 0 && <HotelActionButton action="hotel_receipt" disabled={busy} onClick={() => settle('hotel_receipt', account.id)} />}
            {account.inCatalog && account.payable > 0 && <HotelActionButton action="hotel_payment" disabled={busy} onClick={() => settle('hotel_payment', account.id)} />}
            {canOffsetHotelAccount(account) && <HotelActionButton action="offset" disabled={busy} onClick={() => settle('offset', account.id)} />}
            <HotelActionButton action={account.status === 'settled' ? 'history' : 'detail'} onClick={(event) => openDetail(account.id, event.currentTarget)} />
          </div></td>
        </tr>;
      })}</tbody>
    </table>
    {!accounts.length && <p className="dash-empty">{emptyMessage}</p>}
  </div>;
}
