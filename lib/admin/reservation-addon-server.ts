import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { assertAddonRates, type AddonChoice } from '../operations/addon-rates.ts';
import type { BusinessReservation } from '../operations/calculations';
import { proposeAddonChange } from '../operations/addon-change.ts';
import { liveCommercialRates } from '../operations/commercial-rates.ts';
import { providerRatesRevision } from '../operations/reservation-provider.ts';
import { readCommercialCatalogs } from '../operations/server.ts';
import type { LedgerEntry, PaymentRecord } from '../operations/types';

export class AddonConflict extends Error {}

export async function validateAddonChange(db: Firestore, tx: Transaction, sale: BusinessReservation,
  extras: NonNullable<BusinessReservation['selectedExtras']>, index: number, removed: boolean,
  choice: AddonChoice | null | undefined, expected: string | undefined, payments: PaymentRecord[], expectedAddonRates?: string) {
  const [catalogFor, ledger] = await Promise.all([
    readCommercialCatalogs(db, tx, [sale, { ...sale, selectedExtras: extras }], choice ? [choice.providerId] : []),
    tx.get(db.collection('operationsLedger').where('reservationId', '==', sale.id)),
  ]);
  const entries = ledger.docs.map(doc => ({ ...doc.data(), id: doc.id, reservationId: sale.id })) as LedgerEntry[];
  const catalog = catalogFor(sale);
  const priced = liveCommercialRates(sale, entries, catalog);
  if (expected !== undefined && expected !== providerRatesRevision(priced.operations))
    throw new AddonConflict('Cambiaron los proveedores o las tarifas. Actualizá la venta y revisá los importes.');
  try {
    const { update, before, after, globalUses } = proposeAddonChange(priced, { extras, index, removed, choice, ...catalog }, payments, entries);
    assertAddonRates(update.operations.addonProviders, expectedAddonRates);
    return {
      update, globalUses,
      before: { providers: priced.operations?.addonProviders ?? [], cost: before.providerCost, result: before.result },
      after: { providers: update.operations.addonProviders, cost: after.providerCost, result: after.result },
    };
  } catch (error) {
    throw new AddonConflict(error instanceof Error ? error.message : 'Revisá los datos del servicio.');
  }
}
