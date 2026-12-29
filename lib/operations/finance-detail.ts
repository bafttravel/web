import { attachmentPreviewInfo } from '../admin/attachment-preview.ts';
import { paymentEntryLabels } from '../admin/payments.ts';
import { referralStatus } from '../admin/referrals.ts';
import { reservationBusinessStatus, reservationStatusLabels } from '../reservas/business-status.ts';
import { normalizeFinanceMovementType } from '../sales/finance.ts';
import { reservationBreakdown } from '../sales/reservation-breakdown.ts';
import { commissionPaymentMethod, isCashPayment, providerCostIssueLabels, recordedPaymentCollector, reservationFinancials, type BusinessReservation } from './calculations.ts';
import { currencyCode } from './currency.ts';
import { effectiveLedger, reservationLiquidation, sortFinanceRecordsByCreation } from './finance.ts';
import type { LedgerEntry, PaymentRecord } from './types';

export type FinanceDetailReservation = BusinessReservation & {
  complimentary?: boolean;
  mercadoPagoStatus?: string;
  mercadoPagoPaymentId?: string;
  wetravelStatus?: string;
  paidAt?: unknown;
  paymentTrackingVersion?: number;
  attachments?: Array<{ id: string; name?: string; url: string; type?: string }>;
  referredBy?: BusinessReservation['referredBy'] & { payoutStatus?: string; payoutAt?: unknown };
};

export type FinanceDetailPayment = PaymentRecord & {
  source?: string;
  recordedBy?: string | null;
  message?: string | null;
  reference?: string | null;
  mercadoPagoPaymentId?: string | null;
  wetravelPaymentId?: string | null;
  correctionReason?: string | null;
  receiptUrl?: string | null;
};

export function canCorrectPassengerMovement(payment: FinanceDetailPayment) {
  return (payment.source === 'manual' || (payment.source == null && (!!payment.recordedBy || payment.id === `admin_${payment.reservationId}`))) &&
    !payment.mercadoPagoPaymentId && !payment.wetravelPaymentId &&
    !payment.correctedBy && String(payment.status ?? '').toLowerCase() !== 'voided' && !payment.includedInTotal;
}

export function canCorrectLedgerMovement(entry: LedgerEntry) {
  return entry.kind === 'hotel_payment' || entry.kind === 'hotel_receipt' || entry.kind === 'provider_payment';
}

export type FinanceDetailTarget = {
  reservationId?: string;
  movementId?: string;
  section?: 'passenger';
};

const passengerMovementLabels = {
  payment: 'Cobro del pasajero',
  refund: 'Reintegro',
  discount: 'Descuento',
  extra: 'Adicional',
  adjustment: 'Ajuste',
};

const passengerPaymentStatuses: Record<string, string> = {
  paid: 'Acreditado', approved: 'Acreditado', completed: 'Acreditado', accredited: 'Acreditado',
  manual_confirmed: 'Acreditado', succeeded: 'Acreditado', pending: 'Pendiente', in_process: 'En proceso',
  authorized: 'Autorizado', in_mediation: 'En revisión', pending_waiting_payment: 'Pendiente',
  refunded: 'Reintegrado', rejected: 'Rechazado', failed: 'Fallido', cancelled: 'Cancelado',
  recorded: 'Registrado', registered: 'Registrado', registrado: 'Registrado', charged_back: 'Contracargo',
};

function receiptLink(value?: string | null) {
  return typeof value === 'string' && /^https:\/\//i.test(value) ? value : null;
}

export function buildFinanceReservationDetail({
  reservation, payments, ledger, partyNames = new Map(), relatedCodes = new Map(), archived = null, rateOrigins,
}: {
  reservation: FinanceDetailReservation | null;
  payments: FinanceDetailPayment[];
  ledger: LedgerEntry[];
  partyNames?: ReadonlyMap<string, string>;
  relatedCodes?: ReadonlyMap<string, string>;
  archived?: { deletedAt?: unknown; deletedBy?: string } | null;
  rateOrigins?: { hotel?: string; providers: ReadonlyMap<string, string> };
}) {
  const movements = sortFinanceRecordsByCreation(ledger);
  const reversals = new Map(movements.filter((entry) => entry.kind === 'reversal').map((entry) => [entry.reversalOf, entry]));
  const corrected = new Set(movements.map(({ correctsMovementId }) => correctsMovementId).filter(Boolean));
  const ops = reservation?.operations;
  const seller = ops?.sellerHotelId ? ops.sellerHotelName || partyNames.get(ops.sellerHotelId) || 'Hotel sin nombre' : null;
  const currency = currencyCode(reservation?.currency);
  // The archive keeps evidence, but does not contain all inputs needed to recreate active balances.
  const finance = reservation && !archived ? reservationFinancials(reservation, payments, ledger) : null;
  const sale = finance?.sale;
  const passengerNeedsReview = !currency || payments.some((payment) =>
    !payment.correctedBy && String(payment.status ?? '').toLowerCase() !== 'voided' && !currencyCode(payment.currency),
  );
  const breakdown = reservation?.selectedExtras?.length && sale && !passengerNeedsReview
    ? reservationBreakdown(reservation, sale) : null;
  const status = reservation?.status === 'cancelled' ? reservationStatusLabels.cancelled
    : reservation && sale && !passengerNeedsReview ? reservationStatusLabels[reservationBusinessStatus(reservation, sale)]
    : archived && reservation?.status && Object.hasOwn(reservationStatusLabels, reservation.status)
      ? reservationStatusLabels[reservation.status as keyof typeof reservationStatusLabels]
    : null;
  const active = effectiveLedger(ledger);
  const knownProviderNames = new Map((finance?.providers ?? ops?.providers ?? []).map((provider) => [provider.providerId, provider.name]));
  const liquidation = reservation && finance && sale
    ? reservationLiquidation(reservation, finance, active, currency, partyNames, partyNames) : null;
  const cancelled = reservation?.status === 'cancelled';
  const cancelledWithoutService = cancelled && !finance?.serviceExecuted;
  const providers = (liquidation?.providers ?? []).map(provider => ({
    id: provider.id, name: provider.name, rule: provider.rule, status: provider.status, services: provider.services,
    cost: cancelledWithoutService ? 0 : provider.amount,
    commission: cancelledWithoutService ? 0 : provider.commission,
    rateOrigin: rateOrigins?.providers.get(provider.id),
    paid: provider.paid,
    payable: cancelledWithoutService ? 0 : provider.payable,
    paymentExcess: cancelledWithoutService ? provider.paid : provider.paymentExcess ?? null,
    servicePending: !cancelledWithoutService && !finance?.serviceExecuted,
  }));
  const hotel = liquidation?.hotel;
  const vendor = liquidation?.vendor;
  const validVendor = finance?.vendorComplete && !cancelled && reservation?.referredBy?.payoutStatus !== 'cancelled';
  const amountsDue = [
    ...providers.map(provider => provider.payable),
    ...(hotel ? [hotel.payable] : []),
    ...(vendor ? [validVendor ? vendor.payable : null] : []),
  ];
  const knownDue = amountsDue.filter(value => value !== null);

  return {
    reservation: reservation ? {
      id: reservation.id, code: reservation.reservationCode || 'Sin código', date: reservation.date,
      excursion: reservation.packageTitle || reservation.experienceTitle || 'Sin excursión',
      customer: reservation.customerName || 'Sin informar', people: reservation.people,
      channel: ops?.channel ?? null, status, seller: seller || (ops && !archived ? 'Venta directa BAFT' : null), currency,
      createdAt: reservation.createdAt, serviceExecuted: finance?.serviceExecuted,
      archivedTotal: archived && Number.isFinite(reservation.amountTotal) ? reservation.amountTotal : null,
    } : null,
    archived,
    settlement: liquidation && finance && !cancelled ? {
      total: liquidation.total, result: liquidation.commission, review: liquidation.commissionReviewReason,
      base: finance.netSale, extras: liquidation.extras, providerCost: liquidation.providerCost, grossProfit: finance.grossProfit,
      passThrough: finance.passThrough,
      payable: amountsDue.length && !knownDue.length ? null : knownDue.reduce((sum, value) => sum + value, 0),
      partial: knownDue.length !== amountsDue.length,
      estimate: reservation?.status === 'pending',
    } : null,
    sale: sale ? {
      // Price movements appear separately below the original sale.
      components: breakdown && !breakdown.incomplete
        ? breakdown.priceLines.slice(0, 1 + (reservation?.selectedExtras?.length ?? 0)).map(({ label, amount }, i) =>
          ({ label, amount, net: finance?.allocation?.net[i] })) : [],
      baseTotal: passengerNeedsReview ? null : sale.baseTotal,
      adjustments: passengerNeedsReview ? [] : sale.priceMovements.map(({ kind, amount }) => ({ label: passengerMovementLabels[kind], amount })),
      billedTotal: passengerNeedsReview ? null : sale.billedTotal,
      refunded: passengerNeedsReview ? null : sale.refunded,
      totalPaid: passengerNeedsReview ? null : sale.totalPaid,
      balance: passengerNeedsReview ? null : sale.balance,
      pendingAmount: sale.pendingAmount, paidViaReservaFallback: sale.paidViaReservaFallback,
    } : null,
    providers,
    providerCostIssue: providers.length && finance?.providerCostIssue ? providerCostIssueLabels[finance.providerCostIssue] : null,
    referral: reservation?.referredBy ? {
      id: reservation.referredBy.vendorId, paymentStatus: vendor?.status, paymentExcess: vendor?.paymentExcess,
      baseCommission: vendor?.baseCommission ?? null, bonusPercent: vendor?.bonusPercent ?? 0,
      bonusAmount: vendor?.bonusAmount ?? null, bonusBase: vendor?.bonusBase ?? null,
      name: reservation.referredBy.vendorName || 'Vendedor sin nombre',
      amount: finance?.vendorComplete === false ? null : vendor ? vendor.amount : reservation.referredBy.commissionAmount,
      rate: vendor?.rate, paid: finance?.vendorComplete ? vendor?.paid ?? null : null,
      payable: validVendor ? vendor?.payable ?? null : null,
      waiting: vendor?.status === 'waiting',
      currency: currencyCode(reservation.referredBy.commissionCurrency), status: vendor?.status === 'partial' ? 'Pago parcial' : referralStatus(reservation.referredBy.payoutStatus).label,
      paidAt: reservation.referredBy.payoutAt,
    } : null,
    attachments: (Array.isArray(reservation?.attachments) ? reservation.attachments : []).filter((file) => file?.id)
      .map(({ id, name, url, type }) => {
        const { href, label } = attachmentPreviewInfo({ name, url, type: typeof type === 'string' ? type : undefined });
        return { id, name: name || 'Archivo adjunto', href, label };
      }),
    hotel: seller && finance && hotel ? {
      id: ops!.sellerHotelId, status: hotel.status,
      name: seller, commissionMethod: ops?.commissionMethod || null,
      rateOrigin: rateOrigins?.hotel,
      commissionEditable: !!currency && reservation?.status !== 'cancelled',
      commissionParts: finance.commissionBreakdown,
      rates: hotel.rates,
      rules: ops?.commissions ?? null,
      commission: hotel.amount, retained: hotel.retained, collected: hotel.collected,
      paid: currency ? hotel.paid : null, received: currency ? hotel.received : null,
      compensatedPayable: hotel.compensatedPayable, compensatedReceivable: hotel.compensatedReceivable,
      payable: hotel.payable, receivable: hotel.receivable,
      paymentExcess: hotel.paymentExcess ?? null, receiptExcess: hotel.receiptExcess ?? null,
    } : null,
    passengerMovements: sortFinanceRecordsByCreation(payments).map((payment) => {
      const type = normalizeFinanceMovementType(payment);
      const method = String(payment.method ?? '').trim().toLowerCase();
      const state = String(payment.status ?? '').trim().toLowerCase();
      const collector = type === 'payment' || type === 'refund'
        ? (payment.collectedBy || (reservation && commissionPaymentMethod(method)) ? recordedPaymentCollector(ops?.sellerHotelId, payment) : null)
        : null;
      return {
        id: payment.id, title: passengerMovementLabels[type], type, method,
        status: payment.correctedBy ? 'Corregido' : state === 'voided' ? 'Anulado' : passengerPaymentStatuses[state] || 'Estado sin identificar',
        collector: collector === 'hotel' ? seller || 'Hotel' : collector === 'baft' ? 'BAFT' : null,
        accredited: !payment.correctedBy && isCashPayment(payment),
        amount: payment.amount, currency: currencyCode(payment.currency),
        occurredAt: payment.occurredAt, createdAt: payment.createdAt, recordedBy: payment.recordedBy,
        note: payment.message, reference: payment.reference || payment.mercadoPagoPaymentId,
        correctionReason: payment.correctionReason, correctsPaymentId: payment.correctsPaymentId,
        receiptUrl: receiptLink(payment.receiptUrl),
        editable: !!reservation && !archived && canCorrectPassengerMovement(payment),
      };
    }),
    movements: movements.map((entry) => {
      const reversal = reversals.get(entry.id);
      const related = entry.pairedReservationId;
      const counterparty = entry.kind === 'vendor_payment' ? entry.vendorName || reservation?.referredBy?.vendorName
        : entry.counterpartyId === ops?.sellerHotelId ? seller : knownProviderNames.get(entry.counterpartyId);
      return {
        id: entry.id, kind: entry.kind, vendorTerms: entry.vendorTerms,
        title: entry.kind === 'expense' ? 'Gasto asociado' : entry.kind === 'income' ? 'Ingreso asociado' : paymentEntryLabels[entry.kind] || 'Movimiento',
        counterparty: counterparty || partyNames.get(entry.counterpartyId) || null,
        amount: entry.amount, currency: currencyCode(entry.currency), method: entry.method,
        occurredAt: entry.occurredAt, createdAt: entry.createdAt, recordedBy: entry.recordedBy, note: entry.note, reference: entry.reference,
        receiptUrl: receiptLink(entry.receiptUrl),
        editable: !!reservation && !archived && !reversal && canCorrectLedgerMovement(entry),
        correction: !!entry.correctsMovementId,
        pairedReservationCode: related ? relatedCodes.get(related) || related : null,
        offsetSide: entry.offsetSide, reversalOf: entry.reversalOf,
        reversal: reversal ? { note: reversal.note, occurredAt: reversal.occurredAt, createdAt: reversal.createdAt,
          recordedBy: reversal.recordedBy, correction: corrected.has(entry.id) } : null,
      };
    }),
  };
}

export type FinanceReservationDetail = ReturnType<typeof buildFinanceReservationDetail>;
