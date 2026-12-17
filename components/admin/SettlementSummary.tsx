import type { ReactNode, Ref } from 'react';
import { settlementSymbol, settlementValue } from './SettlementAmount';

type Props = {
  vendor?: boolean;
  receipt: boolean;
  count: number;
  currency: string;
  total: number | null;
  balance: number;
  money: (amount: number) => string;
  groups?: Map<string, { name: string; amount: number }>;
  groupsRef: Ref<HTMLUListElement>;
  children: ReactNode;
};

export default function SettlementSummary({ receipt, vendor, count, currency, total, balance, money, groups, groupsRef, children }: Props) {
  const label = receipt ? 'Resumen del cobro' : 'Resumen del pago';
  const value = total === null ? '—' : settlementValue(total) || '0';
  return <aside className="batch-summary" aria-label={label}>
    <header>
      <h3>{label}</h3>
      <div aria-live="polite" aria-atomic="true">
        <p>{count} {count === 1 ? 'reserva seleccionada' : 'reservas seleccionadas'}</p>
        <div className="settlement-number" data-long={value.length > 12}>
          <span>{settlementSymbol(currency)} {value}</span><strong>{currency}</strong>
        </div>
        {total === null && <p className="admin-balance-review">Revisá los importes de las reservas seleccionadas.</p>}
        {total !== null && total < balance && <div className="batch-remaining">
          <div className="settlement-between">Saldo seleccionado <strong>{money(balance)}</strong></div>
          <div className="settlement-between">Saldo restante <strong>{money(balance - total)}</strong></div>
        </div>}
      </div>
    </header>
    <div className="batch-settings">
      {groups && groups.size > 0 && <ul tabIndex={-1} ref={groupsRef} className="settlement-groups" aria-label={vendor ? 'Subtotales por vendedor' : 'Subtotales por proveedor'}>
        {[...groups].map(([id, group]) => <li key={id} className="settlement-between">
          <h4>{group.name}</h4><strong>{total === null ? '—' : money(group.amount)}</strong>
        </li>)}
      </ul>}
      {children}
    </div>
  </aside>;
}
