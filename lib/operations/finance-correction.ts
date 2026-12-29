import { resolveAdminMovementDate } from '../admin/dates.ts';
import { normalizeFinanceMovementType } from '../sales/finance.ts';
import { commissionRuleForMethod, correctedPaymentCollector, recordedPaymentCollector, reservationFinancials, signedPayment } from './calculations.ts';
import { currencyCode } from './currency.ts';
import { canCorrectLedgerMovement, canCorrectPassengerMovement, type FinanceDetailPayment, type FinanceDetailReservation } from './finance-detail.ts';
import { effectiveLedger, hotelMovementLimit, liquidationVendor, providerPaymentsTotal } from './finance.ts';
import { moneyMethodLabels } from './payment-allocation.ts';
import type { FinancialCorrection } from './payment-schemas.ts';
import type { LedgerEntry } from './types';

type FinanceState = ReturnType<typeof reservationFinancials>;
type FinancialRecords = { reservation: FinanceDetailReservation; payments: FinanceDetailPayment[]; ledger: LedgerEntry[] };

function hotelOverages(finance: FinanceState) {
  return {
    paid: finance.hotelPaidInMoney + finance.hotelPayableOffset - finance.hotelCommission,
    received: finance.hotelReceivedInMoney + finance.hotelReceivableOffset + finance.hotelCommissionRetained - finance.collectedByHotel,
  };
}

function balances(records: FinancialRecords, finance: FinanceState, providerId?: string) {
  const { reservation, ledger } = records;
  const provider = providerId && finance.providers.find(({ providerId: id }) => id === providerId);
  return {
    passenger: finance.moneyComplete ? finance.sale.balance : null,
    hotelPayable: finance.hotelPaymentProvisional ? null : finance.hotelPayable,
    hotelReceivable: finance.hotelReceiptReview ? null : finance.hotelReceivable,
    commission: finance.commissionComplete ? finance.hotelCommission : null,
    provider: provider && provider.amount !== null && finance.moneyComplete
      ? Math.max(0, provider.amount - providerPaymentsTotal(effectiveLedger(ledger), reservation.id, provider.providerId, currencyCode(reservation.currency))) : null,
  };
}

export function planFinancialCorrection(records: FinancialRecords, input: FinancialCorrection, now: Date) {
  const { reservation, payments, ledger } = records;
  const { edit, reason, requestId } = input;
  const currency = currencyCode(reservation.currency);
  if (!currency) throw new Error('Revisá la moneda de la reserva antes de editar.');
  const beforeFinance = reservationFinancials(reservation, payments, ledger);
  const next = { ...records };
  let originalPayment: FinanceDetailPayment | undefined;
  let originalMovement: LedgerEntry | undefined;
  let paymentParts: FinanceDetailPayment[] = [];
  let movementParts: LedgerEntry[] = [];
  let reversal: LedgerEntry | undefined;
  let previousAmount: number | null;
  let newAmount: number | null;

  if (edit.kind === 'commission') {
    const ops = reservation.operations;
    if (!ops?.sellerHotelId || reservation.status === 'cancelled') throw new Error('Esta reserva no admite cambios en la comisión del hotel.');
    const hotelCommissionParts = edit.parts.map(({ method, share }) => {
      const applied = commissionRuleForMethod(ops.commissions ?? {}, method);
      if (!applied) throw new Error(`No hay una comisión vigente para ${moneyMethodLabels[method]}. Revisá la excursión o el hotel.`);
      if (applied.type !== 'percent' && currencyCode(applied.currency) !== currency) throw new Error('El importe fijo debe estar en la moneda de la reserva.');
      return { method, share, rule: applied };
    });
    next.reservation = { ...reservation, operations: {
      ...ops, hotelCommissionParts, hotelCommissionPartsSource: 'catalog',
    } };
    previousAmount = beforeFinance.commissionComplete ? beforeFinance.hotelCommission : null;
    newAmount = null;
  } else {
    newAmount = edit.parts.reduce((sum, part) => sum + part.amount, 0);
    if (edit.kind === 'passenger') {
      originalPayment = payments.find(({ id }) => id === edit.movementId);
      if (!originalPayment || !canCorrectPassengerMovement(originalPayment)) throw new Error('Este movimiento no admite correcciones manuales.');
      if (currencyCode(originalPayment.currency) !== currency) throw new Error('La moneda del movimiento debe coincidir con la reserva.');
      previousAmount = originalPayment.amount;
      const type = normalizeFinanceMovementType(originalPayment);
      const monetary = type === 'payment' || type === 'refund';
      if (!monetary && edit.parts.length > 1) throw new Error('Solo podés dividir cobros y reintegros entre medios.');
      const date = resolveAdminMovementDate(edit.occurredOn, now, originalPayment.occurredAt ?? originalPayment.createdAt);
      if ('error' in date) throw new Error(date.error);
      const seller = reservation.operations?.sellerHotelId;
      const original = originalPayment;
      paymentParts = edit.parts.map(({ method, amount }, index) => ({
        id: `manual_${requestId}_${index}`, reservationId: reservation.id, source: 'manual', amount,
        status: original.status, currency: original.currency, movementType: type, method: monetary ? method : original.method,
        occurredAt: date.date, createdAt: now, message: edit.note, reference: edit.reference || null,
        receiptUrl: edit.receiptUrl, correctsPaymentId: original.id, correctionReason: reason,
        ...(monetary ? { collectedBy: correctedPaymentCollector(seller, original, method), collectorConfirmed: true } : {}),
      }));
      next.payments = [...payments.filter(({ id }) => id !== original.id), ...paymentParts];
      if (monetary) {
        for (const collector of ['hotel', 'baft'] as const) {
          const received = (rows: FinanceDetailPayment[]) => rows.filter((payment) => !payment.correctedBy &&
            currencyCode(payment.currency) === currency && recordedPaymentCollector(seller, payment) === collector)
            .reduce((sum, payment) => sum + signedPayment(payment), 0);
          if (received(next.payments) < Math.min(0, received(payments))) {
            throw new Error('La corrección dejaría reintegros por encima de lo que recibió el hotel o BAFT.');
          }
        }
      }
    } else {
      originalMovement = effectiveLedger(ledger).find(({ id }) => id === edit.movementId);
      if (!originalMovement || !canCorrectLedgerMovement(originalMovement)) throw new Error('Este movimiento no admite correcciones manuales.');
      if (currencyCode(originalMovement.currency) !== currency) throw new Error('La moneda del movimiento debe coincidir con la reserva.');
      const original = originalMovement;
      if (original.kind === 'hotel_receipt' && edit.parts.some(({ method }) => method === 'card')) {
        throw new Error('La entrega del hotel a BAFT admite efectivo o transferencia.');
      }
      previousAmount = original.amount;
      const date = resolveAdminMovementDate(edit.occurredOn, now, original.occurredAt);
      if ('error' in date) throw new Error(date.error);
      const restored = ledger.filter(({ id }) => id !== original.id);
      const available = reservationFinancials(reservation, payments, restored);
      // A provider movement already exists; removing it for this calculation must not erase its evidence of service.
      const provider = available.providers.find(({ providerId }) => providerId === original.counterpartyId);
      const limit = original.kind === 'provider_payment'
        ? provider?.amount == null || !available.moneyComplete || available.providerCostIssue === 'reconciliation' ? null
          : provider.amount - providerPaymentsTotal(effectiveLedger(restored), reservation.id, original.counterpartyId, currency)
        : hotelMovementLimit(reservation, available, original.kind === 'hotel_receipt' ? 'hotel_receipt' : 'hotel_payment', original.counterpartyId, currency);
      if (limit === null || newAmount > Math.max(original.amount, limit)) throw new Error('El nuevo importe supera el saldo disponible o el saldo está por revisar.');
      const common = {
        reservationId: reservation.id, counterpartyId: original.counterpartyId,
        currency: original.currency, recordedBy: '', createdAt: now,
      };
      reversal = { ...common, id: `${requestId}_void`, kind: 'reversal', method: original.method, amount: original.amount,
        occurredAt: now.toISOString(), note: reason, receiptUrl: '', reversalOf: original.id };
      movementParts = edit.parts.map(({ method, amount }, index) => ({
        ...common, id: `${requestId}_${index}`, kind: original.kind, method, amount,
        occurredAt: date.date.toISOString(), note: edit.note, reference: edit.reference, receiptUrl: edit.receiptUrl,
        reversalOf: '', correctsMovementId: original.id,
      }));
      next.ledger = [...ledger, reversal, ...movementParts];
    }
  }

  const afterFinance = reservationFinancials(next.reservation, next.payments, next.ledger);
  if (edit.kind === 'commission') {
    if (!afterFinance.commissionComplete) throw new Error('Faltan datos para calcular la comisión con esta configuración.');
    newAmount = afterFinance.hotelCommission;
  }
  if (reservation.operations?.sellerHotelId && edit.kind !== 'ledger') {
    const before = hotelOverages(beforeFinance);
    const after = hotelOverages(afterFinance);
    if (after.paid > Math.max(0, before.paid) || after.received > Math.max(0, before.received)) {
      throw new Error('El cambio dejaría pagos o entregas por encima del saldo. Revisá primero los movimientos del hotel.');
    }
  }
  if (edit.kind === 'passenger' && reservation.referredBy) {
    const active = effectiveLedger(ledger);
    const before = liquidationVendor(reservation, beforeFinance, active);
    const after = liquidationVendor(reservation, afterFinance, active);
    if ((after?.paymentExcess ?? 0) > (before?.paymentExcess ?? 0)) {
      throw new Error('La corrección dejaría un pago excedente al vendedor. Revisá primero los pagos de su comisión.');
    }
  }
  const providerId = originalMovement?.kind === 'provider_payment' ? originalMovement.counterpartyId : undefined;
  return {
    next, originalPayment, originalMovement, paymentParts, movementParts, reversal,
    preview: {
      currency, previousAmount, newAmount, provider: !!providerId,
      before: balances(records, beforeFinance, providerId), after: balances(next, afterFinance, providerId),
      commission: edit.kind === 'commission' ? afterFinance.commissionBreakdown : [],
      distribution: edit.kind !== 'commission' ? {
        previousMethod: originalPayment?.method ?? originalMovement?.method ?? '',
        parts: edit.parts,
      } : null,
    },
  };
}

export type FinancialCorrectionPreview = ReturnType<typeof planFinancialCorrection>['preview'] & { expected: string };
