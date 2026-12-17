import { createHash } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { reservationFinancials, type BusinessReservation, type VendorPayoutSnapshot } from './calculations.ts';
import { effectiveLedger, hotelMovementLimit, liquidationVendor, providerPaymentLimit } from './finance.ts';
import { currencyCode } from './currency.ts';
import type { HotelMoneyMovement } from './hotel-accounts';
import type { LedgerEntry, PaymentRecord } from './types';
import { appendAuditEvent } from '../admin/audit-server.ts';
import type { AuditActor } from '../admin/audit';
import type { PaymentPart } from './payment-allocation';
import { readCommercialCatalogs } from './server.ts';
import { liveCommercialRates } from './commercial-rates.ts';

type Batch = {
  requestId: string; kind: 'provider_payment' | 'vendor_payment' | HotelMoneyMovement; currency: string;
  method: string; note: string; occurredAt: string; receiptUrl: string;
  items: Array<{ counterpartyId: string; reservationId: string; amount: number; expectedBalance?: number; parts?: PaymentPart[] }>;
};

export class SettlementConflict extends Error {}

export async function recordSettlementBatch(db: Firestore, recordedBy: string, batch: Batch, fingerprint: object, actor?: AuditActor) {
  const { requestId, kind, items, currency, method, note, occurredAt, receiptUrl } = batch;
  const digest = createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
  const partyKind = kind === 'vendor_payment' ? 'vendor' : kind === 'provider_payment' ? 'provider' : 'hotel';
  const ledgerRef = db.collection('operationsLedger');
  const entryRef = (index: number, part = 0) => ledgerRef.doc(`${requestId}_${partyKind}_${index}${part ? `_${part}` : ''}`);
  const parties = partyKind === 'vendor' ? [] :
    [...new Set(items.map((item) => item.counterpartyId))].map((id) => db.collection('counterparties').doc(id));
  const reservations = [...new Set(items.map((item) => item.reservationId))].map((id) => db.collection('reservas').doc(id));

  await db.runTransaction(async (tx) => {
    const previous = await tx.get(entryRef(0));
    if (previous.exists) {
      if (previous.data()?.batchDigest !== digest) throw new SettlementConflict('El lote ya fue registrado con otros datos. Actualizá la lista.');
      return;
    }

    const documents = await tx.getAll(...reservations, ...parties);
    const snapshots = new Map(documents.map((document) => [document.ref.path, document]));
    const availableParties = new Map(parties.map((ref) => [ref.id, snapshots.get(ref.path)?.data()]));
    const storedReservations = new Map(reservations.map((ref) => {
      const snapshot = snapshots.get(ref.path);
      if (!snapshot?.exists) throw new SettlementConflict('Una de las reservas ya no está disponible. No se guardó el lote.');
      return [ref.id, { ...snapshot.data(), id: ref.id } as BusinessReservation];
    }));
    const catalogFor = await readCommercialCatalogs(db, tx, [...storedReservations.values()]);
    const byReservation = new Map<string, { reservation: BusinessReservation; finance: ReturnType<typeof reservationFinancials>; ledger: LedgerEntry[] }>();
    // Read in bounded groups so a large selection doesn't fan out all its queries at once.
    for (let start = 0; start < reservations.length; start += 20) {
      await Promise.all(reservations.slice(start, start + 20).map(async (ref) => {
        const stored = storedReservations.get(ref.id)!;
        const [movements, payments] = await Promise.all([
          tx.get(ledgerRef.where('reservationId', '==', ref.id)), tx.get(ref.collection('payments')),
        ]);
        const ledger = movements.docs.map((doc) => ({ ...doc.data(), id: doc.id })) as LedgerEntry[];
        const records = payments.docs.map((doc) => ({ ...doc.data(), id: doc.id, reservationId: ref.id })) as PaymentRecord[];
        const reservation = liveCommercialRates(stored, ledger, catalogFor(stored));
        byReservation.set(ref.id, { reservation, finance: reservationFinancials(reservation, records, ledger), ledger: effectiveLedger(ledger) });
      }));
    }

    const vendorUpdates = new Map<string, Record<string, unknown>>();
    const vendorTerms = new Map<string, VendorPayoutSnapshot>();
    for (const item of items) {
      const { reservation, finance, ledger } = byReservation.get(item.reservationId)!;
      const party = availableParties.get(item.counterpartyId);
      const name = kind === 'vendor_payment' ? reservation.referredBy?.vendorName : party?.name;
      const context = `${reservation.reservationCode || 'Reserva sin código'} · ${name || 'Contraparte no disponible'}`;
      try {
        if (kind === 'vendor_payment') {
          const vendor = liquidationVendor(reservation, finance, ledger);
          if (!vendor || vendor.id !== item.counterpartyId || !catalogFor(reservation).vendorBonuses.has(vendor.id)) {
            throw new Error('El vendedor referido ya no está disponible');
          }
          if (currencyCode(reservation.currency) !== currency || vendor.currency !== currency) throw new Error('Revisá la moneda de la comisión');
          if (reservation.referredBy?.payoutStatus !== 'accrued' || vendor.payable === null || vendor.bonusAmount === null ||
            vendor.baseCommission === null || !finance.moneyComplete) throw new Error('La comisión no está habilitada para pagar');
          if (vendor.payable !== item.expectedBalance || item.amount > vendor.payable) throw new Error('El saldo cambió');
          const terms: VendorPayoutSnapshot = { baseCommission: vendor.baseCommission, grossProfit: vendor.bonusBase,
            ...(vendor.rate && { commissionType: vendor.rate.type === 'percent' ? 'percent' : 'fixed', commissionValue: vendor.rate.value }),
            bonusPercent: vendor.bonusPercent, bonusAmount: vendor.bonusAmount };
          vendorTerms.set(reservation.id, terms);
          vendorUpdates.set(reservation.id, {
            'referredBy.paidAmount': (vendor.paid ?? 0) + item.amount,
            ...(item.amount === vendor.payable && {
              'referredBy.payoutStatus': 'paid', 'referredBy.payoutAt': new Date(occurredAt), 'referredBy.payoutSnapshot': terms,
            }),
          });
          continue;
        }
        if (party?.kind !== partyKind) throw new Error(partyKind === 'hotel' ? 'El hotel ya no está disponible' : 'El proveedor ya no está disponible');
        const balance = kind === 'provider_payment'
          ? providerPaymentLimit(reservation, finance, ledger, item.counterpartyId, currency)
          : hotelMovementLimit(reservation, finance, kind, item.counterpartyId, currency);
        // Older provider batches always settled the entire outstanding balance.
        const expected = item.expectedBalance ?? (kind === 'provider_payment' ? item.amount : undefined);
        if (balance !== expected || item.amount > balance) throw new Error('El saldo cambió');
      } catch (error) {
        throw new SettlementConflict(`${context}: ${error instanceof Error ? error.message : 'no se pudo validar el saldo'}. No se guardó el lote.`);
      }
    }

    for (const [index, { reservationId, counterpartyId, amount, parts }] of items.entries()) {
      const terms = vendorTerms.get(reservationId);
      for (const [i, payment] of (parts ?? [{ amount, method }]).entries()) {
        tx.create(entryRef(index, i), {
          reservationId, counterpartyId, amount: payment.amount, kind, currency, method: payment.method, note, occurredAt, receiptUrl,
          ...(terms && { vendorTerms: terms, vendorName: byReservation.get(reservationId)!.reservation.referredBy?.vendorName || '' }),
          reversalOf: '', pairedReservationId: '', batchId: requestId, ...(index === 0 && i === 0 ? { batchDigest: digest } : {}),
          recordedBy, createdAt: FieldValue.serverTimestamp(),
        });
      }
      if (actor) appendAuditEvent(db, tx, actor, {
        module: 'payments', action: 'payment', recordId: entryRef(index).id,
        label: byReservation.get(reservationId)?.reservation.reservationCode || reservationId,
        after: { reservationId, counterpartyId, amount, kind, currency, method: parts ? 'Combinado' : method, parts, occurredAt, batchId: requestId, ...(terms && { vendorTerms: terms }) },
      });
    }
    // Both individual and batch payments update the parent, so concurrent writes revalidate balances.
    for (const ref of reservations) {
      tx.update(ref, { financeVersion: FieldValue.increment(1), ...vendorUpdates.get(ref.id) });
    }
  });
}
