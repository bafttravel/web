import { reservationExtraLineAmount } from '../reservas/extra-pricing.ts';
import { addonEditSource, importedPackageIds, MAX_RESERVATION_ADDONS, reindexAddonRates, selectedAddonRates, validateNewServices, type AddonCatalog, type AddonChoice, type AddonParty } from './addon-rates.ts';
import { reservationFinancials, type BusinessReservation } from './calculations.ts';
import { currencyCode } from './currency.ts';
import { effectiveLedger, providerPaymentsTotal } from './finance.ts';
import { EMPTY_RESERVATION_OPERATIONS, type LedgerEntry, type PaymentRecord, type ReservationOperations } from './types.ts';

type Change = {
  extras: NonNullable<BusinessReservation['selectedExtras']>;
  index: number;
  removed: boolean;
  choice?: AddonChoice | null;
  excursions: ReadonlyMap<string, AddonCatalog>;
  parties: ReadonlyMap<string, AddonParty>;
};

/** The input sale already has live rates. Keep every unaffected assignment even when indices move. */
export function proposeAddonChange(sale: BusinessReservation, change: Change, records: PaymentRecord[], ledger: LedgerEntry[]) {
  const { index, choice, removed, excursions, parties } = change;
  const extras = [...change.extras];
  if (extras.length > (sale.selectedExtras?.length ?? 0) && extras.filter(t => t.source !== 'seatLayout').length > MAX_RESERVATION_ADDONS)
    throw new Error(`Podés sumar hasta ${MAX_RESERVATION_ADDONS} adicionales por reserva.`);
  const packageId = sale.packageId || sale.experienceId;
  const globalUses = validateNewServices(extras, packageId, sale.currency ?? '', excursions, sale.selectedExtras?.length ?? 0);
  const operations: ReservationOperations = sale.operations ?? {
    ...EMPTY_RESERVATION_OPERATIONS, version: 1, sellerHotelName: '', pickupHotelName: '', commissions: null,
    providers: [], costsComplete: false,
  };
  const main = operations.providers.length === 1 && !operations.providers[0].needsReconciliation ? operations.providers[0] : undefined;
  const party = main && parties.get(main.providerId);
  const previous = reindexAddonRates(operations.addonProviders, removed ? index : undefined);
  const original = sale.selectedExtras?.[index];
  const old = operations.addonProviders?.find(t => t.index === index);
  const local = excursions.get(packageId ?? '')?.addonProviders;
  if (!removed && original && original.label !== extras[index].label) {
    extras[index] = { ...extras[index], source: addonEditSource(original, local, old) };
  }
  const choices = new Map<number, AddonChoice | null>();
  if (!removed && (choice !== undefined || !sale.selectedExtras?.[index])) choices.set(index, choice ?? null);
  const rates = selectedAddonRates(extras, packageId, main && { ...main, unavailable: party?.kind !== 'provider' || !party.active },
    local, excursions,
    { parties, choices, previous, validate: true });
  const total = (items: Change['extras']) => items.reduce((sum, item) => sum + Math.round(reservationExtraLineAmount(item, sale.people)), 0);
  const extrasTotalAmount = total(extras);
  const amountTotal = Math.max(0, sale.amountTotal + extrasTotalAmount - total(sale.selectedExtras ?? []));
  const updated = { ...operations, addonProviders: rates };
  const next = { ...sale, amountTotal, extrasTotalAmount, selectedExtras: extras, operations: updated };
  const before = reservationFinancials(sale, records, ledger);
  const after = reservationFinancials(next, records, ledger);
  const current = !removed ? rates.find(t => t.index === index) : undefined;
  const oldId = old?.providerId ?? main?.providerId;
  const newId = removed ? undefined : current?.providerId ?? main?.providerId;
  const payments = effectiveLedger(ledger).filter(e => e.kind === 'provider_payment' && e.reservationId === sale.id);
  if (oldId && sale.selectedExtras?.[index] && oldId !== newId && payments.some(e => e.counterpartyId === oldId)) {
    throw new Error(`Ya hay pagos a ${old?.name || main?.name || 'este proveedor'}. Conciliá los pagos antes de quitar o reasignar el servicio.`);
  }
  for (const id of new Set(payments.map(e => e.counterpartyId))) {
    const currency = currencyCode(sale.currency);
    const cost = after.providers.find(p => p.providerId === id)?.amount;
    const paid = providerPaymentsTotal(payments, sale.id, id, currency);
    if (payments.some(e => e.counterpartyId === id && currencyCode(e.currency) !== currency) ||
      cost == null || cost < paid && cost !== before.providers.find(p => p.providerId === id)?.amount) {
      throw new Error('El cambio deja pagos sin conciliar o supera el costo del proveedor. Revisá los movimientos en Pagos.');
    }
  }
  return {
    before, after, globalUses,
    update: { amountTotal, extrasTotalAmount, selectedExtras: extras, operations: updated, addonPackageIds: importedPackageIds(extras, packageId) },
  };
}
