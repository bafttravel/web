'use client';

import type { ChangeEvent } from 'react';
import { Input } from '@/components/ui/input';
import { parseHotelSettlementAmount } from '@/lib/operations/hotel-accounts';

const whole = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const fractional = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const settlementValue = (cents: number) => cents ? (cents % 100 ? fractional : whole).format(cents / 100) : '';

// Keep the decimal comma and trailing zeroes while editing. Reject malformed
// pasted values rather than silently changing their monetary meaning.
function formatInput(event: ChangeEvent<HTMLInputElement>) {
  const input = event.currentTarget;
  const native = event.nativeEvent as InputEvent;
  const position = input.selectionStart ?? input.value.length;
  let text = input.value;
  if (native.data === '.' && text[position - 1] === '.') {
    text = `${text.slice(0, position - 1)},${text.slice(position)}`;
  } else if (native.inputType === 'insertFromPaste' || !native.inputType || (native.data?.length !== 1 && native.inputType === 'insertText')) {
    const cents = parseHotelSettlementAmount(text);
    return cents ? settlementValue(cents) : text;
  }
  const raw = text.replaceAll('.', '');
  if (!/^\d*(,\d{0,2})?$/.test(raw)) return text;
  const [whole, decimal] = raw.split(',');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const formatted = decimal === undefined ? grouped : `${grouped || '0'},${decimal}`;
  const caret = Math.max(0, position + formatted.length - text.length);
  input.value = formatted;
  input.setSelectionRange(caret, caret);
  return formatted;
}

export function SettlementInput({ label, value, change, invalid, hint, disabled }: {
  label: string; value: string; change: (value: string) => void; invalid: boolean; hint?: string; disabled?: boolean;
}) {
  return <Input type="text" inputMode="decimal" autoComplete="off" maxLength={22} aria-label={label}
    value={value} aria-invalid={invalid} aria-describedby={hint} disabled={disabled} placeholder="0"
    onFocus={event => event.target.select()} onChange={event => change(formatInput(event))} />;
}

export default function SettlementAmount({ currency, money, total, balance, value, change, invalid, offset, receipt, edit, reset }: {
  currency: string; money: (amount: number) => string; total: number; balance: number; value?: string;
  change: (value: string) => void; invalid: boolean; offset: boolean; receipt: boolean; edit: () => void; reset: () => void;
}) {
  const partial = total < balance && !invalid;
  const symbol = new Intl.NumberFormat('es-AR', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0).find(part => part.type === 'currency')?.value;
  const text = value ?? (invalid ? '—' : settlementValue(total));
  return <section className="settlement-amount">
    <div className="settlement-between">
      <span>{offset ? 'Importe a compensar' : receipt ? 'Importe a cobrar' : 'Importe a pagar'}</span>
      {balance > 0 && (partial || invalid) && <button type="button" onClick={reset}>Usar saldo completo</button>}
    </div>
    <div className="settlement-number" data-invalid={invalid} data-long={text.length > 10}>
      <span aria-hidden="true">{symbol}</span>
      {value !== undefined
        ? <SettlementInput label="Importe del movimiento" value={value} change={change} invalid={invalid}
            disabled={!balance} hint="settlement-balance" />
        : <button type="button" aria-label={`Editar importes por reserva. Total: ${text} ${currency}`} onClick={edit}>{text || '—'}</button>}
      <strong>{currency}</strong>
    </div>
    <div id="settlement-balance" className="settlement-between" aria-live="polite">
      {balance > 0 && <span>{offset ? 'Compensable' : 'Pendiente'}: {money(balance)}</span>}
      {invalid && <span className="admin-balance-review">{value === undefined ? 'Revisá los importes por reserva.' : 'Ingresá un importe mayor a cero y hasta el saldo pendiente.'}</span>}
      {partial && <strong>Saldo restante: {money(balance - total)}</strong>}
    </div>
  </section>;
}
