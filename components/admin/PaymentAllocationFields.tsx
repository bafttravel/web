'use client';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { parseHotelSettlementAmount } from '@/lib/operations/hotel-accounts';
import { allocatePayment, moneyMethodLabels, moneyMethods, paymentPartsTotal, type PaymentPart } from '@/lib/operations/payment-allocation';
import type { CommissionPaymentMethod } from '@/lib/operations/types';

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

export default function PaymentAllocationFields({ draft, total, onChange, money, methods = moneyMethods }: {
  draft: PaymentAllocationDraft;
  total: number;
  onChange: (draft: PaymentAllocationDraft) => void;
  money: (amount: number) => string;
  methods?: readonly CommissionPaymentMethod[];
}) {
  const split = draft.mode !== 'single';
  const unused = methods.filter((method) => !draft.rows.some((row) => row.method === method));
  const parts = paymentAllocation(draft, total);

  function changeMode(mode: PaymentAllocationDraft['mode']) {
    if (mode === 'single') { onChange(singlePayment(draft.rows[0].method)); return; }
    const rates = parts?.map(({ method, amount }) => ({
      method, value: mode === 'percent' ? String(Math.round(amount * paymentPartsTotal / total) / 100) : String(amount / 100),
    }));
    if (split) { onChange({ mode, rows: rates ?? draft.rows.map(({ method }) => ({ method, value: '' })) }); return; }
    const rows = [
      { method: draft.rows[0].method, value: mode === 'percent' ? '50' : total > 1 ? String(Math.floor(total / 2) / 100) : '' },
      { method: unused[0], value: mode === 'percent' ? '50' : total > 1 ? String(Math.ceil(total / 2) / 100) : '' },
    ];
    onChange({ mode, rows });
  }

  return <div className="finance-edit-allocation">
    {methods.length > 1 && <label>Distribución del pago
      <select value={draft.mode} onChange={(event) => changeMode(event.target.value as PaymentAllocationDraft['mode'])}>
        <option value="single">Un solo medio</option>
        <option value="amount">Varios medios · por importe</option>
        <option value="percent">Varios medios · por porcentaje</option>
      </select>
    </label>}
    {draft.rows.map(({ method, value }, index) => <div className="finance-edit-allocation-row" key={index}>
      <label>Medio{split ? ` ${index + 1}` : ' del movimiento'}
        <select aria-label={split ? `Medio ${index + 1}` : 'Medio del movimiento'} value={method}
          onChange={(event) => onChange({ ...draft, rows: draft.rows.map((row, i) => i === index
            ? { ...row, method: event.target.value as CommissionPaymentMethod } : row) })}>
          {methods.filter((item) => item === method || unused.includes(item)).map((item) => <option key={item} value={item}>{moneyMethodLabels[item]}</option>)}
        </select>
      </label>
      {split && <label>{draft.mode === 'percent' ? 'Porcentaje' : 'Importe'} de {moneyMethodLabels[method]}
        <Input inputMode="decimal" value={value} onChange={(event) => onChange({ ...draft, rows: draft.rows.map((row, i) => i === index
          ? { ...row, value: event.target.value } : row) })} />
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
    </div>}
  </div>;
}
