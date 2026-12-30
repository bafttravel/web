import type { CommissionPaymentMethod, CommissionRule, HotelCommissions, LedgerEntry, PaymentRecord, ReservationOperations } from './types';
import { currencyCode } from './currency.ts';
import { reservationServiceExecuted } from '../reservas/business-status.ts';
import { reservationExtraLineAmount } from '../reservas/extra-pricing.ts';
import { computeVentaFinance } from '../sales/finance.ts';
import { paymentPartsTotal } from './payment-allocation.ts';
import { addonAllocation, providerAccounts } from './addon-costs.ts';

export const providerCostIssueLabels = {
  missing: 'Sin costo de proveedor cargado',
  multiple: 'Seleccioná un único proveedor en la venta',
  reconciliation: 'Hay pagos a un proveedor anterior o en otra moneda. Conciliá los movimientos antes de pagar.',
  assignment: 'Revisá la asignación de proveedores de los adicionales en Ventas antes de pagar.',
  unconfirmed: 'Comisión cero de BAFT sin confirmar',
  excessive: 'La comisión de BAFT supera la venta neta',
  invalid: 'Costo de proveedor inválido o en otra moneda',
} as const;

export function dateKey(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'object') {
    if ('toDate' in value && typeof value.toDate === 'function') return dateKey(value.toDate());
    if ('seconds' in value) return dateKey(new Date(Number(value.seconds) * 1000));
    if ('_seconds' in value) return dateKey(new Date(Number(value._seconds) * 1000));
  }
  if (value instanceof Date) return value.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : dateKey(d);
}
export function ageAt(birth: string | undefined, date: string): number | null {
  if (!birth || !/^\d{4}-\d{2}-\d{2}$/.test(birth) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const b = new Date(`${birth}T12:00:00Z`);
  const departure = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(departure.getTime()) || departure.toISOString().slice(0, 10) !== date) return null;
  if (Number.isNaN(b.getTime()) || b.toISOString().slice(0, 10) !== birth) return null;
  let age = Number(date.slice(0, 4)) - Number(birth.slice(0, 4));
  if (date.slice(5) < birth.slice(5)) age--;
  return age >= 0 && age <= 120 ? age : null;
}
export function ageBand(age: number | null): string {
  if (age === null) return 'Sin informar';
  return age < 13 ? '0–12' : age < 18 ? '13–17' : age < 30 ? '18–29' : age < 45 ? '30–44' : age < 60 ? '45–59' : '60+';
}
export function ruleAmount(rule: CommissionRule | null | undefined, base: number, people: number, currency: string): number | null {
  const code = currencyCode(currency);
  if (!code || !rule || !['percent', 'per_person', 'per_booking'].includes(rule.type) || !Number.isFinite(rule.value) ||
    rule.value < 0 || (rule.type === 'percent' && rule.value > 100)) return null;
  if (rule.type !== 'percent' && currencyCode(rule.currency) !== code) return null;
  const amount = Math.round(rule.type === 'percent' ? base * rule.value / 100 : rule.value * 100 * (rule.type === 'per_person' ? people : 1));
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

/** Round BAFT's share of the net sale once; the provider receives the remainder. */
export function providerSplit(rule: CommissionRule | null | undefined, netSale: number | null, people: number, currency: string) {
  const commission = netSale === null ? null : ruleAmount(rule, netSale, people, currency);
  if (commission === null || netSale === null || !Number.isSafeInteger(netSale) || netSale < 0 ||
    (rule?.type === 'per_person' && (!Number.isSafeInteger(people) || people < 1))) {
    return { amount: null, commission: null, issue: 'invalid' } as const;
  }
  if (commission > netSale) return { amount: null, commission: null, issue: 'excessive' } as const;
  return { amount: netSale - commission, commission, issue: null } as const;
}

export function assignedProviderSplit(operations: ReservationOperations | undefined, netSale: number | null, people: number, currency: string) {
  const assigned = operations?.providers ?? [];
  if (!assigned.length) return { amount: null, commission: null, issue: 'missing' } as const;
  if (assigned.some((provider) => provider.needsReconciliation)) return { amount: null, commission: null, issue: 'reconciliation' } as const;
  if (assigned.length > 1) return { amount: null, commission: null, issue: 'multiple' } as const;
  const [provider] = assigned;
  if (provider.rule?.value === 0 && !(provider.zeroCostConfirmed ?? operations?.costsComplete)) {
    return { amount: null, commission: null, issue: 'unconfirmed' } as const;
  }
  return providerSplit(provider.rule, netSale, people, currency);
}
export function isCashPayment(p: PaymentRecord): boolean {
  if (p.correctedBy) return false;
  const statusOk = p.movementType === 'refund' ? ['paid', 'approved', 'completed', 'refunded', 'recorded', ''].includes(p.status) : ['paid', 'approved', 'completed', 'succeeded', 'accredited', 'manual_confirmed'].includes(p.status);
  return statusOk && (!p.movementType || p.movementType === 'payment' || p.movementType === 'refund');
}
export function signedPayment(p: PaymentRecord): number {
  return isCashPayment(p) ? Math.abs(p.amount) * (p.movementType === 'refund' ? -1 : 1) : 0;
}
export function commissionPaymentMethod(method: string): CommissionPaymentMethod | null {
  const value = String(method ?? '').trim().toLowerCase();
  if (['cash', 'efectivo', 'pesos', 'ars'].includes(value)) return 'cash';
  if (['transfer', 'transferencia', 'bank', 'deposit', 'depósito', 'deposito'].includes(value)) return 'transfer';
  if (['card', 'tarjeta', 'tarjeta de crédito', 'tarjeta de credito', 'credit_card', 'debit_card', 'mercadopago', 'mercado_pago', 'mercado pago', 'wetravel'].includes(value)) return 'card';
  return null;
}
export function collectorForPayment(sellerHotelId: string | undefined, method: string): 'baft' | 'hotel' {
  return sellerHotelId && commissionPaymentMethod(method) === 'cash' ? 'hotel' : 'baft';
}
type PaymentCollectorRecord = Pick<PaymentRecord, 'method' | 'collectedBy' | 'collectorConfirmed'>;
export function recordedPaymentCollector(sellerHotelId: string | undefined, payment: PaymentCollectorRecord) {
  // Older records stored a derived collector that can disagree with the historically applied settlement.
  return payment.collectorConfirmed === true && (payment.collectedBy === 'baft' || payment.collectedBy === 'hotel')
    ? payment.collectedBy : collectorForPayment(sellerHotelId, payment.method);
}
export function correctedPaymentCollector(sellerHotelId: string | undefined, original: PaymentCollectorRecord, method: string) {
  return commissionPaymentMethod(original.method) === commissionPaymentMethod(method)
    ? recordedPaymentCollector(sellerHotelId, original) : collectorForPayment(sellerHotelId, method);
}
export function commissionRuleForMethod(rules: HotelCommissions, method: CommissionPaymentMethod): CommissionRule | undefined {
  if (method === 'cash') return rules.cash;
  if (method === 'transfer') return rules.deposit ?? rules.bank;
  return rules.creditCard === null ? undefined : rules.creditCard ?? rules.bank ?? rules.deposit;
}
export type VendorPayoutSnapshot = {
  bonusPercent: number; bonusAmount: number; grossProfit: number | null; baseCommission: number;
  commissionType?: 'percent' | 'fixed'; commissionValue?: number;
};

export type BusinessReservation = {
  id: string; reservationCode?: string; packageId?: string; experienceId?: string; packageTitle?: string; experienceTitle?: string;
  date: string; createdAt?: unknown; people: number; amountTotal: number; currency: string; status: string;
  baseSubtotalAmount?: number | null; extrasTotalAmount?: number | null;
  selectedExtras?: Array<Parameters<typeof reservationExtraLineAmount>[0]> | null;
  customerName?: string; customerEmail?: string; customerPhone?: string; customerCountry?: string; customerBirthDate?: string;
  passengerDetails?: Array<{ firstName: string; lastName: string; birthDate?: string; nationality?: string; diet?: string }>;
  referredBy?: {
    vendorId: string; vendorName: string; commissionAmount: number; commissionCurrency: string;
    commissionType?: 'percent' | 'fixed'; commissionValue?: number;
    payoutStatus?: string; payoutAt?: unknown;
    paidAmount?: number;
    payoutSnapshot?: VendorPayoutSnapshot;
  };
  /** Read from the referred vendor's current profile, never from the sale channel. */
  vendorBonusPercent?: number;
  vendorUnavailable?: boolean;
  operations?: ReservationOperations;
  serviceExecutedAt?: unknown;
  createdByAdmin?: boolean;
  statusHistory?: Array<{ status?: unknown; actor?: unknown }>;
};
function includedExtras(r: BusinessReservation, matched: PaymentRecord[]) {
  if (r.extrasTotalAmount != null) return r.extrasTotalAmount;
  if (r.selectedExtras?.length) return r.selectedExtras.reduce((sum, line) => sum + reservationExtraLineAmount(line, r.people), 0);
  if (r.baseSubtotalAmount != null) return Math.max(0, r.amountTotal - r.baseSubtotalAmount);
  return matched.reduce((sum, p) => sum + (p.includedInTotal && p.movementType === 'extra' ? p.amount : 0), 0);
}

export function reservationFinancials(r: BusinessReservation, payments: PaymentRecord[], ledger: LedgerEntry[] = []) {
  const currency = currencyCode(r.currency);
  const activePayment = (p: PaymentRecord) => String(p.status ?? '').toLowerCase() !== 'voided' && !p.correctedBy;
  const records = payments.filter((p) => p.reservationId === r.id);
  const matched = records.filter((p) => activePayment(p) && !!currency && currencyCode(p.currency) === currency);
  const unknownPayments = records.some((p) => activePayment(p) && !currencyCode(p.currency));
  const unknownCommissionAdjustments = records.some((p) => activePayment(p) && !currencyCode(p.currency) &&
    (['discount', 'refund', 'adjustment'].includes(String(p.movementType ?? '')) || (p.movementType === 'extra' && !p.includedInTotal)));
  const unknownEntries = ledger.some((e) => e.reservationId === r.id && !currencyCode(e.currency));
  const netPaid = Math.max(0, matched.reduce((s, p) => s + signedPayment(p), 0));
  const sale = computeVentaFinance(r, records);
  const gross = Math.max(0, sale.billedTotal - sale.refunded);
  const netSale = Number.isSafeInteger(r.amountTotal) && Number.isSafeInteger(gross) ? gross : null;
  // priceMovements excludes extras already included in the reservation total.
  const included = includedExtras(r, matched);
  let extras = included;
  let discounts = 0;
  for (const { kind, amount } of sale.priceMovements) {
    if (kind === 'extra') extras += amount;
    if (kind === 'discount') discounts -= amount;
  }
  // Preserve the excursion-only base for historical provider audits.
  extras = Math.min(gross, Math.max(0, extras));
  const originalBase = r.baseSubtotalAmount ?? r.amountTotal - included;
  const base = Math.max(0, Math.min(gross - extras, originalBase - discounts - sale.refunded));
  const paidCash = Math.max(0, matched.filter((p) => commissionPaymentMethod(p.method) === 'cash').reduce((s, p) => s + signedPayment(p), 0));
  const paidDeposit = Math.max(0, matched.filter((p) => commissionPaymentMethod(p.method) === 'transfer').reduce((s, p) => s + signedPayment(p), 0));
  const paidCard = Math.max(0, matched.filter((p) => commissionPaymentMethod(p.method) === 'card').reduce((s, p) => s + signedPayment(p), 0));
  const classified = paidCash + paidDeposit + paidCard;
  const cancelled = r.status === 'cancelled';
  const serviceExecuted = reservationServiceExecuted(r) || ledger.some((entry) =>
    entry.reservationId === r.id && entry.kind === 'provider_payment' && !ledger.some((reversal) => reversal.reversalOf === entry.id));
  let hotelCommission = 0;
  let commissionComplete = !!currency && !r.operations?.sellerHotelId;
  let cashCommission = 0;
  let depositCommission: number | null = null;
  let cardCommission: number | null = null;
  let reportedCashCommission: number | null = null;
  let commissionBreakdown: Array<{ method: CommissionPaymentMethod; share: number; rule: CommissionRule | null; amount: number | null }> = [];
  let cashCommissionComplete = !!currency && !r.operations?.sellerHotelId;
  const hotelAmount = (rule: CommissionRule | null | undefined) =>
    rule?.type === 'percent' && netSale === null ? null : ruleAmount(rule, netSale ?? 0, r.people, currency);
  if (r.operations?.commissions) {
    const cash = hotelAmount(commissionRuleForMethod(r.operations.commissions, 'cash'));
    const deposit = hotelAmount(commissionRuleForMethod(r.operations.commissions, 'transfer'));
    const card = hotelAmount(commissionRuleForMethod(r.operations.commissions, 'card'));
    cashCommission = cash ?? 0;
    reportedCashCommission = unknownCommissionAdjustments ? null : cash;
    depositCommission = unknownCommissionAdjustments ? null : deposit;
    cardCommission = unknownCommissionAdjustments ? null : card;
    cashCommissionComplete = cash !== null && !unknownCommissionAdjustments;
    const selectedMethod = r.operations.commissionMethod || '';
    const selectedRule = selectedMethod ? hotelAmount(commissionRuleForMethod(r.operations.commissions, selectedMethod)) : null;
    commissionComplete = !!currency && !unknownCommissionAdjustments && (!!selectedMethod ? selectedRule !== null : classified > 0 && Math.abs(classified - netPaid) < 1 && cash !== null && deposit !== null && card !== null);
    if (selectedMethod && selectedRule !== null && !unknownCommissionAdjustments) hotelCommission = selectedRule;
    else if (!selectedMethod && !unknownCommissionAdjustments && classified > 0 && Math.abs(classified - netPaid) < 1 && classified > 0) {
      hotelCommission = Math.round(((cash ?? 0) * paidCash + (deposit ?? 0) * paidDeposit + (card ?? 0) * paidCard) / classified);
    }
  }
  const parts = r.operations?.sellerHotelId ? r.operations.hotelCommissionParts : undefined;
  if (parts?.length) {
    const weighted = parts.map(({ method, share, rule }) => {
      const whole = hotelAmount(rule);
      const known = whole !== null && Number.isSafeInteger(whole) && !unknownCommissionAdjustments;
      const fraction = known ? (whole % paymentPartsTotal) * share : 0;
      return { method, share, rule, amount: known ? Math.floor(whole / paymentPartsTotal) * share + Math.floor(fraction / paymentPartsTotal) : null,
        remainder: fraction % paymentPartsTotal };
    });
    let spare = Math.round(weighted.reduce((sum, part) => sum + part.remainder, 0) / paymentPartsTotal);
    for (const part of [...weighted].sort((a, b) => b.remainder - a.remainder)) {
      if (spare <= 0 || part.amount === null) break;
      part.amount += 1;
      spare -= 1;
    }
    commissionBreakdown = weighted.map(({ method, share, rule, amount }) => ({ method, share, rule, amount }));
    commissionComplete = !!currency && commissionBreakdown.every(({ amount }) => Number.isSafeInteger(amount));
    hotelCommission = commissionComplete ? commissionBreakdown.reduce((total, { amount }) => total + (amount ?? 0), 0) : 0;
    reportedCashCommission = commissionBreakdown.find(({ method }) => method === 'cash')?.amount ?? (commissionComplete ? 0 : null);
    depositCommission = commissionBreakdown.find(({ method }) => method === 'transfer')?.amount ?? null;
    cardCommission = commissionBreakdown.find(({ method }) => method === 'card')?.amount ?? null;
    cashCommission = reportedCashCommission ?? 0;
    cashCommissionComplete = reportedCashCommission !== null;
  }
  if (cancelled) {
    hotelCommission = 0;
    cashCommission = 0;
    reportedCashCommission = 0;
    depositCommission = 0;
    cardCommission = 0;
    commissionBreakdown = commissionBreakdown.map((part) => ({ ...part, amount: 0 }));
  }
  const allocation = addonAllocation(r, netSale, sale.priceMovements.reduce((s, p) => p.kind === 'extra' ? s + p.amount : s, 0));
  const invalidAllocation = !!r.operations?.addonProviders?.length && (!allocation || allocation.lines.some(line => line.service.cost === null));
  const mainNet = invalidAllocation ? null : allocation?.mainNet ?? netSale;
  const main = assignedProviderSplit(r.operations, mainNet, r.people, currency);
  const providers = providerAccounts(r, main, allocation);
  const providerCostIssue: keyof typeof providerCostIssueLabels | null = r.operations?.addonProviders?.some(t => t.unavailable) ? 'assignment' :
    invalidAllocation ? 'invalid' : allocation && main.issue === 'missing' ? null : main.issue;
  const providerCost = cancelled && !serviceExecuted ? 0 : providers.reduce((sum, p) => sum + (p.amount ?? 0), 0);
  const passThrough = r.operations?.providers?.length ? 0 : allocation?.unassigned ?? extras;
  const collectedByHotel = Math.max(0, matched.filter((p) => recordedPaymentCollector(r.operations?.sellerHotelId, p) === 'hotel').reduce((s, p) => s + signedPayment(p), 0));
  const entries = ledger.filter((e) => e.reservationId === r.id && !!currency && currencyCode(e.currency) === currency);
  const activeEntries = entries.filter((e) => e.kind !== 'reversal' && !entries.some((x) => x.reversalOf === e.id));
  const hotelEntries = activeEntries.filter((e) => e.counterpartyId === r.operations?.sellerHotelId);
  const allocatedExpenses = activeEntries.filter((e) => e.kind === 'expense').reduce((s, e) => s + e.amount, 0);
  const hotelPaidInMoney = hotelEntries.filter((e) => e.kind === 'hotel_payment').reduce((s, e) => s + e.amount, 0);
  const hotelReceivedInMoney = hotelEntries.filter((e) => e.kind === 'hotel_receipt').reduce((s, e) => s + e.amount, 0);
  const offsets = hotelEntries.filter((e) => e.kind === 'offset');
  const hotelPayableOffset = offsets.filter((e) => e.offsetSide !== 'receivable').reduce((s, e) => s + e.amount, 0);
  const hotelReceivableOffset = offsets.filter((e) => e.offsetSide !== 'payable').reduce((s, e) => s + e.amount, 0);
  const hotelPaid = hotelPaidInMoney + hotelPayableOffset;
  const hotelReceived = hotelReceivedInMoney + hotelReceivableOffset;
  const hotelCommissionRetained = Math.min(collectedByHotel, cashCommission, Math.max(0, hotelCommission - hotelPaid));
  const unknownHotelPayments = records.some((p) => activePayment(p) && (!p.movementType || p.movementType === 'payment' || p.movementType === 'refund') && recordedPaymentCollector(r.operations?.sellerHotelId, p) === 'hotel' && !currencyCode(p.currency));
  const invalidHotelEntry = (e: LedgerEntry) => e.reservationId === r.id &&
    (currencyCode(e.currency) !== currency || e.counterpartyId !== r.operations?.sellerHotelId) &&
    !ledger.some((reversal) => reversal.kind === 'reversal' && reversal.reversalOf === e.id);
  const unknownHotelPaymentsLedger = ledger.some((e) => (e.kind === 'hotel_payment' || e.kind === 'offset' && e.offsetSide !== 'receivable') && invalidHotelEntry(e));
  const unknownHotelReceiptsLedger = ledger.some((e) => (e.kind === 'hotel_receipt' || e.kind === 'offset' && e.offsetSide !== 'payable') && invalidHotelEntry(e));
  const hotelPaymentProvisional = !commissionComplete || unknownHotelPaymentsLedger;
  const hotelReceiptReview = !commissionComplete || collectedByHotel > 0 && !cashCommissionComplete || unknownHotelPayments || unknownHotelPaymentsLedger || unknownHotelReceiptsLedger;
  const moneyComplete = !!currency && !unknownPayments && !unknownEntries;
  // Unresolved assignments can move a payment between services of the same company.
  const providerBalancesComplete = moneyComplete && providerCostIssue !== 'reconciliation' && providerCostIssue !== 'assignment';
  // Direct sales without a provider still exclude pass-through extras.
  const grossProfit = netSale !== null && Number.isSafeInteger(extras) && moneyComplete && !cancelled &&
    (!providerCostIssue || providerCostIssue === 'missing') ? netSale - providerCost - passThrough : null;
  const referral = r.referredBy;
  // Old paid commissions have no snapshot: their entire historical amount is the base.
  const settled = referral?.payoutStatus === 'paid';
  const snapshot = settled ? referral.payoutSnapshot : undefined;
  const baseCommission = snapshot?.baseCommission ?? referral?.commissionAmount ?? 0;
  const bonusPercent = settled ? snapshot?.bonusPercent ?? 0
    : referral?.vendorId && !cancelled && referral.payoutStatus !== 'cancelled' ? r.vendorBonusPercent ?? 0 : 0;
  const bonusBase = snapshot ? snapshot.grossProfit : grossProfit;
  const points = Math.round(bonusPercent * 100);
  const bonusAmount = snapshot?.bonusAmount ?? (bonusPercent === 0 ? 0 :
    Number.isSafeInteger(bonusBase) && bonusBase !== null && bonusBase >= 0 && points >= 0 && points <= 10000 && points / 100 === bonusPercent
      ? Math.floor(bonusBase / 10000) * points + Math.round((bonusBase % 10000) * points / 10000) : null);
  const vendorComplete = !referral || (!!currency && currencyCode(referral.commissionCurrency) === currency &&
    Number.isSafeInteger(referral.commissionAmount) && baseCommission >= 0 && bonusAmount !== null && bonusAmount >= 0 &&
    Number.isSafeInteger(baseCommission + bonusAmount));
  const vendorCommission = cancelled || !vendorComplete ? 0 : baseCommission + (bonusAmount ?? 0);
  const result = grossProfit !== null && commissionComplete && vendorComplete && referral?.payoutStatus !== 'cancelled'
    ? grossProfit - hotelCommission - vendorCommission : null;
  return {
    sale, netSale, extras, result, gross: cancelled ? 0 : gross, base, netPaid, refunds: sale.refunded, allocation, mainNet, passThrough,
    hotelCommission, vendorCommission, baseCommission, bonusAmount, bonusPercent, bonusBase, grossProfit, providerCost, providers, allocatedExpenses,
    margin: result !== null && !providerCostIssue &&
      (!r.operations?.sellerHotelId || netPaid >= gross && classified === netPaid) ? result - allocatedExpenses : null,
    providerCostIssue, providerBalancesComplete, commissionComplete, vendorComplete, moneyComplete,
    hotelPayable: Math.max(0, hotelCommission - hotelPaid - hotelCommissionRetained),
    hotelReceivable: Math.max(0, collectedByHotel - hotelCommissionRetained - hotelReceived),
    hotelPaymentExcess: Math.max(0, hotelPaid + hotelCommissionRetained - hotelCommission),
    hotelReceiptExcess: Math.max(0, hotelReceived + hotelCommissionRetained - collectedByHotel),
    hotelPaidInMoney, hotelReceivedInMoney, hotelPayableOffset, hotelReceivableOffset,
    collectedByHotel, hotelCommissionRetained, cashCommission,
    hotelCashCommission: reportedCashCommission, hotelDepositCommission: depositCommission, hotelCardCommission: cardCommission,
    commissionBreakdown,
    hotelPaymentProvisional, hotelReceiptReview, serviceExecuted,
    commissionProvisional: hotelPaymentProvisional,
  };
}
