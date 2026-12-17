'use client';

import type { ReactNode } from 'react';
import { Bank, CreditCard, Money, Stack } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { parseHotelSettlementAmount } from '@/lib/operations/hotel-accounts';
import { allocatePayment, moneyMethodLabels, moneyMethods, paymentPartsTotal, type PaymentPart } from '@/lib/operations/payment-allocation';
import type { CommissionPaymentMethod } from '@/lib/operations/types';
import { SettlementInput, settlementValue } from './SettlementAmount';

export type PaymentAllocationDraft = {
  mode: 'single' | 'amount' | 'percent';
  rows: Array<{ method: CommissionPaymentMethod; value: string }>;
};

export function singlePayment(method: CommissionPaymentMethod): PaymentAllocationDraft {
  return { mode: 'single', rows: [{ method, value: '' }] };
}

export function paymentAllocation(draft: PaymentAllocationDraft, total: number): PaymentPart[] | null {
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  if (draft.mode === 'single') return [{ method: draft.rows[0].method, amount: total }];
  const rows = draft.rows.map(({ method, value }) => ({ method, amount: parseHotelSettlementAmount(value) ?? 0 }));
  if (rows.some(({ amount }) => !amount) || rows.reduce((sum, { amount }) => sum + amount, 0) !==
      (draft.mode === 'percent' ? paymentPartsTotal : total)) return null;
  const parts = draft.mode === 'amount' ? rows : allocatePayment(total, rows.map(({ method, amount }) => ({ method, share: amount })));
  return parts.every(({ amount }) => amount > 0) ? parts : null;
}

export default function PaymentAllocationFields({ draft, total, onChange, money, methods = moneyMethods, dateField, receipt = false }: {
  draft: PaymentAllocationDraft;
  total: number;
  onChange: (draft: PaymentAllocationDraft) => void;
  money: (amount: number) => string;
  methods?: readonly CommissionPaymentMethod[];
  dateField?: ReactNode;
  receipt?: boolean;
}) {
  const split = draft.mode !== 'single';
  const unused = methods.filter((method) => !draft.rows.some((row) => row.method === method));
  const parts = paymentAllocation(draft, total);
  const difference = total - draft.rows.reduce((sum, row) => sum + (parseHotelSettlementAmount(row.value) ?? 0), 0);
  const MethodIcon = split ? Stack : { cash: Money, transfer: Bank, card: CreditCard }[draft.rows[0].method];

  function changeMode(mode: PaymentAllocationDraft['mode']) {
    if (mode === 'single') { onChange(singlePayment(draft.rows[0].method)); return; }
    const rates = parts?.map(({ method, amount }) => ({
      method, value: settlementValue(mode === 'percent' ? Math.round(amount * paymentPartsTotal / total) : amount),
    }));
    if (split) { onChange({ mode, rows: rates ?? draft.rows.map(({ method }) => ({ method, value: '' })) }); return; }
    const rows = [
      { method: draft.rows[0].method, value: mode === 'percent' ? '50' : total > 1 ? settlementValue(Math.floor(total / 2)) : '' },
      { method: unused[0], value: mode === 'percent' ? '50' : total > 1 ? settlementValue(Math.ceil(total / 2)) : '' },
    ];
    onChange({ mode, rows });
  }

  return <div className="finance-edit-allocation">
    {dateField && <div className="settlement-controls">
      <label>Medio de {receipt ? 'cobro' : 'pago'}
        <span className="settlement-method">
          <MethodIcon size={18} aria-hidden="true" />
          <select aria-label="Medio del movimiento" value={split ? 'combined' : draft.rows[0].method}
            onChange={({ target }) => target.value === 'combined' ? changeMode('amount') : onChange(singlePayment(target.value as CommissionPaymentMethod))}>
            {methods.map(method => <option key={method} value={method}>{moneyMethodLabels[method]}</option>)}
            <option value="combined">{receipt ? 'Cobro combinado' : 'Pago combinado'}</option>
          </select>
        </span>
      </label>
      {dateField}
    </div>}
    {methods.length > 1 && (!dateField || split) && <label>Distribución del {receipt ? 'cobro' : 'pago'}
      <select value={draft.mode} onChange={(event) => changeMode(event.target.value as PaymentAllocationDraft['mode'])}>
        {!dateField && <option value="single">Un solo medio</option>}
        <option value="amount">Varios medios · por importe</option>
        <option value="percent">Varios medios · por porcentaje</option>
      </select>
    </label>}
    {(!dateField || split) && draft.rows.map(({ method, value }, index) => <div className="finance-edit-allocation-row" key={index}>
      <label>Medio{split ? ` ${index + 1}` : ' del movimiento'}
        <select aria-label={split ? `Medio ${index + 1}` : 'Medio del movimiento'} value={method}
          onChange={(event) => onChange({ ...draft, rows: draft.rows.map((row, i) => i === index
            ? { ...row, method: event.target.value as CommissionPaymentMethod } : row) })}>
          {methods.filter((item) => item === method || unused.includes(item)).map((item) => <option key={item} value={item}>{moneyMethodLabels[item]}</option>)}
        </select>
      </label>
      {split && <label>{draft.mode === 'percent' ? 'Porcentaje' : 'Importe'} de {moneyMethodLabels[method]}
        <SettlementInput label={`${draft.mode === 'percent' ? 'Porcentaje' : 'Importe'} de ${moneyMethodLabels[method]}`}
          value={value} invalid={!parseHotelSettlementAmount(value)}
          change={next => onChange({ ...draft, rows: draft.rows.map((row, i) => i === index ? { ...row, value: next } : row) })} />
      </label>}
      {split && draft.rows.length > 2 && <Button type="button" size="sm" variant="ghost" onClick={() => onChange({
        ...draft, rows: draft.rows.filter((_, i) => i !== index),
      })}>Quitar {moneyMethodLabels[method]}</Button>}
    </div>)}
    {split && unused.length > 0 && <Button type="button" size="sm" variant="outline"
      onClick={() => onChange({ ...draft, rows: [...draft.rows, { method: unused[0], value: '' }] })}>Agregar medio</Button>}
    {split && <div className="finance-edit-allocation-summary" aria-live="polite">
      {parts ? parts.map(({ method, amount }) => <span key={method}>{moneyMethodLabels[method]} <strong>{money(amount)}</strong></span>)
        : <span>{draft.mode === 'percent' ? 'Los porcentajes deben sumar 100 %.' : 'Los importes deben sumar el total del movimiento.'} Cada medio debe tener un importe mayor a cero.</span>}
      {draft.mode === 'amount' && total > 0 && difference !== 0 && <strong>
        {difference > 0 ? 'Pendiente de asignar' : 'Excedente'}: {money(Math.abs(difference))}
      </strong>}
    </div>}
  </div>;
}
