import type { CommissionPaymentMethod } from './types';

export const paymentPartsTotal = 10_000;
export const moneyMethods = ['cash', 'transfer', 'card'] as const;
export const moneyMethodLabels = { cash: 'Efectivo', transfer: 'Transferencia', card: 'Tarjeta' } as const;

export type PaymentPart = { method: CommissionPaymentMethod; amount: number };
export type PaymentShare = { method: CommissionPaymentMethod; share: number };

/** Round in minor units without adding or losing a cent. Larger fractional parts get the spare cents first. */
export function allocatePayment(amount: number, shares: readonly PaymentShare[]): PaymentPart[] {
  const rows = shares.map(({ method, share }, index) => ({
    method, index,
    amount: Math.floor(amount / paymentPartsTotal) * share + Math.floor((amount % paymentPartsTotal) * share / paymentPartsTotal),
    remainder: ((amount % paymentPartsTotal) * share) % paymentPartsTotal,
  }));
  let spare = amount - rows.reduce((sum, row) => sum + row.amount, 0);
  for (const row of [...rows].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (spare <= 0) break;
    row.amount += 1;
    spare -= 1;
  }
  return rows.map(({ method, amount: part }) => ({ method, amount: part }));
}

/** Preserve both the reservation totals and the total paid with each method. */
export function distributeSettlement(amounts: readonly number[], parts: readonly PaymentPart[]): PaymentPart[][] {
  const remaining = parts.map(({ amount }) => amount);
  let available = remaining.reduce((sum, amount) => sum + amount, 0);
  return amounts.map((amount) => {
    const divisor = BigInt(available);
    const ratios = remaining.map((weight, index) => {
      const numerator = BigInt(amount) * BigInt(weight);
      return { index, amount: Number(numerator / divisor), remainder: numerator % divisor };
    });
    let spare = amount - ratios.reduce((sum, row) => sum + row.amount, 0);
    for (const row of [...ratios].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)) {
      if (!spare) break;
      row.amount += 1;
      spare -= 1;
    }
    available -= amount;
    return ratios.flatMap((row) => {
      remaining[row.index] -= row.amount;
      return row.amount ? [{ method: parts[row.index].method, amount: row.amount }] : [];
    });
  });
}
