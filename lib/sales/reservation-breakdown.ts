import type { VentaFinance } from './finance.ts';
import { reservationExtraUnitAmount } from '../reservas/extra-pricing.ts';
import { fractionDigitsForCents } from '../utils/currency.ts';

type PriceSource = {
  amountTotal?: unknown;
  baseSubtotalAmount?: unknown;
  extrasTotalAmount?: unknown;
  people?: unknown;
  peopleAdults?: unknown;
  peopleMinors?: unknown;
  pricingMode?: unknown;
  depositPercentAdults?: unknown;
  depositPercentMinors?: unknown;
  selectedExtras?: unknown;
  complimentary?: unknown;
};

type PriceLine = {
  label: string;
  amount: number;
  quantity?: number;
  unitAmount?: number;
};

export type ReservationMoneyRow = { label: string; value: string; emphasis?: 'total' | 'due' | 'credit' | 'paymentState' };
export type ReservationMoneyDetails = {
  incomplete: boolean;
  rows: ReservationMoneyRow[];
};

type ReservationBreakdown = {
  currency: string;
  incomplete: boolean;
  priceLines: PriceLine[];
  total: number;
  grossPaid: number;
  refunded: number;
  paid: number;
  pending: number;
  balance: number;
  complimentary: boolean;
};

const cents = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function bookedExtraLine(value: unknown, people: number): PriceLine | null {
  if (!value || typeof value !== 'object') return null;
  const extra = value as Record<string, unknown>;
  const name = typeof extra.label === 'string' ? extra.label.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
  if (!name || cents(extra.amount) === null) return null;

  const scope = extra.scope === 'per_person' || extra.scope === 'per_booking' ? extra.scope
    : extra.perPerson === true ? 'per_person' : extra.perPerson === false ? 'per_booking' : null;
  if (scope === 'per_person' && people < 1) return null;
  const quantity = scope === 'per_person' ? people : 1;
  const unit = reservationExtraUnitAmount({ ...extra, scope }, quantity);
  const amount = cents(Math.round(unit * quantity));
  if (amount === null) return null;

  const label = scope ? `${name} (${scope === 'per_person' ? 'por pasajero' : 'por reserva'})` : name;
  return scope === 'per_person' && cents(unit) !== null ? { label, amount, quantity, unitAmount: unit } : { label, amount };
}

export function reservationBreakdown(source: PriceSource, finance: VentaFinance): ReservationBreakdown | null {
  const currency = finance.currency.toUpperCase();
  const storedTotal = cents(source.amountTotal);
  if (!/^(ARS|USD|BRL|EUR)$/.test(currency) || storedTotal === null ||
      ![finance.billedTotal, finance.grossPaid, finance.refunded, finance.pendingAmount, finance.balance].every(Number.isSafeInteger) ||
      finance.priceMovements.some(({ amount }) => !Number.isSafeInteger(amount))) return null;

  const base = cents(source.baseSubtotalAmount);
  const storedExtras = cents(source.extrasTotalAmount);
  const selected = Array.isArray(source.selectedExtras) ? source.selectedExtras : [];
  const extras = selected.map((extra) => bookedExtraLine(extra, cents(source.people) ?? 0))
    .filter((line): line is PriceLine => line !== null);
  const extrasTotal = extras.reduce((sum, line) => sum + line.amount, 0);
  const complimentary = source.complimentary === true && finance.billedTotal === 0;
  const inferredBase = base ?? (storedExtras !== null ? cents(storedTotal - storedExtras) : null);
  const complete = inferredBase !== null && extras.length === selected.length &&
    (storedExtras === null || extrasTotal === storedExtras) && inferredBase + extrasTotal === storedTotal;
  const isDeposit = (percent: unknown) => typeof percent === 'number' && percent > 0 && percent < 100;
  const baseIsDeposit = source.pricingMode === 'percent' &&
    (Number(source.peopleAdults) > 0 || Number(source.peopleMinors) > 0) &&
    (source.peopleAdults === 0 || isDeposit(source.depositPercentAdults)) &&
    (source.peopleMinors === 0 || isDeposit(source.depositPercentMinors));
  const priceLines: PriceLine[] = complete
    ? [{ label: baseIsDeposit ? 'Seña pactada' : 'Importe base de la reserva', amount: inferredBase }, ...extras]
    : [{ label: 'Importe registrado', amount: storedTotal }];

  const movementLabels = { extra: 'Adicional', discount: 'Descuento', adjustment: 'Recargo' };
  for (const movement of finance.priceMovements) {
    priceLines.push({ label: movementLabels[movement.kind], amount: movement.amount });
  }
  // Historic adjustments can exceed the price. Explain the existing zero floor.
  const discountLimit = finance.billedTotal - (storedTotal + finance.adjustments);
  if (discountLimit > 0) priceLines.push({ label: 'Descuento excedente no aplicado', amount: discountLimit });

  return {
    currency, incomplete: (!complete && !complimentary) || discountLimit > 0,
    priceLines, total: finance.billedTotal, grossPaid: finance.grossPaid, refunded: finance.refunded,
    paid: finance.totalPaid, pending: finance.pendingAmount, balance: finance.balance, complimentary,
  };
}

export function formatReservationAmount(amount: number, currency: string, currencyDisplay: 'code' | 'symbol') {
  return (amount / 100).toLocaleString('es-AR', {
    style: 'currency', currency, currencyDisplay, ...fractionDigitsForCents(amount),
  }).replace(/\u00a0/g, ' ');
}

export function reservationMoneyDetails(
  breakdown: ReservationBreakdown | null,
  currencyDisplay: 'code' | 'symbol' = 'code',
): ReservationMoneyDetails | null {
  if (!breakdown) return null;
  const { currency, priceLines, total, grossPaid, refunded, paid, pending, balance, incomplete, complimentary } = breakdown;
  const money = (amount: number) => formatReservationAmount(amount, currency, currencyDisplay);
  const rows: ReservationMoneyRow[] = priceLines.map(({ label, amount, quantity, unitAmount }) => ({
    label: quantity !== undefined && unitAmount !== undefined ? `${label} · ${quantity} × ${money(unitAmount)}` : label,
    value: money(amount),
  }));
  rows.push({ label: 'Total', value: money(total), emphasis: 'total' });
  if (refunded > 0) {
    rows.push({ label: 'Pagos acreditados', value: money(grossPaid) }, { label: 'Devoluciones', value: money(-refunded) });
  }
  rows.push({ label: 'Abonado neto', value: money(paid) });
  if (pending > 0) rows.push({ label: 'Pago en proceso', value: money(pending) });
  if (balance !== 0) rows.push({ label: balance < 0 ? 'Saldo a favor' : 'Saldo pendiente', value: money(Math.abs(balance)), emphasis: balance < 0 ? 'credit' : 'due' });
  else if (complimentary || paid > 0) {
    rows.push({ label: 'Estado del pago', value: complimentary ? 'Cortesía' : 'Pago completado', emphasis: 'paymentState' });
  }
  return { incomplete, rows };
}

export function reservationMoneyTextLines(details: ReservationMoneyDetails): string[] {
  return details.rows.map(({ label, value }) => `${label}: ${value}`);
}
