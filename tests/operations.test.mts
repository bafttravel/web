import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { validateAddonChange } from '../lib/admin/reservation-addon-server.ts';
import { readOperationsData } from '../lib/operations/server.ts';
import { SessionResource } from '../lib/admin/session-resource.ts';

test('caché del admin: comparte solicitudes, separa sesiones y descarta respuestas anteriores a una escritura', async () => {
  const cache = new SessionResource<number>(10_000);
  const user = {}, other = {};
  let calls = 0;
  let finish!: (result: number) => void;
  const request = () => { calls++; return new Promise<number>(resolve => { finish = resolve; }); };
  const pending = cache.read(user, request);
  assert.equal(cache.read(user, request), pending);
  assert.equal(calls, 1);
  cache.clear();
  await cache.read(user, async () => 2);
  finish(1);
  await pending;
  assert.equal(await cache.read(user, request), 2);
  assert.equal(cache.peek(other), undefined);
  assert.equal(cache.peek(null), undefined);
  assert.equal(await cache.read(other, async () => 3), 3);
  assert.equal(cache.peek(user), undefined);
  await assert.rejects(cache.read(other, async () => { throw new Error('offline'); }, true));
  assert.equal(await cache.read(other, async () => 4), 4);
});

test('Pagos: pagina los movimientos en grupo sin consultar cada reserva y excluye pagos ajenos y huérfanos', async () => {
  const reads: string[] = [];
  const reservations = Array.from({ length: 1000 }, (_, index) => ({ id: `r${index}`, data: () => ({}) }));
  const movement = (id: string, path: string, parent: string) => ({
    id, data: () => ({ reservationId: 'incorrecto', amount: 200 }),
    ref: { parent: { parent: { id: parent, parent: { path } } } },
  });
  const payments = [...Array.from({ length: 401 }, (_, i) => movement(`p${i}`, 'reservas', `r${i}`)),
    movement('foreign', 'orders', 'r1'), movement('deleted', 'reservas', 'deleted')];
  function query(path: string) {
    const docs: unknown[] = path === 'reservas' ? reservations : path === 'payments' ? payments : [];
    let start = 0;
    return {
      select() { return this; }, orderBy() { return this; },
      startAfter(cursor: unknown) { start = docs.indexOf(cursor) + 1; return this; },
      limit(size: number) { return { get: async () => {
        reads.push(path);
        const batch = docs.slice(start, start + size);
        return { docs: batch, size: batch.length };
      } }; },
    };
  }
  const data = await readOperationsData({ collection: query, collectionGroup: query } as unknown as Firestore);
  assert.equal(reads.filter(path => path === 'payments').length, 2);
  assert.equal(data.reservations.length, 1000);
  assert.equal(data.payments.length, 401);
  assert.equal(data.payments[400].reservationId, 'r400');
});
import { ageAt, collectorForPayment, dateKey, reservationFinancials, ruleAmount, signedPayment, type BusinessReservation } from '../lib/operations/calculations.ts';
import { buildReport, type ReportData, type ReportFilters } from '../lib/operations/reports.ts';
import { buildBaftravelLiquidation, buildFinancialDashboard, effectiveLedger, filterHotelBalanceObligations, matchesLiquidationFilters, providerPaymentLimit, sortFinanceRecordsByCreation, summarizeBaftravelLiquidation, validateReservationProviderRate } from '../lib/operations/finance.ts';
import { buildFinanceReservationDetail, type FinanceDetailPayment } from '../lib/operations/finance-detail.ts';
import { planFinancialCorrection } from '../lib/operations/finance-correction.ts';
import { allocatePayment, distributeSettlement } from '../lib/operations/payment-allocation.ts';
import { baftravelLiquidationWorkbook, excelWorkbook, financeTemplateWorkbook, hotelAccountsWorkbook, providerPaymentsWorkbook } from '../lib/operations/excel.ts';
import { buildHotelAccounts, hotelAccountMatchesFilter, hotelAccountTotals, hotelReservationsWithoutCurrency, parseHotelSettlementAmount } from '../lib/operations/hotel-accounts.ts';
import { createPaymentSearch } from '../lib/admin/payment-search.ts';
import { paymentMoneyFormatter } from '../lib/admin/payments.ts';
import { buildProviderPaymentRows, groupProviderPayments, providerPaymentRowVisible, providerPaymentTotals } from '../lib/operations/provider-payments.ts';
import { hotelPaymentBatchSchema, providerPaymentBatchSchema, vendorPaymentBatchSchema, type FinancialCorrection } from '../lib/operations/payment-schemas.ts';
import { recordSettlementBatch } from '../lib/operations/settlement-batch-server.ts';
import { commissionRuleSchema, packageOperationsSchema, reservationOperationsSchema, reservationProviderRateSchema } from '../lib/operations/schemas.ts';
import { providerRatesRevision } from '../lib/operations/reservation-provider.ts';
import { addonChoiceSchema } from '../lib/operations/schemas.ts';
import { proposeAddonChange } from '../lib/operations/addon-change.ts';
import { addonRatesRevision, globalOfferForSale, importedPackageIds, promoteManualService, reservationCatalogEntries, selectedAddonRates, serviceIdentity, validateNewServices } from '../lib/operations/addon-rates.ts';
import { applyGlobalLink, assignmentRevision, conversionRevision, globalAddonSchema, globalCatalog, globalSourceId, type AddonLink, type ArchivedAddon, type DeletedGlobal, type GlobalAddon, type LinkableAddon } from '../lib/operations/global-addons.ts';
import { addonHistory } from '../lib/operations/addon-history.ts';
import { saveGlobalService, saveGlobalSchema, saveLocalSchema, saveLocalService } from '../lib/admin/global-addons-server.ts';
import { changeAddons, lifecycleSchema, trashItems } from '../lib/admin/addon-lifecycle.ts';
import { readAddonConfigs } from '../lib/operations/server.ts';
import { EMPTY_RESERVATION_OPERATIONS, type Counterparty, type LedgerEntry, type PaymentRecord } from '../lib/operations/types.ts';
import ExcelJS from 'exceljs';
import { paymentMethodLabel } from '../lib/operations/labels.ts';
import { currencyCode, currencyWarning, moneyLabel, moneyTotalsLabel } from '../lib/operations/currency.ts';
import { liveCommercialRates, type CommercialCatalog } from '../lib/operations/commercial-rates.ts';
import { commercialImpact, commercialUpdateForSource } from '../lib/operations/commercial-sync-server.ts';
import { planSellerCorrection } from '../lib/operations/seller-correction.ts';
import { paymentClientData, paymentCurrencyData, paymentScope, paymentStates } from '../lib/operations/payment-list.ts';
import { paymentTable } from '../lib/operations/payment-table.ts';
import { paymentWorkbook } from '../lib/operations/excel.ts';
import { providerRuleForCurrency } from '../lib/operations/provider-terms.ts';
import { distributeSale } from '../lib/operations/addon-costs.ts';

const r = (): BusinessReservation => ({ id: 'r1', packageId: 'p1', packageTitle: 'Glaciares', date: '2026-11-05', createdAt: '2026-11-01', people: 2, amountTotal: 100000, baseSubtotalAmount: 100000, currency: 'ars', status: 'reserved', customerName: 'Ana Pérez', customerEmail: 'ana@example.test', customerCountry: 'Argentina', customerBirthDate: '1990-11-06', passengerDetails: [{ firstName: 'Juan', lastName: 'Pérez', nationality: 'Chile', birthDate: '2010-01-01' }], operations: { ...EMPTY_RESERVATION_OPERATIONS, sellerHotelId: 'h1', commissionMethod: 'cash', sellerHotelName: 'Hotel 1', pickupHotelName: '', version: 1, commissions: { cash: { type: 'percent', value: 10, currency: 'ARS' }, bank: { type: 'percent', value: 20, currency: 'ARS' } }, providers: [{ providerId: 's1', name: 'Guía', rule: { type: 'per_person', value: 100, currency: 'ARS' } }], costsComplete: true } });
const p = (amount: number, method = 'cash', extra: Partial<PaymentRecord> = {}): PaymentRecord => ({ id: crypto.randomUUID(), reservationId: 'r1', amount, currency: 'ars', method, status: 'paid', createdAt: '2026-11-02', ...extra });
const e = (kind: LedgerEntry['kind'], amount: number, extra: Partial<LedgerEntry> = {}): LedgerEntry => ({ id: crypto.randomUUID(), kind, reservationId: 'r1', counterpartyId: kind === 'provider_payment' ? 's1' : 'h1', amount, currency: 'ARS', method: 'transfer', note: 'Prueba', occurredAt: '2026-11-03T12:00:00-03:00', recordedBy: 'admin@example.test', receiptUrl: '', reversalOf: '', ...extra });
const filters = (): ReportFilters => ({ from: '2026-11-01', to: '2026-11-30', dateBy: 'sale', currency: 'ARS', packageId: '', nationality: '', age: '', vendorId: '', hotelId: '', providerId: '', method: '', status: '', channel: '' });
const data = (): ReportData => ({ reservations: [r()], payments: [p(100000)], ledger: [], counterparties: [], packages: [{ id: 'p1', titulo: 'Glaciares' }, { id: 'p2', titulo: 'Sin ventas', visible: true }] });

function commercialCatalog(): CommercialCatalog {
  const contact = { active: true, address: '', taxId: '', email: '', phone: '', contact: '', notes: '' };
  const hotel: Counterparty = { ...contact, id: 'h1', kind: 'hotel', name: 'Hotel 1', commissions: { cash: { type: 'percent', value: 15, currency: 'ARS' } } };
  const provider: Counterparty = { ...contact, id: 's1', kind: 'provider', name: 'Guía', commissions: {} };
  return {
    parties: new Map([[hotel.id, hotel], [provider.id, provider]]),
    excursion: { hotels: [{ hotelId: hotel.id, cash: { type: 'percent', value: 12, currency: 'ARS' } }],
      providers: [{ providerId: provider.id, rule: { type: 'per_person', value: 80, currency: 'ARS' } }], costsComplete: true },
  };
}

test('provider terms resolve the general rate, scoped percentages and independent fixed amounts without currency conversion', () => {
  const catalog = commercialCatalog();
  const rule = { type: 'percent', value: 18, currency: 'ARS' } as const;
  const terms = { providerId: 's1', rule, overrides: [
    { rule: { ...rule, value: 20 }, currencies: ['ARS'] },
    { rule: { ...rule, value: 15 }, currencies: ['USD'] },
  ] };
  const parse = (provider: unknown) => packageOperationsSchema.safeParse({ hotels: [], providers: [provider] });
  const parsed = parse(terms);
  assert.ok(parsed.success);
  catalog.excursion!.providers = parsed.data.providers;
  for (const [currency, expected] of [['ars', 20000], ['USD', 15000], ['BRL', 18000], ['EUR', 18000]] as const) {
    const original = { ...r(), currency, extrasTotalAmount: 20000, baseSubtotalAmount: 80000 };
    const ledger = [e('provider_payment', 10000, { currency: currency === 'ars' ? 'ARS' : currency })];
    const sale = liveCommercialRates(original, ledger, catalog);
    const finance = reservationFinancials(sale, [p(100000, 'cash', { currency })], ledger);
    assert.equal(finance.providers[0].commission, expected);
    assert.equal(finance.providerCost, 100000 - expected);
    assert.equal(ledger[0].amount, 10000);
    assert.equal(original.operations!.providers[0].rule!.type, 'per_person');
  }
  const limited = { providerId: 's1', rule, currencies: ['USD', 'BRL'] as ('USD' | 'BRL')[],
    overrides: [{ rule: { type: 'per_booking' as const, value: 25, currency: 'EUR' as const } }] };
  assert.ok(parse(limited).success);
  assert.equal(providerRuleForCurrency(limited, 'ARS'), null);
  assert.equal(providerRuleForCurrency(limited, 'USD')?.value, 18);
  assert.equal(providerRuleForCurrency(limited, 'EUR')?.value, 25);
  assert.equal(providerRuleForCurrency({ providerId: 's1', rule }, 'USD')?.value, 18);
  assert.equal(providerRuleForCurrency(commercialCatalog().excursion!.providers[0], 'USD'), null);
  assert.equal(parse({ ...terms, currencies: ['ARS'] }).success, false);
  assert.equal(parse({ ...terms, overrides: [{ rule }] }).success, false);
  assert.equal(parse({ ...terms, currencies: [] }).success, false);
  assert.equal(parse({ ...limited, overrides: [{ ...limited.overrides[0], currencies: ['EUR'] }] }).success, false);
  assert.equal(parse({ ...limited, overrides: [{ rule, currencies: ['USD'] }] }).success, false);
});

test('one payment dataset keeps party groups, filters and numeric Excel amounts separate by currency', async () => {
  const fixture = data();
  fixture.counterparties = [...commercialCatalog().parties.values()];
  fixture.reservations = ['ARS', 'USD'].map((currency, i) => {
    const row = r();
    row.operations!.serviceExecuted = true;
    row.operations!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
    return { ...row, id: currency, currency, reservationCode: `RES-${currency}`, amountTotal: 100000 + i * 50000, baseSubtotalAmount: 100000 + i * 50000 };
  });
  fixture.payments = fixture.reservations.map(row => p(row.amountTotal!, 'cash', { currency: row.currency, reservationId: row.id }));
  fixture.ledger = [e('provider_payment', 80000, { reservationId: 'ARS' })];
  const buckets = ['ARS', 'USD'].map(code => paymentCurrencyData(fixture, code));
  const filters = { view: 'proveedores' as const, party: '', vendor: '', query: '', excursion: '', from: '', to: '', grouped: true };
  const scopes = buckets.map(bucket => paymentScope(paymentClientData(bucket), filters));
  assert.deepEqual(scopes.map(scope => scope.visible('all').groups![0].payable), [0, 120000]);
  assert.deepEqual(paymentStates('proveedores', scopes).map(({ id, count }) => [id, count]), [['all', 2], ['ready', 1], ['settled', 1], ['paid', 1]]);
  const matching = buckets.map(bucket => paymentScope(bucket, { ...filters, query: 'USD' }));
  assert.deepEqual(paymentStates('proveedores', matching).map(({ id }) => id), ['all', 'ready']);
  assert.ok(!('email' in paymentClientData(buckets[0]).baftravelLiquidation.reservations[0]));
  for (const view of ['proveedores', 'cuentas-hoteles', 'liquidaciones'] as const) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await paymentWorkbook(buckets, { ...filters, view }, 'all', 'Todas', true));
    for (const [i, currency] of ['ARS', 'USD'].entries()) {
      const sheets = book.worksheets.filter(sheet => sheet.name.startsWith(currency));
      const text = JSON.stringify(sheets.map(sheet => sheet.getSheetValues()));
      assert.ok(text.includes(`RES-${currency}`) && !text.includes(i ? 'RES-ARS' : 'RES-USD'));
      assert.ok(text.includes(i ? '1500' : '1000'));
    }
  }
});

test('one payment table sorts all currencies, keeps unknown values last and resolves actions to the right account', () => {
  const fixture = data();
  const codes = ['ARS', 'USD', 'BRL', 'EUR'];
  fixture.counterparties = [...commercialCatalog().parties.values()];
  fixture.reservations = codes.map((currency, index) => {
    const row = r();
    row.operations!.serviceExecuted = true;
    row.operations!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
    const amountTotal = [100000, 500, 25000, 12000][index];
    return { ...row, currency, id: currency, reservationCode: `RES-${[20, 3, 4, 11][index]}`, amountTotal, baseSubtotalAmount: amountTotal,
      createdAt: `2026-11-0${index + 1}`, date: ['2026-12-01', 'sin-fecha', '2026-11-02', '2026-11-30'][index] };
  });
  fixture.payments = fixture.reservations.map(row => p(row.amountTotal!, 'cash', { currency: row.currency, reservationId: row.id }));
  const books = (view: 'proveedores' | 'cuentas-hoteles' | 'liquidaciones') => codes.map(code => {
    const scope = paymentScope(paymentClientData(paymentCurrencyData(fixture, code)), {
      view, party: '', vendor: '', query: '', excursion: '', from: '', to: '', grouped: view !== 'liquidaciones',
    });
    return { ...scope.visible('all'), code, scope, format: paymentMoneyFormatter(code, true) };
  });
  const providers = books('proveedores');
  assert.deepEqual(paymentTable(providers, 'default', true).providers.map(row => row.book.code), ['EUR', 'BRL', 'USD', 'ARS']);
  const groups = paymentTable(providers, 'amounts:asc', true).groups!;
  assert.deepEqual(groups.map(group => group.book.code), ['USD', 'EUR', 'BRL', 'ARS']);
  for (const group of groups) {
    assert.equal(group.items.length, 1);
    assert.equal(group.items[0].reservationId, group.book.scope.data.currency);
    assert.ok(group.book.format(group.netSale!).includes(group.book.code));
  }
  const hotels = books('cuentas-hoteles');
  assert.deepEqual(paymentTable(hotels, 'date:asc', true).hotels.map(row => row.book.code), ['BRL', 'EUR', 'ARS', 'USD']);
  assert.deepEqual(paymentTable(hotels, 'date:desc', true).hotels.map(row => row.book.code), ['ARS', 'EUR', 'BRL', 'USD']);
  const sales = books('liquidaciones');
  assert.deepEqual(paymentTable(sales, 'reservation:asc', false).liquidations.map(row => row.book.code), ['USD', 'BRL', 'EUR', 'ARS']);
  assert.deepEqual(paymentTable(sales, 'sale:desc', false).liquidations.map(row => row.book.code), ['ARS', 'BRL', 'EUR', 'USD']);
});

test('correcting a BAFT sale keeps a deposit at BAFT unless the admin confirms the hotel received it', () => {
  const reservation = r();
  const hotel = reservation.operations!;
  const direct = { ...reservation, operations: { ...hotel, sellerHotelId: '', sellerHotelName: '', commissions: null } };
  const cash = p(40000, 'cash', { id: 'deposit', collectedBy: 'baft' });
  const bank = p(60000, 'transfer', { id: 'bank' });
  const ledger = [e('provider_payment', 15000)];
  const kept = planSellerCorrection(direct, hotel, [cash, bank], ledger, []);
  assert.deepEqual(kept.changes, [{ id: cash.id, before: 'baft', after: 'baft' }]);
  assert.deepEqual(kept.preview.after, { commission: 10000, payable: 10000, receivable: 0 });
  const records = [{ ...cash, collectedBy: kept.changes[0].after, collectorConfirmed: true }, bank];
  const dashboard = buildFinancialDashboard({ ...data(), reservations: [reservation], payments: records, ledger }, 'ARS');
  assert.equal(dashboard.totals.receivable, 0);
  assert.equal(dashboard.totals.payable, 10000);
  assert.ok(dashboard.cash.some((entry) => entry.id === cash.id && entry.amount === 40000));
  assert.equal(buildFinanceReservationDetail({ reservation, payments: records, ledger }).passengerMovements.find(({ id }) => id === cash.id)?.collector, 'BAFT');
  const receivedByHotel = planSellerCorrection(direct, hotel, [cash, bank], ledger, [{ id: cash.id, collector: 'hotel' }]);
  assert.deepEqual(receivedByHotel.preview.after, { commission: 10000, payable: 0, receivable: 30000 });
  assert.equal(cash.collectedBy, 'baft');
});

test('seller correction distinguishes active hotel settlements and verifies the collector of existing refunds', () => {
  const reservation = r();
  const operations = reservation.operations!;
  const next = { ...operations, sellerHotelId: 'another-hotel', sellerHotelName: 'Hotel 2' };
  const cash = p(10000, 'cash', { id: 'payment' });
  const refund = p(5000, 'cash', { id: 'refund', movementType: 'refund' });
  const hotelPayment = e('hotel_payment', 1000);
  assert.throws(() => planSellerCorrection(reservation, next, [cash], [hotelPayment], []), /vigente con un hotel/);
  const reversed = e('reversal', 1000, { reversalOf: hotelPayment.id });
  assert.equal(planSellerCorrection(reservation, next, [cash], [hotelPayment, reversed], []).preview.after, null);
  const mismatch = planSellerCorrection(reservation, next, [cash, refund], [], [
    { id: cash.id, collector: 'baft' }, { id: refund.id, collector: 'hotel' },
  ]);
  assert.match(mismatch.preview.issue!, /reintegro/);
  const sameReceiver = planSellerCorrection(reservation, next, [cash, refund], [], [
    { id: cash.id, collector: 'baft' }, { id: refund.id, collector: 'baft' },
  ]);
  assert.equal(sameReceiver.preview.issue, null);
});

test('hotel and excursion rates stay live after settlement', () => {
  const reservation = r();
  const catalog = commercialCatalog();
  const passenger = [p(100000, 'transfer')];
  const open = reservationFinancials(liveCommercialRates(reservation, [], catalog), passenger);
  assert.equal(open.hotelCommission, 12000);
  assert.equal(open.providers[0].commission, 16000);
  assert.equal(open.providers[0].amount, 84000);
  catalog.excursion!.hotels = [];
  assert.equal(reservationFinancials(liveCommercialRates(reservation, [], catalog), passenger).hotelCommission, 15000);

  const ledger = [e('hotel_payment', 3000)];
  const updated = reservationFinancials(liveCommercialRates(reservation, ledger, catalog), passenger, ledger);
  assert.equal(updated.hotelPayable, 12000);
  assert.equal(updated.providers[0].amount, 84000);
});

test('historical recalculation supplies missing rules and preserves recorded payments, offsets and excesses', () => {
  const reservation = r();
  reservation.operations!.commissions = null;
  reservation.operations!.providers[0].rule = undefined as never;
  const passenger = [p(100000, 'transfer')];
  const ledger = [e('hotel_payment', 14000), e('offset', 1000, { offsetSide: 'payable' }), e('provider_payment', 9000)];
  const originalMovements = structuredClone(ledger);
  const catalog = commercialCatalog();
  const updated = liveCommercialRates(reservation, ledger, catalog);
  const impact = commercialImpact(updated, passenger, ledger, new Map());
  assert.equal(impact.comisiónHotel, 12000);
  assert.equal(impact.excedentePagoHotel, 3000);
  assert.equal(impact.pendienteProveedor, 75000);
  const report = { ...data(), reservations: [updated], payments: passenger, ledger, counterparties: [...catalog.parties.values()] };
  const dashboard = buildFinancialDashboard(report, 'ARS');
  assert.equal(dashboard.obligations[0].paymentExcess, 3000);
  assert.equal(dashboard.obligations[1].payable, 75000);
  assert.equal(buildHotelAccounts(report.counterparties, dashboard.obligations)[0].status, 'review');
  assert.equal(buildBaftravelLiquidation(report, 'ARS').reservations[0].hotel?.paymentExcess, 3000);
  assert.equal(buildFinanceReservationDetail({ reservation: updated, payments: passenger, ledger }).hotel?.paymentExcess, 3000);
  assert.deepEqual(ledger, originalMovements);
  assert.deepEqual(liveCommercialRates(updated, ledger, catalog), updated);
});

test('catalog replaces manual rates and names, preserving shares, pickup instructions and paid recipients', () => {
  const reservation = r();
  reservation.operations!.hotelCommissionParts = [{ method: 'cash', share: 10000, rule: { type: 'percent', value: 7, currency: 'ARS' } }];
  reservation.operations!.providers[0].rateSource = 'manual';
  const catalog = commercialCatalog();
  catalog.parties.get('h1')!.name = 'Hotel nuevo';
  catalog.parties.get('s1')!.name = 'Guía actualizado';
  reservation.operations!.pickupHotelId = 'h1';
  reservation.operations!.pickupAddress = 'Entrada lateral';
  const replacement = liveCommercialRates(reservation, [e('hotel_payment', 500)], catalog);
  assert.equal(replacement.operations?.hotelCommissionParts?.[0].rule?.value, 12);
  assert.equal(replacement.operations?.providers[0].rateSource, 'catalog');
  assert.equal(replacement.operations?.providers[0].name, 'Guía actualizado');
  assert.equal(replacement.operations?.sellerHotelName, 'Hotel nuevo');
  assert.equal(replacement.operations?.pickupHotelName, 'Hotel nuevo');
  assert.equal(replacement.operations?.pickupAddress, 'Entrada lateral');
  const foreignPayment = e('provider_payment', 1000, { currency: 'USD' });
  const incompatible = liveCommercialRates(reservation, [foreignPayment], catalog);
  assert.equal(reservationFinancials(incompatible, [], [foreignPayment]).providerCostIssue, 'reconciliation');
  catalog.excursion!.hotels = [];
  catalog.parties.get('h1')!.commissions = {};
  const incomplete = liveCommercialRates(replacement, [], catalog);
  assert.equal(incomplete.operations?.hotelCommissionParts?.[0].rule, null);
  assert.equal(reservationFinancials(incomplete, []).commissionComplete, false);
});

test('overlapping hotel and provider jobs only attribute the corresponding directory changes to each admin', () => {
  const catalog = commercialCatalog();
  const saved = liveCommercialRates(r(), [], catalog);
  catalog.parties.get('h1')!.name = 'Otro nombre de hotel';
  catalog.parties.get('s1')!.name = 'Otro nombre de proveedor';
  catalog.excursion!.hotels = [];
  const live = liveCommercialRates(saved, [], catalog);
  const hotel = { source: 'hotel', sourceId: 'h1' } as const;
  const provider = { source: 'provider', sourceId: 's1' } as const;
  const a = commercialUpdateForSource(hotel, saved, live);
  const b = commercialUpdateForSource(provider, saved, live);
  assert.deepEqual(a.operations?.providers, saved.operations?.providers);
  assert.deepEqual(b.operations?.commissions, saved.operations?.commissions);
  assert.equal(b.operations?.sellerHotelName, saved.operations?.sellerHotelName);
  assert.deepEqual(commercialUpdateForSource(provider, a, live), live);
  assert.deepEqual(commercialUpdateForSource(hotel, b, live), live);
});

test('a unique replacement applies to old sales unless a real payment needs reconciliation', () => {
  const reservation = r();
  const catalog = commercialCatalog();
  catalog.excursion!.providers[0].providerId = 's2';
  catalog.parties = new Map([...catalog.parties, ['s2', { ...catalog.parties.get('s1')!, id: 's2', name: 'Guía nuevo' }]]);
  const paid = e('provider_payment', 40000);
  const disputed = liveCommercialRates(reservation, [paid], catalog);
  assert.equal(disputed.operations?.providers[0].providerId, 's1');
  assert.equal(disputed.operations?.providers[0].rule, null);
  const finance = reservationFinancials(disputed, [], [paid]);
  assert.throws(() => providerPaymentLimit(disputed, finance, [paid], 's1', 'ARS'), /Conciliá/);
  assert.deepEqual(liveCommercialRates(disputed, [paid], catalog), disputed);
  const reversed = e('reversal', 40000, { reversalOf: paid.id });
  for (const row of [reservation, { ...reservation, operations: undefined }, { ...reservation, status: 'cancelled' }]) {
    const current = liveCommercialRates(row, [paid, reversed], catalog);
    assert.equal(current.operations?.providers[0].providerId, 's2');
    assert.equal(current.operations?.providers[0].name, 'Guía nuevo');
  }
  catalog.excursion!.providers = [];
  assert.deepEqual(liveCommercialRates(reservation, [], catalog).operations?.providers, []);
  assert.equal(liveCommercialRates(reservation, [], { parties: catalog.parties }).operations?.providers[0].rule, null);
});

test('recalcular proveedores invierte una tarifa idéntica una sola vez y muestra excedentes sin modificar los pagos', () => {
  const reservation = r();
  const catalog = commercialCatalog();
  const provider = reservation.operations!.providers[0];
  provider.rule = { type: 'percent', value: 20, currency: 'ARS' };
  catalog.excursion!.providers[0].rule = provider.rule;
  const ledger = [e('provider_payment', 90000)];
  const original = structuredClone(ledger);
  const updated = liveCommercialRates(reservation, ledger, catalog);
  const impact = (row: BusinessReservation) => commercialImpact(row, [], ledger, new Map());
  assert.equal(impact(reservation).costoProveedor, 20000);
  assert.equal(impact(updated).comisiónBAFT, 20000);
  assert.equal(impact(updated).costoProveedor, 80000);
  assert.equal(impact(updated).excedenteProveedor, 10000);
  assert.notEqual(providerRatesRevision(updated.operations), providerRatesRevision(reservation.operations));
  assert.deepEqual(liveCommercialRates(updated, ledger, catalog), updated);
  assert.deepEqual(ledger, original);
  catalog.excursion!.providers[0].rule = { ...provider.rule, value: 15 };
  const next = liveCommercialRates(updated, ledger, catalog);
  assert.equal(impact(next).costoProveedor, 85000);
  assert.equal(impact(next).excedenteProveedor, 5000);
});

test('BAFT retiene la comisión de la venta neta y el proveedor recibe el resto, sin duplicar centavos', () => {
  const reservation = r();
  const ops = reservation.operations!;
  ops.sellerHotelId = '';
  ops.commissions = null;
  ops.serviceExecuted = true;
  const provider = ops.providers[0];
  provider.rule = { type: 'percent', value: 20, currency: 'ARS' };
  const split = () => reservationFinancials(reservation, []);
  assert.equal(split().margin, 20000);
  assert.equal(split().providerCost, 80000);
  assert.equal(providerPaymentLimit(reservation, split(), [e('provider_payment', 22000)], 's1', 'ARS'), 58000);
  reservation.baseSubtotalAmount = 99999;
  assert.equal(split().providerCost, 80000);
  provider.rule.value = 100;
  assert.equal(split().providerCost, 0);
  provider.rule.value = 0;
  assert.equal(split().providerCost, 100000);
  ops.costsComplete = false;
  assert.equal(split().margin, null);
  assert.throws(() => providerPaymentLimit(reservation, split(), [], 's1', 'ARS'), /sin confirmar/);
  provider.rule = { type: 'per_booking', value: 1000, currency: 'ARS' };
  assert.equal(split().providerCost, 0);
  provider.rule.value = 1000.01;
  assert.equal(split().providerCostIssue, 'excessive');
  assert.equal(split().providers[0].amount, null);
  assert.throws(() => validateReservationProviderRate(reservation, [], [], 's1', provider.rule!), /supera/);
});

test('si hay varios proveedores, la deuda queda en revisión hasta elegir uno', () => {
  const d = data();
  const reservation = d.reservations[0];
  reservation.operations!.serviceExecuted = true;
  reservation.operations!.providers.push({ ...reservation.operations!.providers[0], providerId: 's2' });
  const f = reservationFinancials(reservation, d.payments);
  assert.equal(f.margin, null);
  assert.equal(f.providerCostIssue, 'multiple');
  assert.throws(() => providerPaymentLimit(reservation, f, [], 's1', 'ARS'), /único proveedor/);
  assert.equal(buildBaftravelLiquidation(d, 'ARS').reservations[0].providerCost, null);
  const dashboard = buildFinancialDashboard(d, 'ARS');
  assert.equal(dashboard.totals.providers, 0);
  assert.deepEqual(buildProviderPaymentRows(dashboard.obligations, [], d.reservations, [], 'ARS').map(row => row.status), ['review', 'review']);
  const catalog = commercialCatalog();
  catalog.excursion!.providers.push({ ...catalog.excursion!.providers[0], providerId: 's2' });
  const projected = liveCommercialRates(reservation, [], catalog);
  assert.equal(reservationFinancials(projected, []).providerCostIssue, 'multiple');
  assert.equal(liveCommercialRates(r(), [], catalog).operations?.providers.length, 1);
  assert.equal(liveCommercialRates<BusinessReservation>({ ...r(), operations: undefined }, [], catalog).operations?.providers.length, 2);
});

test('una comisión cero nueva necesita confirmación del catálogo aunque la reserva tenga una confirmación anterior', () => {
  const reservation = r();
  const catalog = commercialCatalog();
  catalog.excursion!.providers[0].rule.value = 0;
  catalog.excursion!.costsComplete = false;
  const live = () => reservationFinancials(liveCommercialRates(reservation, [], catalog), []);
  assert.equal(live().providerCostIssue, 'unconfirmed');
  catalog.excursion!.costsComplete = true;
  assert.equal(live().providerCost, 100000);
});

test('finance lists order by creation, preserving excursion and movement dates separately', () => {
  const d = data();
  d.reservations = [
    { ...r(), id: 'missing', date: '2026-12-01', createdAt: undefined },
    { ...r(), id: 'earlier', date: '2026-12-15', createdAt: '2026-11-01' },
    { ...r(), id: 'invalid', date: '2026-12-02', createdAt: '2026-11-31' },
    { ...r(), id: 'recent', date: '2026-12-05', createdAt: { _seconds: Date.parse('2026-11-01T18:00:00Z') / 1000 } },
  ];
  const expected = ['recent', 'earlier', 'invalid', 'missing'];
  const { obligations } = buildFinancialDashboard(d, 'ARS');
  for (const type of ['hotel', 'provider']) {
    assert.deepEqual(obligations.filter((row) => row.type === type).map((row) => row.reservationId), expected);
  }
  assert.deepEqual(filterHotelBalanceObligations(obligations, { from: '2026-12-03', state: 'all' }).map((row) => row.reservationId), expected.slice(0, 2));
  const liquidation = buildBaftravelLiquidation(d, 'ARS').reservations;
  assert.deepEqual(liquidation.map((row) => row.reservationId), expected);
  assert.equal(liquidation[0].date, '2026-12-05');

  const late = e('hotel_receipt', 100, { id: 'late', occurredAt: '2026-11-01T12:00:00-03:00', createdAt: { toDate: () => new Date('2026-11-03T17:00:00Z') } });
  const early = e('hotel_receipt', 200, { id: 'early', occurredAt: '2026-11-02T12:00:00-03:00', createdAt: '2026-11-03T13:00:00-03:00' });
  const legacy = e('hotel_receipt', 300, { id: 'legacy', occurredAt: '2026-11-03T12:00:00-03:00' });
  assert.deepEqual(sortFinanceRecordsByCreation([legacy, early, late]), [late, early, legacy]);
});

test('hotel accounts keep equal opposite debts open and export the same balances by currency', async () => {
  const d = data();
  const cash = { ...r(), id: 'cash', date: '2026-11-01', reservationCode: 'DEMO-123' };
  const transfer = { ...r(), id: 'transfer', date: '2026-11-02', packageTitle: 'Otro paseo', operations: { ...r().operations!, commissionMethod: 'transfer' as const } };
  const missing = { ...r(), id: 'missing', date: '2026-11-03', currency: '', operations: { ...r().operations!, sellerHotelId: 'h2' } };
  const otherCurrency = { ...r(), id: 'foreign', currency: 'USD' };
  d.reservations = [cash, transfer, missing, otherCurrency];
  d.payments = [p(30000, 'cash', { reservationId: cash.id })];
  const parties = [
    { id: 'h1', name: 'Hotel 1', kind: 'hotel' as const, paymentAlias: 'hotel.uno' },
    { id: 'h2', name: 'Hotel 2', kind: 'hotel' as const },
    { id: 'h3', name: 'Hotel 3', kind: 'hotel' as const },
  ];
  const { obligations } = buildFinancialDashboard(d, 'ARS');
  const [crossed, review, settled] = buildHotelAccounts(parties, obligations, hotelReservationsWithoutCurrency(d.reservations));
  assert.deepEqual([crossed.status, review.status, settled.status], ['offset', 'review', 'settled']);
  assert.deepEqual(hotelAccountTotals([crossed, review, settled]), { netSale: 200000, saleIncomplete: true, payable: 20000, receivable: 20000, review: 1 });
  assert.equal(crossed.netSale, 200000);
  assert.equal(review.netSale, null);
  assert.equal(hotelAccountTotals([review]).netSale, null);
  assert.equal(settled.netSale, 0);
  assert.ok(createPaymentSearch('2.000,00', 'ARS')?.hotelAccount(crossed));
  assert.ok(hotelAccountMatchesFilter(crossed, 'receivable') && hotelAccountMatchesFilter(crossed, 'payable'));
  assert.equal(hotelAccountMatchesFilter(crossed, 'settled'), false);
  assert.deepEqual(crossed.reservations.map((row) => row.reservationId), ['cash', 'transfer']);
  assert.ok(createPaymentSearch('hotel.uno DEMO-123', 'ARS')?.hotelAccount(crossed));
  const separate = buildHotelAccounts(parties, obligations, hotelReservationsWithoutCurrency(d.reservations), { byReservation: true });
  assert.deepEqual(separate.map(account => [account.id, account.status]), [['h1', 'receivable'], ['h1', 'payable'], ['h2', 'review']]);
  assert.deepEqual(hotelAccountTotals(separate), hotelAccountTotals([crossed, review, settled]));
  const match = createPaymentSearch('hotel.uno DEMO-123', 'ARS')!;
  const cashTotals = { netSale: 100000, saleIncomplete: false, payable: 0, receivable: 20000, review: 0 };
  assert.deepEqual(hotelAccountTotals(separate.filter(match.hotelAccount)), cashTotals);
  const filtered = buildHotelAccounts(parties, obligations, hotelReservationsWithoutCurrency(d.reservations), { hotelId: 'h1', excursion: 'Glaciares' });
  assert.deepEqual(hotelAccountTotals(filtered), cashTotals);
  assert.deepEqual(filtered[0].reservations.map(({ reservationId }) => reservationId), ['cash']);
  assert.equal(filtered[0].paymentAlias, 'hotel.uno');
  const until = buildHotelAccounts(parties, obligations, hotelReservationsWithoutCurrency(d.reservations), { to: cash.date });
  assert.deepEqual(until.map(a => a.status), ['receivable']);
  assert.deepEqual(hotelAccountTotals(until), cashTotals);
  const since = buildHotelAccounts(parties, obligations, hotelReservationsWithoutCurrency(d.reservations), { from: transfer.date });
  assert.deepEqual(since.map(a => a.status), ['payable', 'review']);
  assert.deepEqual(hotelAccountTotals(since), { netSale: 100000, saleIncomplete: true, payable: 20000, receivable: 0, review: 1 });

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await hotelAccountsWorkbook([crossed, review], { currency: 'ARS', state: 'Pendientes', query: '', warning: '' }));
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['Filtros y criterios', '1 Resumen por hotel', '2 Detalle por reserva']);
  assert.deepEqual(workbook.worksheets[1].getRow(2).values, [, 'Hotel 1', 200, 200, 0, 'Ambos tienen saldo pendiente', 'hotel.uno', 2000, '', '']);
  assert.equal(workbook.worksheets[2].getCell('I2').value, 1000);
  assert.equal(workbook.worksheets[1].getCell('D3').value, 'Por revisar');
  assert.equal(workbook.worksheets[2].getCell('E4').value, 'Sin moneda válida');
});

test('agrupar por proveedor suma la venta neta de liquidaciones y distingue lo pendiente de lo habilitado', async () => {
  const d = data();
  d.counterparties = [...commercialCatalog().parties.values()];
  d.reservations[0].serviceExecutedAt = new Date('2026-11-06T03:00:00Z');
  d.reservations.push({ ...r(), id: 'future' });
  d.payments.push(p(5000, 'cash', { movementType: 'refund' }), p(2000, 'cash', { movementType: 'discount' }));
  d.ledger.push(e('provider_payment', 10000));
  const dashboard = buildFinancialDashboard(d, 'ARS');
  const reservations = d.reservations.map(row => ({ ...row, netSale: dashboard.netSales.get(row.id) }));
  const rows = buildProviderPaymentRows(dashboard.obligations, d.ledger, reservations, d.counterparties, 'ARS');
  const group = groupProviderPayments(rows)[0];
  assert.equal(group.netSale, 193000);
  assert.equal(buildHotelAccounts(d.counterparties, dashboard.obligations)[0].netSale, group.netSale);
  assert.equal(group.commission, 40000);
  assert.equal(group.partial, false);
  assert.deepEqual([...group.statuses], [['ready', 1], ['waiting', 1]]);
  assert.equal(group.netSale, summarizeBaftravelLiquidation(buildBaftravelLiquidation(d, 'ARS').reservations).total);
  assert.equal(group.paid, 10000);
  assert.equal(group.pending, 143000);
  assert.equal(group.payable, 63000);
  assert.equal(group.waiting, 1);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await providerPaymentsWorkbook(rows, {
    currency: 'ARS', provider: 'Todos', excursion: 'Todas', state: 'Todos', query: '', warning: '', grouped: true,
  }));
  assert.deepEqual(workbook.worksheets[1].getRow(2).values, [, 'Guía', 2, 1930, 100, 1430, 630, 1, 0, 400, '', '']);
  assert.equal(workbook.worksheets[2].getCell('J2').value, 930);
  assert.equal(workbook.worksheets[2].getCell('K2').value, 200);
});

test('la ganancia bruta usa la venta neta con extras y descuentos y no cambia al saldar al proveedor', () => {
  const d = data();
  d.counterparties = [...commercialCatalog().parties.values()];
  const reservation = d.reservations[0];
  reservation.amountTotal = 125000;
  reservation.extrasTotalAmount = 25000;
  reservation.operations!.providers[0].rule = { type: 'percent', value: 18, currency: 'ARS' };
  d.payments.push(p(5000, 'cash', { movementType: 'discount' }));
  const load = () => buildProviderPaymentRows(buildFinancialDashboard(d, 'ARS').obligations, d.ledger, d.reservations, d.counterparties, 'ARS')[0];
  const waiting = load();
  assert.equal(waiting.commission, 21600);
  assert.equal(waiting.pending, 98400);
  d.ledger.push(e('provider_payment', 77900));
  assert.equal(load().pending, 20500);
  d.ledger.push(e('provider_payment', 20500));
  const settled = load();
  assert.equal(settled.pending, 0);
  assert.equal(settled.commission, waiting.commission);
  const liquidation = buildBaftravelLiquidation(d, 'ARS').reservations[0];
  assert.equal(liquidation.providers[0].commission, settled.commission);
  assert.equal(liquidation.commission, 9600);
  const search = createPaymentSearch('216,00', 'ARS')!;
  assert.ok(search.provider(settled));
  assert.ok(search.liquidation(liquidation));
});

test('Pagos filtra por adicionales antes de agrupar y exporta los mismos nombres y reservas', async () => {
  const fixture = data();
  fixture.counterparties = [...commercialCatalog().parties.values()];
  fixture.reservations = ['Traslado', 'Navegación', '', null].map((label, index) => ({
    ...r(), id: `r${index}`, reservationCode: `EXTRA-${index}`,
    baseSubtotalAmount: label === null ? 100000 : 90000,
    selectedExtras: label ? [{ label, scope: 'per_booking', amount: 10000 }] : [],
  }));
  fixture.payments = [];
  const bucket = paymentCurrencyData(fixture, 'ARS');
  for (const view of ['proveedores', 'cuentas-hoteles', 'liquidaciones'] as const) {
    const filters = { view, party: '', vendor: '', query: '', excursion: '', from: '', to: '', grouped: false };
    const visible = (extras: string[], query = '') => paymentScope(paymentClientData(bucket), { ...filters, extras, query }).visible('all');
    assert.equal(visible(['with']).count, 3);
    assert.equal(visible(['without']).count, 1);
    assert.equal(visible(['name:Traslado', 'name:Navegación']).count, 2);
    assert.equal(visible(['name:Traslado'], 'navegacion').count, 0);
    assert.equal(visible([], 'navegacion').count, 1);
    const grouped = { ...filters, grouped: true, extras: ['name:Navegación'] };
    const scope = paymentScope(paymentClientData(bucket), grouped);
    const result = scope.visible('all');
    assert.equal(result.count, 1);
    assert.deepEqual((result.groups?.[0]?.items ?? result.hotelRows[0]?.reservations ?? result.liquidations)
      .map(row => row.reservationId), ['r1']);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await paymentWorkbook([bucket], grouped, 'all', 'Todas', false));
    const text = JSON.stringify(book.worksheets.map(sheet => sheet.getSheetValues()));
    assert.match(text, /Navegación/);
    assert.match(text, /EXTRA-1/);
    assert.doesNotMatch(text, /EXTRA-[023]/);
  }
});

function addonSale() {
  const row = r();
  Object.assign(row, { amountTotal: 23000000, baseSubtotalAmount: 8500000, extrasTotalAmount: 14500000,
    selectedExtras: [
      { label: 'Entrada', source: 'manualExtra', amount: 4500000, scope: 'per_booking' },
      { label: 'Traslado', source: 'packageAddon:bus', amount: 5000000, scope: 'per_person' },
    ] });
  row.operations!.serviceExecuted = true;
  row.operations!.sellerHotelId = '';
  const catalog = commercialCatalog();
  const parties = new Map(catalog.parties);
  for (const id of ['park', 'bus']) parties.set(id, { ...parties.get('s1')!, id, name: id });
  catalog.parties = parties;
  catalog.excursion!.providers[0].rule = { type: 'percent', value: 25, currency: 'ARS' };
  catalog.excursion!.addonProviders = [
    { addonId: 'ticket', title: 'Parque', aliases: ['Entrada'], providerId: 'park', percent: 100 },
    { addonId: 'bus', title: 'Traslado nuevo', providerId: 'bus', percent: 80 },
  ];
  return { row, catalog };
}

// Historical snapshots can contain independent balances from before provider-specific pricing.
function historicalAddonSale({ row, catalog }: ReturnType<typeof addonSale>) {
  const priced = liveCommercialRates(row, [], catalog);
  priced.operations!.addonProviders = catalog.excursion!.addonProviders!.map(term => {
    const index = term.addonId === 'ticket' ? 0 : 1;
    return { ...term, index, name: term.providerId, label: row.selectedExtras![index].label! };
  });
  return priced;
}

test('adicionales: solo se aplica la tarifa del proveedor seleccionado y se hereda la habitual por defecto', () => {
  const { row, catalog } = addonSale();
  const config = catalog.excursion!;
  config.providers.push({ providerId: 'bus', rule: { type: 'percent', value: 30, currency: 'ARS' } },
    { providerId: 'park', rule: { type: 'per_booking', value: 10000, currency: 'ARS' } });
  const [ticket, transfer] = config.addonProviders!;
  config.addonProviders = [{ ...ticket, providerId: 's1' }, { ...transfer, providerId: 's1' },
    { ...transfer, percent: 70 }, { ...ticket, providerId: 'bus', percent: 0 }];
  assert.equal(packageOperationsSchema.safeParse(config).success, true);
  assert.equal(packageOperationsSchema.safeParse({ ...config, addonProviders: [...config.addonProviders, transfer] }).success, false);
  const select = (providerId: string) => liveCommercialRates({ ...row, operations: { ...row.operations!,
    providers: [{ ...row.operations!.providers[0], providerId }] } }, [], catalog);
  const first = select('s1');
  const payments = [p(2300000, 'cash', { movementType: 'discount' })];
  assert.deepEqual(reservationFinancials(first, payments).providers.map(p => p.amount), [16987500]);
  const second = select('bus');
  assert.deepEqual(second.operations.addonProviders?.map(t => t.percent), [0, 70]);
  assert.equal(reservationFinancials(second, []).providerCost, 12950000);
  const fixed = select('park');
  assert.equal(fixed.operations.addonProviders, undefined);
  assert.equal(reservationFinancials(fixed, []).providerCost, 22000000);
  const ledger = [e('provider_payment', 6000000)];
  config.addonProviders[1].percent = 60;
  const changed = liveCommercialRates(first, ledger, catalog);
  const finance = reservationFinancials(changed, [], ledger);
  assert.equal(providerPaymentLimit(changed, finance, ledger, 's1', 'ARS'), 10875000);
  const conflict = liveCommercialRates(first, [e('provider_payment', 1000, { counterpartyId: 'bus' })], catalog);
  assert.equal(reservationFinancials(conflict, []).providerCostIssue, 'reconciliation');
  assert.equal(conflict.operations.addonProviders, undefined);
});

test('adicionales independientes: origen, precios, saldos y pagos al cambiar la excursión o el proveedor principal', () => {
  const { row, catalog } = addonSale();
  const local = catalog.excursion!;
  const [ticket, bus] = local.addonProviders!;
  local.addonProviders = [{ ...ticket, independent: true }, { ...bus, providerId: 's1', percent: 1 }];
  const source = { ...local, providers: [], addonProviders: [{ ...bus, independent: true as const }] };
  catalog.excursions = new Map([['p1', local], ['other', source]]);
  assert.equal(packageOperationsSchema.safeParse(source).success, true);
  row.selectedExtras![1].source = 'catalog:other:bus';
  const paid = [e('provider_payment', 1000000, { counterpartyId: 'bus' })];
  const initial = liveCommercialRates(row, paid, catalog);
  const full = reservationFinancials(initial, [], paid);
  assert.deepEqual(full.providers.map(p => [p.providerId, p.amount]), [['s1', 6375000], ['park', 4500000], ['bus', 8000000]]);
  assert.equal(full.result, 4125000);
  const discounts = [p(2000000, 'admin', { movementType: 'discount', status: 'recorded' }), p(300000, 'cash', { movementType: 'refund' })];
  const discounted = reservationFinancials(initial, discounts, paid);
  assert.equal(discounted.result, 3712500);
  assert.equal(providerPaymentLimit(initial, discounted, paid, 'bus', 'ARS'), 6200000);
  source.addonProviders[0].percent = 60;
  local.providers.push({ providerId: 'park', rule: { type: 'percent', value: 20, currency: 'ARS' } });
  const changed = liveCommercialRates({ ...initial, operations: { ...initial.operations!,
    providers: [{ providerId: 'park', name: 'park', rule: null }] } }, paid, catalog);
  assert.equal(changed.amountTotal, row.amountTotal);
  assert.deepEqual(changed.operations.addonProviders?.map(t => [t.providerId, t.percent]), [['park', 100], ['bus', 60]]);
  const updated = reservationFinancials(changed, [], paid);
  assert.deepEqual(updated.providers.map(p => p.amount), [11300000, 6000000]);
  assert.equal(providerPaymentLimit(changed, updated, paid, 'bus', 'ARS'), 5000000);
  assert.equal(reservationFinancials(liveCommercialRates(initial, [e('provider_payment', 1000, { counterpartyId: 'bus', currency: 'USD' })], catalog), []).providerCostIssue, 'reconciliation');
});

test('adicionales independientes: una venta directa conserva el saldo sin proveedor principal y la comisión hotelera completa', () => {
  const { row, catalog } = addonSale();
  row.operations!.sellerHotelId = 'h1';
  row.operations!.providers = [];
  const config = catalog.excursion!;
  config.providers = [];
  config.addonProviders = config.addonProviders!.map(t => ({ ...t, independent: true }));
  const ledger = [e('provider_payment', 1000000, { counterpartyId: 'park' })];
  const sale = liveCommercialRates(row, ledger, catalog);
  const finance = reservationFinancials(sale, [p(2300000, 'admin', { movementType: 'discount' })], ledger);
  assert.deepEqual(sale.operations!.providers, []);
  assert.equal(finance.providerCostIssue, null);
  assert.equal(finance.hotelCommission, 2484000);
  assert.equal(finance.providerCost, 11250000);
  assert.equal(finance.result, 6966000);
  assert.equal(providerPaymentLimit(sale, finance, ledger, 'park', 'ARS'), 3050000);
  const previousMain = { ...sale, operations: { ...sale.operations!, providers: [{ providerId: 'park', name: 'park', rule: null }] } };
  assert.equal(reservationFinancials(liveCommercialRates(previousMain, ledger, catalog), [], ledger).providerCostIssue, 'reconciliation');
});

test('adicionales independientes: no elige al azar, exige un proveedor activo y bloquea cambios con pagos', () => {
  const { row, catalog } = addonSale();
  const local = catalog.excursion!;
  const bus = local.addonProviders![1];
  local.addonProviders = [{ ...bus, independent: true }, { ...bus, independent: true, providerId: 'park', percent: 0 }];
  const excursions = new Map([['p1', local]]);
  const { parties } = catalog;
  const sale = liveCommercialRates(row, [], catalog);
  assert.equal(sale.operations!.addonProviders?.[0].unavailable, true);
  assert.throws(() => providerPaymentLimit(sale, reservationFinancials(sale, []), [], 's1', 'ARS'), /asignación/);
  const change = { index: 1, removed: false, extras: row.selectedExtras!, excursions, parties };
  for (const choice of [null, { providerId: 's1' }, { providerId: 'bus', manualPercent: 10 }, { providerId: 'park', expectedPercent: 10 }])
    assert.throws(() => proposeAddonChange(sale, { ...change, choice }, [], []));
  const { update } = proposeAddonChange(sale, { ...change, choice: { providerId: 'bus', expectedPercent: 80 } }, [], []);
  const paid = [e('provider_payment', 1000000, { counterpartyId: 'bus' })];
  const assigned = liveCommercialRates({ ...sale, ...update }, paid, catalog);
  assert.equal(assigned.operations.addonProviders[0].providerId, 'bus');
  const replacement = { ...change, choice: { providerId: 'park', expectedPercent: 0 } };
  assert.throws(() => proposeAddonChange(assigned, replacement, [], paid), /Conciliá/);
  assert.throws(() => proposeAddonChange(assigned, { ...change, extras: row.selectedExtras!.slice(0, 1), removed: true }, [], paid), /Conciliá/);
  assert.equal(proposeAddonChange(assigned, replacement, [], [...paid, e('reversal', 1000000, { reversalOf: paid[0].id })])
    .after.providers.at(-1)?.amount, 0);
  const inactive = new Map(parties);
  inactive.set('bus', { ...inactive.get('bus')!, active: false });
  const stale = liveCommercialRates(assigned, paid, { ...catalog, parties: inactive });
  assert.equal(stale.operations.addonProviders[0].providerId, 'bus');
  assert.equal(stale.operations.addonProviders[0].unavailable, true);
  assert.equal(reservationFinancials(stale, [], paid).result, null);
  assert.throws(() => proposeAddonChange(sale, { ...change, parties: inactive, choice: { providerId: 'bus' } }, [], []));
  assert.equal(packageOperationsSchema.safeParse({ ...local, addonProviders: [bus, local.addonProviders[1]] }).success, false);
});

test('adicionales manuales: preserva la tarifa y el índice al quitar una línea anterior aunque coincidan títulos', () => {
  const { row, catalog } = addonSale();
  const local = catalog.excursion!;
  const excursions = new Map([['p1', local]]);
  row.selectedExtras![1] = { ...row.selectedExtras![1], label: 'Entrada', source: 'manualService' };
  const choice = { providerId: 'bus', manualPercent: 25.75 };
  assert.ok(addonChoiceSchema.safeParse(choice).success);
  for (const manualPercent of [-1, 0.001, 101]) assert.equal(addonChoiceSchema.safeParse({ ...choice, manualPercent }).success, false);
  row.operations!.addonProviders = selectedAddonRates(row.selectedExtras, 'p1', row.operations!.providers[0], local.addonProviders,
    excursions, { choices: new Map([[1, choice]]), validate: true, parties: catalog.parties });
  const current = liveCommercialRates(row, [], catalog);
  const extras = row.selectedExtras!.slice(1);
  const { update, after } = proposeAddonChange(current, { index: 0, extras, removed: true, excursions, parties: catalog.parties }, [], []);
  assert.equal(update.amountTotal, 18500000);
  assert.equal(after.providers[1].amount, 2575000);
  const saved = liveCommercialRates({ ...current, ...update, selectedExtras: extras }, [], catalog);
  assert.deepEqual(saved.operations.addonProviders.map(t => [t.index, t.providerId, t.percent, t.manual]), [[0, 'bus', 25.75, true]]);
  const restored = proposeAddonChange(saved, { index: 0, extras, choice: null, removed: false, excursions, parties: catalog.parties }, [], []);
  assert.deepEqual(restored.update.operations.addonProviders, []);
  assert.equal(restored.after.providers.length, 1);
});

test('adicionales históricos: renombrar un servicio conserva su origen y evita coincidencias accidentales', () => {
  const { row, catalog } = addonSale();
  const local = catalog.excursion!;
  const excursions = new Map([['p1', local]]);
  local.addonProviders = local.addonProviders!.map(t => ({ ...t, independent: true }));
  const sale = liveCommercialRates(row, [], catalog);
  const extras = sale.selectedExtras!.map((line, index) => index ? line : { ...line, label: 'Traslado nuevo' });
  const change = { extras, index: 0, removed: false, excursions, parties: catalog.parties };
  const { update, after } = proposeAddonChange(sale, { ...change, choice: { providerId: 'park', expectedPercent: 100 } }, [], []);
  assert.equal(update.selectedExtras[0].source, 'packageAddon:ticket');
  assert.equal(update.operations.addonProviders[0].providerId, 'park');
  assert.equal(after.result, 4125000);
  assert.equal(row.selectedExtras![0].source, 'manualExtra');
  local.addonProviders[0].percent = 90;
  const refreshed = liveCommercialRates({ ...sale, ...update }, [], catalog);
  assert.equal(refreshed.operations.addonProviders[0].percent, 90);
  assert.equal(refreshed.amountTotal, row.amountTotal);

  row.selectedExtras![0].label = 'Servicio libre';
  const free = liveCommercialRates(row, [], catalog);
  const manual = proposeAddonChange(free, { ...change, choice: { providerId: 'park', manualPercent: 12.25 } }, [], []);
  assert.equal(manual.update.selectedExtras[0].source, 'manualService');
  assert.equal(manual.update.operations.addonProviders[0].percent, 12.25);
});

test('adicionales independientes: una configuración de origen ausente conserva la asignación para revisión', () => {
  const { row, catalog } = addonSale();
  const local = catalog.excursion!;
  local.addonProviders = local.addonProviders!.map(t => ({ ...t, independent: true }));
  row.selectedExtras![1].source = 'catalog:other:bus';
  const sale = liveCommercialRates(row, [], { ...catalog, excursions: new Map([['other', local]]) });
  const current = liveCommercialRates(sale, [], catalog);
  const bus = current.operations!.addonProviders![1];
  assert.equal(bus.providerId, 'bus');
  assert.equal(bus.unavailable, true);
  const finance = reservationFinancials(current, []);
  assert.equal(finance.providerCostIssue, 'assignment');
  assert.throws(() => providerPaymentLimit(current, finance, [], 'bus', 'ARS'), /asignación/);
  const paid = e('provider_payment', 50000, { counterpartyId: 'park' });
  const correction: FinancialCorrection = { reservationId: current.id, requestId: crypto.randomUUID(), reason: 'Importe revisado',
    edit: { kind: 'ledger', movementId: paid.id, occurredOn: '2026-11-03', reference: '', note: '', receiptUrl: '',
      parts: [{ method: 'transfer', amount: 60000 }] } };
  assert.throws(() => planFinancialCorrection({ reservation: current, payments: [], ledger: [paid] }, correction,
    new Date('2026-12-11T17:30:00Z')), /saldo está por revisar/);
  assert.throws(() => proposeAddonChange(current, { index: 1, removed: false, extras: current.selectedExtras!,
    choice: null, parties: catalog.parties, excursions: new Map([['p1', local]]) }, [], []), /configuración original/);
});

test('edición transaccional: consulta el origen en grupo y vuelve a validar tarifas y pagos', async () => {
  const { row, catalog } = addonSale();
  const local = catalog.excursion!;
  const other = { ...local, addonProviders: [
    { addonId: 'bus', providerId: 'bus', percent: 80, independent: true as const },
    { addonId: 'bus', providerId: 'park', percent: 65, independent: true as const },
    { addonId: 'other-service', providerId: 'another', percent: 60, independent: true as const },
  ] };
  const packages = new Map([['p1', local], ['other', other]]);
  const reads: string[][] = [];
  const ledger: LedgerEntry[] = [];
  const db = { collection: (name: string) => ({ doc: (id: string) => ({ name, id }), where: () => name }) } as unknown as Firestore;
  const tx = {
    getAll: async (...refs: { name: string; id: string }[]) => {
      reads.push(refs.map(ref => `${ref.name}/${ref.id}`));
      return refs.map(({ name, id }) => {
        const value = name === 'packageOperations' ? packages.get(id) : catalog.parties.get(id);
        return { id, exists: !!value, data: () => value };
      });
    },
    get: async () => ({ docs: ledger.map(entry => ({ id: entry.id, data: () => entry })) }),
  } as unknown as Transaction;
  const sale = liveCommercialRates(row, [], catalog);
  const extras = [...row.selectedExtras!, { source: 'catalog:other:bus', label: 'Traslado', amount: 2000000, scope: 'per_booking' }];
  const added = await validateAddonChange(db, tx, sale, extras, 2, false, { providerId: 'bus', expectedPercent: 80 },
    providerRatesRevision(sale.operations), []);
  assert.equal(added.update.amountTotal, 25000000);
  assert.deepEqual(added.update.addonPackageIds, ['other']);
  assert.deepEqual(added.update.operations.addonProviders.map(t => [t.index, t.providerId, t.percent]), [[2, 'bus', 80]]);
  assert.equal(reads.length, 2);
  assert.deepEqual(reads[0], ['packageOperations/p1', 'packageOperations/other']);
  assert.equal(reads[1].includes('counterparties/another'), false);
  await assert.rejects(validateAddonChange(db, tx, sale, extras, 2, false, { providerId: 'bus' },
    providerRatesRevision(sale.operations), [], addonRatesRevision([])), /Cambiaron las tarifas/);
  const stored = { ...sale, ...added.update, selectedExtras: extras };
  const expected = providerRatesRevision(stored.operations);
  const change = () => validateAddonChange(db, tx, stored, extras, 2, false, { providerId: 'park', expectedPercent: 65 }, expected, []);
  assert.equal((await change()).update.operations.addonProviders[0].providerId, 'park');
  other.addonProviders[0].percent = 70;
  await assert.rejects(change, /Cambiaron los proveedores/);
  other.addonProviders[0].percent = 80;
  ledger.push(e('provider_payment', 50000, { counterpartyId: 'bus' }));
  await assert.rejects(change, /Conciliá/);
});

const airport: GlobalAddon = { id: 'airport', title: 'Traslado aeropuerto', active: true, price: 100000, currency: 'ARS',
  scope: 'per_booking', favorite: true, version: 1, providers: [{ providerId: 'bus', percent: 80 }] };

test('globales: las tarifas se actualizan sobre el precio vendido y un archivo no altera los pagos', () => {
  const { row, catalog } = addonSale();
  const source = globalSourceId(airport.id);
  row.selectedExtras![1].source = 'global:airport';
  const excursions = new Map([['p1', catalog.excursion!], [source, globalCatalog(airport)]]);
  catalog.excursions = excursions;
  const current = liveCommercialRates(row, [], catalog);
  assert.deepEqual(importedPackageIds(row.selectedExtras!, 'p1'), [source]);
  assert.deepEqual(validateNewServices(row.selectedExtras!, 'p1', 'ars', excursions), ['airport']);
  assert.equal(current.operations?.addonProviders?.[0].providerId, 'bus');
  const ledger = [e('provider_payment', 7000000, { counterpartyId: 'bus' })];
  const discount = [p(2300000, 'cash', { movementType: 'discount' })];
  const finance = reservationFinancials(current, discount, ledger);
  assert.equal(providerPaymentLimit(current, finance, ledger, 'bus', 'ARS'), 200000);
  excursions.set(source, globalCatalog({ ...airport, price: 150000, active: false, providers: [{ providerId: 'bus', percent: 75 }] }));
  const updated = liveCommercialRates(current, ledger, catalog);
  assert.equal(updated.amountTotal, row.amountTotal);
  assert.deepEqual(updated.selectedExtras, row.selectedExtras);
  assert.equal(updated.operations?.addonProviders?.[0].percent, 75);
  const detail = buildFinanceReservationDetail({ reservation: updated, payments: discount, ledger });
  assert.equal(detail.providers.find(p => p.id === 'bus')?.paymentExcess, 250000);
  assert.throws(() => validateNewServices(row.selectedExtras!, 'p1', 'ARS', excursions), /inactivo/);
  excursions.set(source, globalCatalog({ ...airport, providers: [{ providerId: 'park', percent: 60 }] }));
  const conflict = liveCommercialRates(current, ledger, catalog);
  assert.equal(conflict.operations?.addonProviders?.[0].providerId, 'bus');
  assert.equal(reservationFinancials(conflict, discount, ledger).providerCostIssue, 'assignment');
});

test('globales: la conversión mantiene alias y la excepción local sobrevive a otra actualización global', () => {
  const { row, catalog } = addonSale();
  const items = [{ id: 'ticket', title: 'Parque', price: 45000, image: 'foto.jpg', enabled: true }];
  const first = applyGlobalLink(items, catalog.excursion!, { addonId: 'ticket', globalId: 'airport', version: 1, price: 55000,
    overrides: [{ providerId: 'bus', percent: 60.25 }] }, airport);
  const next = applyGlobalLink(first.addons, first, first.addonLinks[0], { ...airport, version: 2, price: 110000,
    title: 'Nuevo traslado', providers: [{ providerId: 'bus', percent: 65 }, { providerId: 'park', percent: 0 }] });
  assert.equal(next.addons[0].price, 55000);
  assert.equal(next.addons[0].id, 'ticket');
  assert.equal(next.addons[0].image, 'foto.jpg');
  assert.equal('providers' in next.addons[0], false);
  assert.deepEqual(next.addonProviders.filter(t => t.addonId === 'ticket').map(t => t.percent), [60.25, 0]);
  assert.ok(next.addonProviders.at(-1)?.aliases?.includes('Entrada'));
  assert.ok(next.addonProviders.at(-1)?.aliases?.includes('Traslado aeropuerto'));
  const historical = liveCommercialRates(row, [], { ...catalog, excursion: { ...catalog.excursion!, ...first } });
  assert.equal(historical.operations?.addonProviders?.[0].percent, 60.25);
  assert.equal(historical.selectedExtras![0].label, 'Entrada');
  const restored = applyGlobalLink(items, next, { ...next.addonLinks[0], price: undefined, overrides: [] }, airport);
  assert.equal(restored.addons[0].price, airport.price);
  assert.equal(restored.addonProviders.at(-1)?.percent, 80);
});

test('globales: filtra moneda, inactivos y exclusivos y evita duplicar el servicio de una excursión', () => {
  const linked = applyGlobalLink([{ id: 'local', title: 'Traslado', price: 90000 }], {},
    { addonId: 'local', globalId: 'airport', version: 1, price: 90000 }, airport);
  const entries = [{ packageId: 'p1', packageTitle: 'Glaciar', addon: linked.addons[0] },
    { packageId: 'p1', packageTitle: 'Glaciar', addon: { id: 'private', title: 'Equipo', price: 4000, exclusive: true } }];
  const globals = [airport, { ...airport, id: 'inactive', active: false }, { ...airport, id: 'usd', currency: 'USD' as const }];
  const configs = new Map([['p1', { ...commercialCatalog().excursion!, ...linked, exclusiveAddonIds: ['private'] }], [globalSourceId(airport.id), globalCatalog(airport)]]);
  const local = reservationCatalogEntries(entries, globals, configs, 'p1', 'ars');
  assert.deepEqual(local.map(t => t.key), ['pkg:p1:local', 'pkg:p1:private']);
  assert.equal(local[0].addon.price, 90000);
  const hidden = [{ ...entries[0], addon: { ...entries[0].addon, enabled: false } }];
  assert.deepEqual(reservationCatalogEntries(hidden, globals, configs, 'p1', 'ARS').map(row => row.addon.price), [90000]);
  assert.deepEqual(reservationCatalogEntries(entries, globals, configs, 'other', 'ARS').map(t => t.key), ['global:airport']);
  assert.throws(() => validateNewServices([{ source: 'catalog:p1:private' }], 'other', 'ARS', configs), /exclusivo/);
  assert.throws(() => validateNewServices([{ source: 'global:airport' }], 'other', 'USD', configs), /moneda/);
  assert.throws(() => validateNewServices([{ source: 'packageAddon:local' }, { source: 'global:airport' }], 'p1', 'ARS', configs), /ya está/);
  assert.throws(() => validateNewServices([{ source: 'manualExtra', label: 'Traslado' }, { source: 'global:airport' }], 'p1', 'ARS', configs, 1), /ya está/);
  assert.throws(() => validateNewServices([{ source: 'global:airport' }], 'p1', 'ARS', configs), /tarifa vigente/);
  assert.throws(() => validateNewServices([{ source: 'catalog:p1:local' }], 'other', 'ARS', configs), /tarifa vigente/);
  assert.deepEqual(validateNewServices([{ source: 'catalog:p1:local' }], 'other', 'ARS', configs, 1), []);
  for (const percent of [101, -1, 0.123]) assert.ok(!globalAddonSchema.safeParse({ ...airport, providers: [{ providerId: 'bus', percent }] }).success);
  assert.ok(!globalAddonSchema.safeParse({ ...airport, providers: [...airport.providers, ...airport.providers] }).success);
});

test('globales: al duplicar o cambiar de excursión se usan el precio y la modalidad vigentes del destino', () => {
  const service = { ...airport, scope: 'per_person' as const, price: 125000 };
  const configs = new Map([['p1', { addonLinks: [{ addonId: 'legacy', globalId: airport.id, version: 1, price: 70000 }] }],
    ['p2', { addonLinks: [{ addonId: 'target', globalId: airport.id, version: 1, price: 110000 }] }]]);
  const identity = serviceIdentity('catalog:p1:legacy', 'p2', configs);
  assert.deepEqual(globalOfferForSale(identity, 'p2', configs, [service]), {
    catalogKey: 'pkg:p2:target', title: airport.title, scope: 'per_person', price: 110000,
  });
  assert.deepEqual(globalOfferForSale(identity, 'p3', configs, [service]), {
    catalogKey: 'global:airport', title: airport.title, scope: 'per_person', price: 125000,
  });
  assert.equal(globalOfferForSale(identity, 'p1', configs, [{ ...service, active: false }]), undefined);
});

test('globales: guardar un manual lo vincula sin alterar los importes y exige un proveedor validado', () => {
  const { catalog } = addonSale();
  const choice = { providerId: 'bus', manualPercent: 72.5 };
  const extras = [{ label: 'Transfer', source: 'manualService', amount: 120000 }];
  const rates = selectedAddonRates(extras, 'p1', undefined, [], new Map(), { choices: new Map([[0, choice]]), validate: true, parties: catalog.parties });
  const input = { title: 'Transfer', price: 1200, choice };
  assert.throws(() => promoteManualService({ ...input, choice: null }, 'ars', 'new', extras, rates, 0), /proveedor/);
  const service = promoteManualService(input, 'ars', 'new', extras, rates, 0);
  assert.equal(extras[0].source, 'global:new');
  assert.equal(extras[0].amount, 120000);
  assert.deepEqual(service.providers, [{ providerId: 'bus', percent: 72.5 }]);
  assert.equal(rates[0].manual, undefined);
  assert.equal(rates[0].addonId, 'new');
  const configs = new Map([[globalSourceId('new'), globalCatalog({ ...service, providers: [{ providerId: 'bus', percent: 85 }] })]]);
  assert.equal(selectedAddonRates(extras, 'p1', undefined, [], configs, { previous: rates, parties: catalog.parties })[0].percent, 85);
});

function addonDatabase() {
  type Ref = { name: string; id: string };
  const key = (ref: Ref) => `${ref.name}/${ref.id}`;
  const item = { id: 'old', title: 'Transfer', price: 100000, enabled: true };
  const records = new Map<string, Record<string, unknown>>([
    ['paquetes/p1', { addons: [item], moneda: 'ARS' }],
    ['counterparties/bus', { active: true, kind: 'provider' }],
  ]);
  const snapshot = (ref: Ref) => ({ ref, id: ref.id, exists: records.has(key(ref)), data: () => records.get(key(ref)),
    get: (name: string) => records.get(key(ref))?.[name] });
  const write = (ref: Ref, body: Record<string, unknown>) => records.set(key(ref), { ...records.get(key(ref)), ...body });
  const tx = {
    get: async (ref: Ref) => ref.name === 'select' ? { docs: [...records.keys()].filter(path => path.startsWith(`${ref.id}/`))
      .map(path => snapshot({ name: ref.id, id: path.split('/')[1] })) } : ref.name === 'query' ? { docs: [...records].flatMap(([path, row]) =>
      path.startsWith('packageOperations/') && (row.globalAddonIds as string[] | undefined)?.includes(ref.id)
        ? [snapshot({ name: 'packageOperations', id: path.split('/')[1] })] : []) } : snapshot(ref),
    getAll: async (...refs: Ref[]) => refs.filter(ref => ref.name).map(snapshot),
    create: write, update: write, set: write, delete: (ref: Ref) => records.delete(key(ref)),
  } as unknown as Transaction;
  const db = { runTransaction: (run: (transaction: Transaction) => unknown) => run(tx),
    collection: (name: string) => ({ doc: (id = crypto.randomUUID()) => ({ name, id }), select: () => ({ name: 'select', id: name }),
      where: (_: string, op: string, id: string) => ({ name: 'query', id }) }) } as unknown as Firestore;
  const actor = { role: 'admin' as const, email: null, uid: 'admin', ip: null, browser: null };
  return { db, actor, records, item, tx };
}

async function lifecycleFixture() {
  const data = addonDatabase();
  const { db, actor, records, item } = data;
  records.set('paquetes/p2', { titulo: 'Lago', moneda: 'ARS', addons: [] });
  const global = await saveGlobalService(db, actor, saveGlobalSchema.parse({ service: airport, assignments: [
    { packageId: 'p1', enabled: true, overrides: [{ providerId: 'bus', percent: 68.25 }], price: 99000 },
    { packageId: 'p2', enabled: false, overrides: [] },
  ] }));
  const key = `globalAddons/${global.id}`;
  const current = () => records.get(key) as DeletedGlobal;
  const items = (id: string) => records.get(`paquetes/${id}`)!.addons as LinkableAddon[];
  const archived = (id: string) => records.get(`packageOperations/${id}`)!.archivedAddons as ArchivedAddon[];
  const target = () => ({ id: global.id, version: current().version, links: ['p1', 'p2'].flatMap(packageId => {
    const link = (records.get(`packageOperations/${packageId}`)!.addonLinks as AddonLink[]).find(t => t.globalId === global.id);
    return link ? [{ packageId, expected: assignmentRevision(link, items(packageId).find(t => t.id === link.addonId)!.enabled !== false) }] : [];
  }) });
  const local = { local: { packageId: 'p1', addonId: item.id, expected: conversionRevision(item) } };
  const run = (input: unknown) => changeAddons(db, actor, lifecycleSchema.parse(input));
  return { ...data, global, key, current, target, local, items, archived, run };
}

test('papelera: un lote mixto conserva importes, excepciones, pagos, historial y restaura cada origen por separado', async () => {
  const { db, records, tx, global, current, items, target, local, archived, run } = await lifecycleFixture();
  const before = structuredClone([items('p1'), items('p2')]);
  const linkedId = items('p1')[1].id;
  const { row, catalog } = addonSale();
  row.selectedExtras![0].source = `pkg:p1:${linkedId}`;
  row.selectedExtras![1].source = `global:${global.id}`;
  const ledger = [e('provider_payment', 2700000, { counterpartyId: 'bus' })];
  const payments = [p(100000, 'cash', { movementType: 'discount' })];
  const sale = async () => {
    const excursions = await readAddonConfigs(db, tx, ['p1', globalSourceId(global.id)]);
    const priced = liveCommercialRates(row, ledger, { ...catalog, excursions, excursion: { ...catalog.excursion!, ...excursions.get('p1')! } });
    return { priced, financials: reservationFinancials(priced, payments, ledger) };
  };
  const original = await sale();
  assert.deepEqual(original.priced.operations?.addonProviders?.map(t => t.percent), [68.25, 80]);
  records.set('reservas/r1', original.priced as unknown as Record<string, unknown>);
  const request = { action: 'trash', targets: [local, target()] };
  await run(request);
  assert.deepEqual(items('p1'), []);
  assert.deepEqual(items('p2'), []);
  assert.equal(current().active, false);
  assert.deepEqual(await sale(), original);
  const configs = await readAddonConfigs(db, tx, ['p1', globalSourceId(global.id)]);
  for (const source of ['pkg:p1:old', 'catalog:p1:old', `packageAddon:${linkedId}`, `global:${global.id}`])
    assert.throws(() => validateNewServices([{ source }], 'p1', 'ARS', configs), /no está disponible|inactivo/);
  assert.deepEqual(validateNewServices(row.selectedExtras!, 'p1', 'ARS', configs, 2), []);
  assert.equal(addonHistory([row], configs).uses[`global:${global.id}`], 1);
  const trash = trashItems([current()], [{ id: 'p1', archivedAddons: archived('p1') }, { id: 'p2', archivedAddons: archived('p2') }],
    new Map([['p2', 'Lago']]));
  assert.equal(trash.length, 2);
  assert.deepEqual(trash.find(t => t.globalId)?.excursions, ['p1', 'Lago']);
  assert.equal(trash[0].deletedBy, 'admin');
  await assert.rejects(run(request), /cambió|cambiaron/);
  const globalTarget = { target: { id: global.id }, token: current().deletion!.token };
  await assert.rejects(run({ action: 'purge', ...globalTarget }), /reservas o compras/);
  await assert.rejects(run({ action: 'restore', ...globalTarget, token: crypto.randomUUID() }), /cambiaron/);
  await run({ action: 'restore', ...globalTarget });
  assert.equal(current().active, true);
  assert.equal(items('p1').length, 1);
  assert.equal(items('p2')[0].enabled, false);
  await run({ action: 'restore', target: { packageId: 'p1', addonId: 'old' }, token: trash.find(t => !t.globalId)!.token });
  assert.deepEqual([items('p1'), items('p2')], before);
  assert.deepEqual(await sale(), original);
  assert.equal([...records.values()].filter(t => t.module === 'extras' && t.action === 'restore').length, 2);
});

test('papelera: rechaza lotes obsoletos, repetidos o con proveedores inactivos sin escrituras parciales', async () => {
  const { current, records, target, local, items, run } = await lifecycleFixture();
  assert.equal(lifecycleSchema.safeParse({ action: 'trash', targets: [local, local] }).success, false);
  const count = records.size;
  await assert.rejects(run({ action: 'trash', targets: [local, { ...target(), links: [] }] }), /cambiaron/);
  const stale = target();
  stale.links[0].expected = 'obsoleto';
  await assert.rejects(run({ action: 'trash', targets: [local, stale] }), /cambiaron/);
  assert.equal(records.size, count);
  assert.equal(items('p1').length, 2);
  await run({ action: 'deactivate', targets: [target(), local] });
  assert.equal(current().active, false);
  assert.equal(items('p1')[0].enabled, false);
  assert.equal(items('p2')[0].globalInactive, true);
  const activate = { action: 'activate', targets: [target(), { local: { ...local.local, expected: conversionRevision(items('p1')[0]) } }] };
  records.get('counterparties/bus')!.active = false;
  await assert.rejects(run(activate), /inactivos/);
  assert.equal(items('p1')[0].enabled, false);
  records.get('counterparties/bus')!.active = true;
  await run(activate);
  assert.equal(items('p1')[0].enabled, true);
  assert.equal(items('p2')[0].globalInactive, false);
  assert.equal(items('p2')[0].enabled, false);
});

test('papelera: desvincula solo una excursión, conserva la tarifa histórica aunque se vuelva a vincular', async () => {
  const { actor, db, tx, global, current, items, target, archived, run } = await lifecycleFixture();
  const previous = items('p1')[1];
  await run({ action: 'unlink', targets: [target()], packageIds: ['p1'] });
  assert.equal(current().active, true);
  assert.equal(items('p1').length, 1);
  assert.equal(items('p2').length, 1);
  assert.equal(archived('p1')[0].deletion, undefined);
  await saveGlobalService(db, actor, saveGlobalSchema.parse({ id: global.id, version: current().version, service: airport,
    assignments: [{ packageId: 'p1', enabled: true, overrides: [] }] }));
  assert.notEqual(items('p1')[1].id, previous.id);
  const configs = await readAddonConfigs(db, tx, ['p1']);
  assert.equal(configs.get('p1')!.addonProviders?.find(t => t.addonId === previous.id)?.percent, 68.25);
  assert.equal(serviceIdentity(`pkg:p1:${previous.id}`, 'p1', configs), `global:${global.id}`);
  const { catalog } = addonSale();
  const rates = selectedAddonRates([{ source: 'manualExtra', label: airport.title }], 'p1', undefined, configs.get('p1')?.addonProviders,
    configs, { parties: catalog.parties, previous: [{ index: 0, label: airport.title, name: 'Bus', independent: true,
      addonId: previous.id, providerId: 'bus', percent: 65 }] });
  assert.equal(rates[0].percent, 68.25);
  assert.throws(() => validateNewServices([{ source: `pkg:p1:${previous.id}` }], 'p1', 'ARS', configs), /no está disponible/);
});

test('papelera: sin vínculos conserva un global inactivo y exige una eliminación vigente antes de purgar', async () => {
  const { db, records, actor } = addonDatabase();
  const global = await saveGlobalService(db, actor, saveGlobalSchema.parse({ service: { ...airport, active: false } }));
  const change = (input: unknown) => changeAddons(db, actor, lifecycleSchema.parse(input));
  const current = () => records.get(`globalAddons/${global.id}`) as DeletedGlobal;
  const trash = () => change({ action: 'trash', targets: [{ id: global.id, version: current().version, links: [] }] });
  await trash();
  const target = { id: global.id };
  const token = current().deletion!.token;
  await change({ action: 'restore', token, target });
  assert.equal(current().active, false);
  await trash();
  await assert.rejects(change({ action: 'purge', token, target }), /cambiaron/);
  const purge = () => change({ action: 'purge', token: current().deletion!.token, target });
  current().uses = 1;
  await assert.rejects(purge(), /usos registrados/);
  current().uses = 0;
  records.set('reservas/new', { selectedExtras: [{ source: `global:${global.id}` }] });
  await assert.rejects(purge(), /reservas o compras/);
  records.delete('reservas/new');
  await purge();
  assert.equal(current(), undefined);
});

test('papelera: restaura de forma atómica y bloquea la purga ante ventas archivadas, alias, pedidos y compras en curso', async () => {
  const { actor, db, records, key, items, target, local, archived, run, current } = await lifecycleFixture();
  await run({ action: 'trash', targets: [target(), local] });
  const request = { target: { id: current().id }, token: current().deletion!.token };
  await assert.rejects(saveGlobalService(db, actor, { service: airport, id: current().id, version: current().version }), /cambió/);
  records.get('paquetes/p2')!.moneda = 'USD';
  await assert.rejects(run({ action: 'restore', ...request }), /moneda/);
  assert.deepEqual(items('p1'), []);
  records.get('paquetes/p2')!.moneda = 'ARS';
  const linked = { packageId: 'p1', selectedExtras: [{ source: `packageAddon:${archived('p1')[0].item.id}` }] };
  for (const [path, record] of [
    ['reservationDeletionArchives/r', { financialSnapshot: linked }],
    ['checkoutIntents/i', linked], ['orders/o', { items: [linked] }],
    ['reservas/r', { packageId: 'p1', selectedExtras: [{ source: 'manualExtra', label: airport.title }] }],
    ['reservas/r', { packageId: 'p2', selectedExtras: [{ source: `catalog:p1:${archived('p1')[0].item.id}` }] }],
  ] as const) {
    records.set(path, record);
    await assert.rejects(run({ action: 'purge', ...request }), /reservas o compras/);
    records.delete(path);
    assert.ok(records.has(key));
  }
  await run({ action: 'purge', ...request });
  assert.equal(records.has(key), false);
  assert.deepEqual(records.get('packageOperations/p1')!.addonProviders, []);
  assert.equal(archived('p1').length, 1);
  const purgeLocal = { action: 'purge', target: { packageId: 'p1', addonId: 'old' }, token: archived('p1')[0].deletion!.token };
  records.set('reservas/r', { packageId: 'p1', selectedExtras: [{ source: 'packageAddon:old' }] });
  await assert.rejects(run(purgeLocal), /reservas o compras/);
  records.delete('reservas/r');
  await run(purgeLocal);
  assert.deepEqual(archived('p1'), []);
  await assert.rejects(run(purgeLocal), /cambiaron/);
});

test('globales: la transacción convierte, sincroniza precio y tarifa, y rechaza ediciones obsoletas', async () => {
  const { db, actor, records, item, tx } = addonDatabase();
  const convert = saveGlobalSchema.parse({ service: airport, convert: { packageId: 'p1', addonId: 'old', expected: conversionRevision(item) } });
  const created = await saveGlobalService(db, actor, convert);
  await assert.rejects(saveGlobalService(db, actor, convert), /ya está vinculado/);
  const update = saveGlobalSchema.parse({ id: created.id, version: 1, service: { ...airport, price: 120000, providers: [{ providerId: 'bus', percent: 75 }] } });
  await saveGlobalService(db, actor, update);
  await assert.rejects(saveGlobalService(db, actor, update), /cambió/);
  const origins = await readAddonConfigs(db, tx, ['p1', globalSourceId(created.id)]);
  assert.equal(origins.get('p1')?.addonProviders?.[0].percent, 75);
  assert.equal(origins.get(globalSourceId(created.id))?.addonProviders?.[0].percent, 75);
  assert.deepEqual(records.get('paquetes/p1')?.addons, [{ ...item, price: 120000, title: airport.title, scope: 'per_booking',
    exclusive: false, globalInactive: false, globalCurrency: 'ARS' }]);
  assert.ok(records.has(`commercialSyncJobs/excursion_${globalSourceId(created.id)}`));
  assert.ok(records.has('commercialSyncJobs/excursion_p1'));
  assert.ok([...records.keys()].some(key => key.startsWith('adminAuditEvents/')));
  await assert.rejects(saveGlobalService(db, actor, { ...update, version: 2, service: { ...airport, currency: 'USD' } }), /moneda/);
  const providers = Array.from({ length: 30 }, (_, i) => ({ providerId: `company-${i}`, percent: i + 0.25 }));
  for (const { providerId } of providers) records.set(`counterparties/${providerId}`, { active: true, kind: 'provider' });
  const many = await saveGlobalService(db, actor, { service: { ...airport, providers } });
  const event = [...records.values()].find(record => record.recordId === many.id);
  const changes = event?.changes as Array<{ field: string; after: typeof providers }>;
  assert.deepEqual(changes.filter(row => row.field.startsWith('providers')).flatMap(row => row.after), providers);
});

test('catálogo: vinculación múltiple, medios compartidos y excepciones locales sin exponer tarifas', async () => {
  const { db, actor, records } = addonDatabase();
  records.set('paquetes/p2', { titulo: 'Glaciar', moneda: 'ars' });
  records.set('packageOperations/p2', { hotels: [], providers: [], costsComplete: true, sellerHotelIds: ['h1'] });
  const service = { ...airport, description: 'Viaje de ida', image: 'https://example.test/photo.jpg', imageKey: 'photo.jpg' };
  const request = saveGlobalSchema.parse({ service, assignments: [
    { packageId: 'p1', enabled: true, overrides: [] },
    { packageId: 'p2', enabled: true, price: 90000, overrides: [{ providerId: 'bus', percent: 65 }] },
  ] });
  const created = await saveGlobalService(db, actor, request);
  const getPublic = (pkg: string) => records.get(`paquetes/${pkg}`)!.addons as LinkableAddon[];
  const getLink = () => (records.get('packageOperations/p2')!.addonLinks as AddonLink[])[0];
  const getRate = () => (records.get('packageOperations/p2')!.addonProviders as { percent: number }[])[0].percent;
  assert.equal(getPublic('p1').length, 2);
  assert.equal(getPublic('p1')[1].price, 100000);
  assert.equal(getPublic('p2')[0].price, 90000);
  assert.equal(getPublic('p2')[0].image, service.image);
  assert.equal(getPublic('p2')[0].description, service.description);
  assert.doesNotMatch(JSON.stringify(getPublic('p2')), /percent|providers|bus|overrides/);
  assert.equal(getRate(), 65);
  assert.deepEqual(records.get('packageOperations/p2')!.sellerHotelIds, ['h1']);
  assert.equal(getLink().globalId, created.id);
  getPublic('p1')[1].description = 'Solo ida, desde el hotel';
  const updated = await saveGlobalService(db, actor, saveGlobalSchema.parse({ id: created.id, version: 1,
    service: { ...service, description: 'Ida y vuelta', price: 125000 } }));
  assert.equal(getPublic('p1')[1].description, 'Solo ida, desde el hotel');
  assert.equal(getPublic('p2')[0].description, 'Ida y vuelta');
  assert.equal(getPublic('p1')[1].price, 125000);
  assert.equal(getPublic('p2')[0].price, 90000);
  const edit = { id: created.id, service: updated, version: updated.version };
  const assignment = { packageId: 'p2', enabled: false, overrides: [{ providerId: 'bus', percent: 0 }] };
  await assert.rejects(saveGlobalService(db, actor, saveGlobalSchema.parse({ ...edit, assignments: [assignment] })), /Cambiaron/);
  await saveGlobalService(db, actor, saveGlobalSchema.parse({ ...edit, assignments: [{ ...assignment, expected: assignmentRevision(getLink(), true) }] }));
  assert.equal(getPublic('p2').length, 1);
  assert.equal(getPublic('p2')[0].price, 125000);
  assert.equal(getPublic('p2')[0].enabled, false);
  assert.equal(getRate(), 0);
  assert.ok(records.has('commercialSyncJobs/excursion_p2'));
});

test('catálogo: un destino incompatible cancela toda la creación y se rechazan vínculos repetidos', async () => {
  const { db, actor, records } = addonDatabase();
  const assignments = ['p1', 'p2'].map(packageId => ({ packageId, enabled: true, overrides: [] }));
  const input = saveGlobalSchema.parse({ service: airport, assignments });
  assert.ok(!saveGlobalSchema.safeParse({ ...input, assignments: [...assignments, assignments[0]] }).success);
  assert.ok(!saveGlobalSchema.safeParse({ ...input, assignments: [{ ...assignments[0], overrides: [{ providerId: 'taxi', percent: 12 }] }] }).success);
  assert.ok(!globalAddonSchema.safeParse({ ...airport, image: 'data:image/png;base64,abc' }).success);
  records.set('paquetes/p2', { moneda: 'USD' });
  await assert.rejects(saveGlobalService(db, actor, input), /moneda/);
  records.set('paquetes/p2', { addons: Array.from({ length: 20 }, (_, i) => ({ id: `a${i}` })) });
  await assert.rejects(saveGlobalService(db, actor, input), /20 adicionales/);
  records.set('paquetes/p2', { addons: [{ title: airport.title.toUpperCase() }] });
  await assert.rejects(saveGlobalService(db, actor, input), /ese nombre/);
  assert.equal(records.size, 3);
});

test('catálogo: vincular un homónimo requiere revisión explícita y conserva el ID, los medios y la tarifa propia', async () => {
  const { db, actor, records } = addonDatabase();
  const item = { id: 'viejo', title: 'Traslado Aeropuerto', price: 95000, description: 'Desde el hotel',
    image: 'https://example.test/propia.jpg', enabled: false, exclusive: true };
  const terms = [{ addonId: item.id, providerId: 'bus', independent: true as const, percent: 65 }];
  records.set('paquetes/p1', { moneda: 'ARS', addons: [item] });
  records.set('packageOperations/p1', { addonProviders: terms, exclusiveAddonIds: [item.id] });
  const global = await saveGlobalService(db, actor, saveGlobalSchema.parse({ service: airport }));
  const edit = { service: airport, id: global.id, version: 1 };
  const row = { packageId: 'p1', price: 95000, enabled: false, overrides: [{ providerId: 'bus', percent: 65 }] };
  await assert.rejects(saveGlobalService(db, actor, saveGlobalSchema.parse({ ...edit, assignments: [row] })), /ese nombre/);
  const adopt = { addonId: item.id, expected: conversionRevision(item, terms) };
  await assert.rejects(saveGlobalService(db, actor, saveGlobalSchema.parse({ ...edit, assignments: [{ ...row, adopt: { ...adopt, expected: 'old' } }] })), /cambió/);
  await assert.rejects(saveGlobalService(db, actor, saveGlobalSchema.parse({ ...edit, service: { ...airport, title: 'Otro servicio' },
    assignments: [{ ...row, adopt }] })), /nombre/);
  await saveGlobalService(db, actor, saveGlobalSchema.parse({ ...edit, assignments: [{ ...row, adopt }] }));
  const addons = records.get('paquetes/p1')!.addons as LinkableAddon[];
  assert.equal(addons.length, 1);
  assert.equal(addons[0].id, item.id);
  assert.equal(addons[0].image, item.image);
  assert.equal(addons[0].description, item.description);
  assert.equal(addons[0].price, 95000);
  assert.equal(addons[0].enabled, false);
  assert.deepEqual(records.get('packageOperations/p1')!.exclusiveAddonIds, []);
  assert.deepEqual(records.get('packageOperations/p1')!.globalAddonIds, [global.id]);
  assert.equal((records.get('packageOperations/p1')!.addonProviders as typeof terms)[0].percent, 65);
  assert.ok(records.has('commercialSyncJobs/excursion_p1'));
});

test('catálogo: editar un exclusivo preserva la identidad, la tarifa habitual y los datos de otra excursión', async () => {
  const { db, actor, records, item } = addonDatabase();
  const local = { packageId: 'p1', addonId: item.id, expected: conversionRevision(item) };
  const service = { ...airport, providers: [], exclusive: true, independent: false, active: false };
  const input = saveLocalSchema.parse({ local, service });
  await saveLocalService(db, actor, input);
  const updated = (records.get('paquetes/p1')!.addons as LinkableAddon[])[0];
  assert.equal(updated.id, item.id);
  assert.equal(updated.enabled, false);
  assert.deepEqual(records.get('packageOperations/p1')!.exclusiveAddonIds, ['old']);
  assert.deepEqual(records.get('packageOperations/p1')!.addonProviders, []);
  await assert.rejects(saveLocalService(db, actor, input), /cambió/);
  const next = { ...local, expected: conversionRevision(updated) };
  await assert.rejects(saveLocalService(db, actor, saveLocalSchema.parse({ local: next, service: { ...service, providers: airport.providers } })), /proveedores/);
  await saveLocalService(db, actor, saveLocalSchema.parse({ local: next, service: { ...service, title: 'Nuevo título',
    independent: true, providers: airport.providers } }));
  assert.deepEqual(records.get('packageOperations/p1')!.addonProviders, [
    { addonId: 'old', providerId: 'bus', independent: true, percent: 80, title: 'Nuevo título', aliases: [airport.title] },
  ]);
  assert.ok(records.has('commercialSyncJobs/excursion_p1'));
  assert.ok(![...records.keys()].some(key => key.startsWith('globalAddons/')));
});

test('historial: cuenta vínculos y alias una vez por reserva, separa los manuales y recupera el precio unitario', () => {
  const configs = new Map([['p1', { addonLinks: [{ globalId: airport.id, addonId: 'old', version: 1 }],
    addonProviders: [{ addonId: 'old', title: airport.title, aliases: ['Traslado'], providerId: 'bus', percent: 75 }] }]]);
  const sale = { id: 'r1', packageId: 'p1', packageTitle: 'Excursión', currency: 'ars', people: 3, date: '2030-03-01',
    customerEmail: 'privado@example.test',
    selectedExtras: [{ source: 'manualExtra', code: 'manualExtra', label: 'Traslado' }, { source: 'global:airport' },
      { code: 'manualExtra', source: 'manualService', id: 'edited', label: 'Traslado', scope: 'per_person', amount: 6000000 }],
    operations: { addonProviders: [{ index: 2, addonId: 'manual:2', label: 'Traslado', name: 'Bus', providerId: 'bus', percent: 72.5, manual: true as const }] } };
  const history = addonHistory([sale, { id: 'r2', selectedExtras: [{ source: 'catalog:p1:old' }, { code: 'cocheCama' }] }], configs);
  assert.deepEqual(history.uses, { 'global:airport': 2 });
  assert.deepEqual(history.manual, [{ reservationId: 'r1', index: 2, packageId: 'p1', date: sale.date, packageTitle: 'Excursión',
    title: 'Traslado', price: 20000, currency: 'ARS', scope: 'per_person', providers: [{ providerId: 'bus', percent: 72.5 }] }]);
  assert.doesNotMatch(JSON.stringify(history), /privado/);
});

test('adicionales: el límite se aplica también al editar y se pueden quitar líneas históricas', () => {
  const { row, catalog } = addonSale();
  const manual = { source: 'manualService', label: 'Traslado', amount: 100, scope: 'per_booking' };
  const items = Array.from({ length: 20 }, () => manual);
  const sale = { ...row, selectedExtras: items, extrasTotalAmount: 2000, amountTotal: 8502000 };
  const change = { extras: [...items, manual], index: 20, removed: false, parties: catalog.parties, excursions: new Map([['p1', catalog.excursion!]]) };
  assert.throws(() => proposeAddonChange(sale, change, [], []), /hasta 20 adicionales/);
  const historical = { ...sale, selectedExtras: change.extras, extrasTotalAmount: 2100, amountTotal: 8502100 };
  assert.equal(proposeAddonChange(historical, { ...change, removed: true, extras: items }, [], []).update.amountTotal, sale.amountTotal);
});

test('adicionales históricos: descuento proporcional, costos independientes, hotel sobre la venta completa y excedentes', async () => {
  const { row, catalog } = addonSale();
  const initial = historicalAddonSale({ row, catalog });
  const full = reservationFinancials(initial, []);
  assert.deepEqual(full.providers.map(p => p.amount), [6375000, 4500000, 8000000]);
  assert.equal(full.result, 4125000);
  const payments = [p(2300000, 'cash', { movementType: 'discount' })];
  const ledger = [e('provider_payment', 7000000), e('provider_payment', 1000000, { counterpartyId: 'bus' })];
  const priced = initial;
  const finance = reservationFinancials(priced, payments, ledger);
  assert.equal(finance.result, 3712500);
  assert.deepEqual(finance.providers.map(p => p.amount), [5737500, 4050000, 7200000]);
  assert.equal(providerPaymentLimit(priced, finance, ledger, 's1', 'ARS'), 0);
  assert.equal(providerPaymentLimit(priced, finance, ledger, 'park', 'ARS'), 4050000);
  assert.equal(providerPaymentLimit(priced, finance, ledger, 'bus', 'ARS'), 6200000);
  const detail = buildFinanceReservationDetail({ reservation: priced, payments, ledger });
  assert.equal(detail.providers[0].paymentExcess, 1262500);
  assert.equal(detail.settlement?.payable, 10250000);
  const bucket = paymentCurrencyData({ ...data(), reservations: [priced], payments, ledger, counterparties: [...catalog.parties.values()] }, 'ARS');
  const filter = { view: 'proveedores' as const, party: '', vendor: '', query: '', excursion: '', from: '', to: '', grouped: false, extras: ['name:Traslado'] };
  const visible = paymentScope(bucket, filter).visible('all');
  assert.deepEqual(visible.rows.map(p => [p.counterpartyId, p.pending, p.netSale]), [['bus', 6200000, 9000000]]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await paymentWorkbook([bucket], filter, 'all', 'Todas', false));
  assert.match(JSON.stringify(book.worksheets.map(sheet => sheet.getSheetValues())), /Traslado · 80% al proveedor/);
  const serviceSheet = book.getWorksheet('2 Servicios por proveedor')!;
  assert.equal(serviceSheet.rowCount, 2);
  assert.deepEqual((serviceSheet.getRow(2).values as unknown[]).slice(7), [100000, 90000, '80%', 72000, 18000]);
  const settlement = new ExcelJS.Workbook();
  await settlement.xlsx.load(await baftravelLiquidationWorkbook(bucket.baftravelLiquidation.reservations, { period: 'Todas', currency: 'ARS' }));
  const services = settlement.getWorksheet('4 Servicios por proveedor')!;
  assert.equal(services.rowCount, 4);
  assert.equal([2, 3, 4].reduce((sum, i) => sum + Number(services.getCell(`K${i}`).value), 0), 37125);
  assert.equal(settlement.getWorksheet('1 Proveedores')!.getCell('M2').value, 12625);
  row.operations!.sellerHotelId = 'h1';
  const withHotel = historicalAddonSale({ row, catalog });
  assert.equal(reservationFinancials(withHotel, payments, ledger).hotelPayable, 2484000);
  catalog.excursion!.addonProviders![1].percent = 0;
  const changed = historicalAddonSale({ row, catalog });
  assert.equal(reservationFinancials(changed, payments, ledger).providers[2].amount, 0);
  assert.equal(buildFinanceReservationDetail({ reservation: changed, payments, ledger }).providers[2].paymentExcess, 1000000);
});

test('adicionales: un mismo proveedor conserva sus tarifas y descuenta el pago una sola vez', () => {
  const { row, catalog } = addonSale();
  catalog.excursion!.addonProviders![1].providerId = 's1';
  const ledger = [e('provider_payment', 6000000)];
  const priced = historicalAddonSale({ row, catalog });
  const detail = buildFinanceReservationDetail({ reservation: priced, payments: [], ledger });
  assert.equal(detail.providers.length, 2);
  assert.equal(detail.providers[0].cost, 14375000);
  assert.equal(detail.providers[0].payable, 8375000);
  assert.equal(detail.providers[0].services?.length, 2);
  assert.equal(detail.settlement?.result, 4125000);
  row.selectedExtras![1].source = 'catalog:other:bus';
  catalog.excursions = new Map([['other', { ...catalog.excursion!, addonProviders: [{ addonId: 'bus', providerId: 's1', percent: 40 }] }]]);
  assert.equal(reservationFinancials(liveCommercialRates(row, [], catalog), []).providers[0].amount, 13750000);
});

test('adicionales: valida porcentajes, redondea centavos y conserva el cálculo sin proveedor propio', () => {
  const { row, catalog } = addonSale();
  const terms = catalog.excursion!.addonProviders!;
  for (const percent of [-1, 100.01, 15.999]) {
    assert.equal(packageOperationsSchema.safeParse({ ...catalog.excursion, addonProviders: [{ ...terms[0], percent }] }).success, false);
  }
  assert.equal(packageOperationsSchema.safeParse(catalog.excursion).success, true);
  assert.deepEqual(distributeSale(101, [1, 1, 1]), [34, 34, 33]);
  assert.deepEqual(distributeSale(0, [0, 0]), [0, 0]);
  assert.equal(distributeSale(10, [-1, 2]), null);
  catalog.excursion!.addonProviders = [];
  const legacy = reservationFinancials(liveCommercialRates(row, [], catalog), []);
  assert.equal(legacy.providerCost, 17250000);
  assert.equal(legacy.result, 5750000);
});

test('adicionales mixtos: cada filtro muestra el proveedor correspondiente y el reintegro se reparte una vez', () => {
  const { row, catalog } = addonSale();
  catalog.excursion!.addonProviders = catalog.excursion!.addonProviders!.slice(1);
  const priced = historicalAddonSale({ row, catalog });
  const payments = [p(2300000, 'cash', { movementType: 'refund', status: 'refunded' })];
  const bucket = paymentCurrencyData({ ...data(), reservations: [priced], payments, counterparties: [...catalog.parties.values()] }, 'ARS');
  const byName = (name: string) => paymentScope(bucket, {
    view: 'proveedores', party: '', vendor: '', query: '', excursion: '', from: '', to: '', grouped: false, extras: [`name:${name}`],
  }).visible('all').rows.map(r => [r.counterpartyId, r.netSale, r.pending]);
  assert.deepEqual(byName('Entrada'), [['s1', 11700000, 8775000]]);
  assert.deepEqual(byName('Traslado'), [['bus', 9000000, 7200000]]);
  assert.equal(bucket.baftravelLiquidation.reservations[0].commission, 4725000);
});

test('000294: hotel y proveedor usan la venta neta con adicionales y descuento', () => {
  const reservation = r();
  Object.assign(reservation, { reservationCode: '000294', people: 1, amountTotal: 58000000,
    baseSubtotalAmount: 50000000, extrasTotalAmount: 8000000 });
  reservation.operations!.providers[0].rule = { type: 'percent', value: 10, currency: 'ARS' };
  reservation.operations!.commissions!.cash!.value = 5;
  const payments = [p(8000000, 'cash', { movementType: 'discount', status: 'recorded' })];
  const detail = buildFinanceReservationDetail({ reservation, payments, ledger: [] });
  assert.equal(detail.settlement?.total, 50000000);
  assert.equal(detail.settlement?.providerCost, 45000000);
  assert.equal(detail.settlement?.grossProfit, 5000000);
  assert.equal(detail.hotel?.commission, 2500000);
  assert.equal(detail.hotel?.payable, 2500000);
  assert.equal(detail.settlement?.payable, 47500000);
  assert.equal(detail.settlement?.result, 2500000);
  const paid = reservationFinancials(reservation, payments, [e('hotel_payment', 2100000)]);
  assert.equal(paid.hotelPayable, 400000);
  assert.equal(paid.result, 2500000);
});

test('el reparto por medio incluye los adicionales en el porcentaje y conserva el importe fijo', () => {
  const reservation = r();
  reservation.operations!.hotelCommissionParts = [
    { method: 'cash', share: 6000, rule: { type: 'percent', value: 10, currency: 'ARS' } },
    { method: 'card', share: 4000, rule: { type: 'per_booking', value: 50, currency: 'ARS' } },
  ];
  const finance = reservationFinancials(reservation, [p(25000, 'cash', { movementType: 'extra' }), p(20000)]);
  assert.equal(finance.netSale, 125000);
  assert.deepEqual(finance.commissionBreakdown.map(part => part.amount), [7500, 2000]);
  assert.equal(finance.hotelCommission, 9500);
  assert.equal(finance.hotelCommissionRetained, 7500);
  assert.equal(finance.hotelPayable, 2000);
});

test('000203: las comisiones de BAFT y del hotel usan la venta neta en detalle, reportes y Excel', async () => {
  const d = data();
  const reservation = d.reservations[0];
  Object.assign(reservation, { reservationCode: '000203', people: 15, amountTotal: 330000000,
    baseSubtotalAmount: 210000000, extrasTotalAmount: 120000000 });
  reservation.operations!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
  d.payments = [p(330000000)];
  const detail = buildFinanceReservationDetail({ reservation, payments: d.payments, ledger: [] });
  assert.equal(detail.settlement?.total, 330000000);
  assert.equal(detail.settlement?.extras, 120000000);
  assert.equal(detail.settlement?.payable, 264000000);
  assert.equal(detail.providers[0].cost, 264000000);
  assert.equal(detail.providers[0].commission, 66000000);
  assert.equal(detail.hotel?.commission, 33000000);
  assert.equal(detail.hotel?.receivable, 297000000);
  assert.equal(detail.settlement?.result, 33000000);
  const { reservations } = buildBaftravelLiquidation(d, 'ARS');
  assert.equal(summarizeBaftravelLiquidation(reservations).commission, 33000000);
  const report = buildReport(d, filters());
  assert.equal(report.summary.sales, 330000000);
  assert.equal(report.summary.margin, 33000000);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await baftravelLiquidationWorkbook(reservations, { currency: 'ARS', period: 'Todos' }));
  const sheet = workbook.worksheets[0];
  assert.deepEqual(['H5', 'I5', 'J5', 'W5'].map(cell => sheet.getCell(cell).value), [3300000, 2640000, 330000, 1200000]);
});

test('la migración audita el nuevo saldo con los adicionales sin volver a cobrar lo ya pagado', () => {
  const catalog = commercialCatalog();
  catalog.excursion!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
  const paid = e('provider_payment', 80000);
  const row = liveCommercialRates({ ...r(), amountTotal: 125000, extrasTotalAmount: 25000 }, [paid], catalog);
  row.operations!.providers[0].rateBasis = 'baft_commission';
  const names = new Map([['s1', 'Guía'], ['h1', 'Hotel 1']]);
  const before = commercialImpact(row, [], [paid], names);
  const current = liveCommercialRates(row, [paid], catalog);
  const after = commercialImpact(current, [], [paid], names);
  assert.deepEqual([before.costoProveedor, before.pendienteProveedor], [80000, 0]);
  assert.deepEqual([after.costoProveedor, after.pendienteProveedor], [100000, 20000]);
  assert.equal(after.pagadoProveedor, 80000);
  assert.equal(after.resultadoBAFT, before.resultadoBAFT! + 5000);
  assert.equal(after.comisiónBAFT, 25000);
  assert.deepEqual(liveCommercialRates(current, [paid], catalog), current);
  assert.equal(providerPaymentLimit(current, reservationFinancials(current, [], [paid]), [paid], 's1', 'ARS'), 20000);
  assert.equal(validateReservationProviderRate(current, [], [paid], 's1', catalog.excursion!.providers[0].rule).cost, 100000);
});

test('un pago anterior de 192.000 se conserva y deja 16.000 de excedente, sin habilitar otro pago', () => {
  const d = data();
  const row = d.reservations[0];
  Object.assign(row, { amountTotal: 22000000, baseSubtotalAmount: 14000000, extrasTotalAmount: 8000000 });
  row.operations!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
  row.operations!.providers[0].rateBasis = 'baft_commission_net_sale';
  row.operations!.commissions!.cash!.value = 8;
  d.payments = [p(22000000)];
  d.ledger = [e('provider_payment', 19200000)];
  const before = commercialImpact(row, d.payments, d.ledger, new Map());
  assert.deepEqual([before.costoProveedor, before.comisiónBAFT, before.resultadoBAFT], [19200000, 2800000, 1040000]);
  const f = reservationFinancials(row, d.payments, d.ledger);
  assert.deepEqual([f.providerCost, f.hotelCommission, f.result], [17600000, 1760000, 2640000]);
  assert.equal(providerPaymentLimit(row, f, d.ledger, 's1', 'ARS'), 0);
  const provider = buildBaftravelLiquidation(d, 'ARS').reservations[0].providers[0];
  assert.deepEqual([provider.paid, provider.paymentExcess, provider.status], [19200000, 1600000, 'review']);
  const dashboard = buildFinancialDashboard(d, 'ARS');
  const [payment] = buildProviderPaymentRows(dashboard.obligations, d.ledger, d.reservations, d.counterparties, 'ARS');
  assert.deepEqual([payment.pending, payment.paymentExcess, payment.status], [0, 1600000, 'review']);
});

test('el proveedor recibe la venta neta menos la comisión aun con ajustes, adicionales históricos y pagos parciales', () => {
  const reservation = r();
  reservation.amountTotal = 125000;
  reservation.referredBy = { vendorId: 'v1', vendorName: 'Ana', commissionAmount: 3000, commissionCurrency: 'ARS' };
  const payments = [
    p(70000),
    p(25000, 'cash', { movementType: 'extra', includedInTotal: true }),
    p(9000, 'cash', { movementType: 'extra' }),
    p(1500, 'cash', { movementType: 'adjustment' }),
    p(7000, 'cash', { movementType: 'extra', status: 'voided' }),
    p(2000, 'cash', { movementType: 'extra', correctedBy: 'another' }),
  ];
  const detail = () => buildFinanceReservationDetail({ reservation, payments, ledger: [] });
  const first = detail();
  assert.equal(first.settlement?.total, 135500);
  assert.equal(first.settlement?.extras, 34000);
  assert.equal(first.settlement?.providerCost, 115500);
  assert.equal(first.settlement?.result, 3450);
  delete reservation.baseSubtotalAmount;
  assert.deepEqual(detail().settlement, first.settlement);
  reservation.selectedExtras = [{ scope: 'per_person', amount: 12500 }];
  payments.splice(1, 1);
  assert.deepEqual(detail().settlement, first.settlement);
  payments.push(p(65500));
  assert.equal(reservationFinancials(reservation, payments).margin, 3450);
  reservation.operations!.providers = [];
  assert.equal(detail().settlement?.providerCost, 0);
  assert.equal(detail().settlement?.result, 84950);
});

test('marcar un servicio histórico habilita el mismo saldo en proveedores y liquidaciones sin generar pagos', () => {
  const d = data();
  d.counterparties = [...commercialCatalog().parties.values()];
  const reservation = d.reservations[0];
  const finance = () => reservationFinancials(reservation, d.payments, d.ledger);
  const provider = () => buildProviderPaymentRows(buildFinancialDashboard(d, 'ARS').obligations,
    d.ledger, d.reservations, d.counterparties, 'ARS')[0];
  const liquidation = () => buildBaftravelLiquidation(d, 'ARS').reservations[0].providers[0];
  assert.equal(provider().status, 'waiting');
  assert.equal(liquidation().status, 'waiting');
  assert.throws(() => providerPaymentLimit(reservation, finance(), [], 's1', 'ARS'), /servicio/);
  reservation.serviceExecutedAt = new Date('2026-11-06T03:00:00Z');
  assert.equal(provider().status, 'ready');
  assert.equal(liquidation().status, 'payable');
  assert.equal(providerPaymentLimit(reservation, finance(), [], 's1', 'ARS'), 80000);
  assert.equal(provider().paid, 0);
});

test('provider payment rows, totals, and Excel share the open balance, excluding reversals and other currencies', async () => {
  const d = data();
  const ready = d.reservations[0];
  ready.operations!.serviceExecuted = true;
  const settled = { ...ready, id: 'settled' };
  const waiting = { ...r(), id: 'waiting', operations: { ...r().operations!, serviceExecuted: false } };
  const review = { ...ready, id: 'review', operations: { ...ready.operations!,
    providers: ready.operations!.providers.map((provider) => ({ ...provider, providerId: 'removed' })),
  } };
  d.reservations = [waiting, settled, ready, review];
  d.ledger = [
    e('provider_payment', 5050),
    e('provider_payment', 3000, { id: 'undone' }),
    e('reversal', 3000, { reversalOf: 'undone', counterpartyId: 's1' }),
    e('provider_payment', 7000, { currency: 'USD' }),
    e('provider_payment', 80000, { reservationId: settled.id }),
    e('provider_payment', 1000, { reservationId: 'legacy' }),
  ];
  const dashboard = buildFinancialDashboard(d, 'ARS');
  const providers = [{ id: 's1', name: 'Guía', kind: 'provider' as const }];
  const rows = buildProviderPaymentRows(dashboard.obligations, d.ledger, d.reservations, providers, 'ARS');
  assert.deepEqual(rows.map(({ status, pending, paid }) => ({ status, pending, paid })), [
    { status: 'ready', pending: 74950, paid: 5050 },
    { status: 'review', pending: 80000, paid: 0 },
    { status: 'waiting', pending: 80000, paid: 0 },
    { status: 'settled', pending: 0, paid: 80000 },
    { status: 'historical', pending: null, paid: 1000 },
  ]);
  assert.deepEqual(providerPaymentTotals(rows), { payable: 74950, paid: 86050, waiting: 1, review: 1 });
  const settledRows = rows.filter(row => providerPaymentRowVisible(row, { state: 'settled' }));
  const historicalRows = rows.filter(row => providerPaymentRowVisible(row, { state: 'historical' }));
  assert.equal(settledRows.length, 1);
  assert.equal(historicalRows.length, 1);
  const history = [...settledRows, ...historicalRows];
  assert.equal(history[1].commission, null);
  assert.equal(groupProviderPayments(history)[0].commission, 20000);
  assert.equal(groupProviderPayments(history)[0].partial, true);
  assert.deepEqual(history.map(({ reservationId }) => reservationId), ['settled', 'legacy']);
  assert.deepEqual(history.filter(row => providerPaymentRowVisible(row, { to: settled.date })).map(row => row.reservationId), ['settled']);
  assert.equal(providerPaymentRowVisible(rows[0], { from: ready.date, to: ready.date, state: 'pending' }), true);
  assert.equal(providerPaymentRowVisible(rows[0], { from: '2099-01-01', state: 'pending' }), false);
  assert.deepEqual(providerPaymentTotals(history), { payable: 0, paid: 81000, waiting: 0, review: 0 });
  const pending = rows.filter((row) => providerPaymentRowVisible(row, { state: 'pending' }));
  assert.deepEqual(providerPaymentTotals(pending), { payable: 74950, paid: 5050, waiting: 1, review: 1 });
  assert.equal(providerPaymentLimit(ready, reservationFinancials(ready, d.payments, d.ledger), effectiveLedger(d.ledger), 's1', 'ARS'), 74950);
  assert.throws(() => providerPaymentLimit(waiting, reservationFinancials(waiting, d.payments, d.ledger), effectiveLedger(d.ledger), 's1', 'ARS'), /realizado/);
  const batch = { requestId: crypto.randomUUID(), currency: 'ARS', method: 'transfer', occurredAt: '2026-11-03T15:00:00Z' };
  const first = { reservationId: ready.id, counterpartyId: 's1', amount: 74950 };
  assert.equal(providerPaymentBatchSchema.safeParse({ ...batch, items: [first, { ...first, counterpartyId: 's2', reservationId: 'other' }] }).success, true);
  assert.equal(providerPaymentBatchSchema.safeParse({ ...batch, items: [first, { ...first, counterpartyId: 's2' }] }).success, true);
  assert.equal(providerPaymentBatchSchema.safeParse({ ...batch, items: [first, first] }).success, false);
  assert.equal(providerPaymentBatchSchema.safeParse({ ...batch, items: [first] }).success, false);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await providerPaymentsWorkbook(pending, {
    currency: 'ARS', provider: 'Todos', excursion: 'Todas', state: 'Con saldo o por revisar', query: '', warning: '',
  }));
  const [criteria, detail] = workbook.worksheets;
  const exportedCriteria = new Map();
  criteria.eachRow((row) => exportedCriteria.set(row.getCell(1).value, row.getCell(2).value));
  assert.match(exportedCriteria.get('Por pagar ahora'), /^\$\s*749,50$/);
  assert.match(exportedCriteria.get('Pagado'), /^\$\s*50,50$/);
  assert.equal(exportedCriteria.get('Filas sin realizar'), '1');
  assert.equal(exportedCriteria.get('Filas por revisar'), '1');
  assert.deepEqual(detail.getRows(2, 3)?.map((row) => [row.getCell('E').value, row.getCell('F').value, row.getCell('G').value]), [
    [749.5, 50.5, 'Pendiente de pago'],
    [800, 0, 'Por revisar'],
    [800, 0, 'Aún no habilitado'],
  ]);
  assert.match(detail.getCell('F2').numFmt, /0\.00/);
  assert.doesNotMatch(detail.getCell('E3').numFmt, /0\.00/);
});

test('hotel payment input and display preserve real cents', () => {
  const money = paymentMoneyFormatter('ARS');
  assert.match(money(8500000), /^\$\s*85\.000$/);
  assert.match(money(8500050), /^\$\s*85\.000,50$/);
  assert.equal(parseHotelSettlementAmount('85.000,50'), 8500050);
  assert.equal(parseHotelSettlementAmount('85000.5'), 8500050);
  assert.equal(parseHotelSettlementAmount('85.000'), 8500000);
  for (const value of ['', '0', '-1', '10,005', 'abc', '1,00,0']) assert.equal(parseHotelSettlementAmount(value), null);
});

test('provider rate corrections use the reservation cost base and cannot reduce an active paid balance', () => {
  const reservation = r();
  reservation.operations!.serviceExecuted = true;
  const settled = e('provider_payment', 10000);
  const reversed = e('provider_payment', 50000);
  const ledger = [settled, reversed, e('reversal', reversed.amount, { reversalOf: reversed.id, counterpartyId: 's1' })];
  const payments = [p(10000, 'cash', { movementType: 'discount' })];
  const rule = { type: 'percent', value: 20, currency: 'ARS' } as const;
  assert.deepEqual(validateReservationProviderRate(reservation, payments, ledger, 's1', rule), { netSale: 90000, cost: 72000, currency: 'ARS' });
  assert.throws(() => validateReservationProviderRate(reservation, payments, ledger, 's1', { ...rule, value: 90 }), /menor a lo ya pagado/);
  assert.equal(validateReservationProviderRate(reservation, payments, ledger, 's1', { ...rule, type: 'per_booking', value: 100 }).cost, 80000);
  assert.throws(() => validateReservationProviderRate(reservation, payments, ledger, 's1', { ...rule, type: 'per_person', currency: 'USD' }), /moneda de la reserva/);
  assert.throws(() => validateReservationProviderRate(reservation, payments, [...ledger, e('provider_payment', 500, { currency: 'USD' })], 's1', rule), /pagos vigentes.*otra moneda/);

  const expected = providerRatesRevision(reservation.operations);
  const zero = { providerId: 's1', rule: { ...rule, value: 0 }, source: 'manual', confirmZero: false, expected };
  assert.equal(reservationProviderRateSchema.safeParse(zero).success, false);
  assert.equal(reservationProviderRateSchema.safeParse({ ...zero, confirmZero: true }).success, false);
  assert.equal(reservationProviderRateSchema.safeParse({ ...zero, source: 'current', confirmZero: true }).success, true);
  reservation.operations!.providers[0].rule = zero.rule;
  assert.notEqual(providerRatesRevision(reservation.operations), expected);
  reservation.operations!.costsComplete = false;
  reservation.operations!.providers[0].zeroCostConfirmed = true;
  const report = buildBaftravelLiquidation({ ...data(), reservations: [reservation], ledger: [], payments }, 'ARS');
  assert.equal(report.reservations[0].providerCost, 90000);
  assert.equal(report.reservations[0].commission, -9000);
});

function settlementFixture() {
  const records = new Map<string, object>([
    ['counterparties/h1', { kind: 'hotel', name: 'Hotel 1', commissions: r().operations!.commissions }],
    ['reservas/r1', { ...r(), reservationCode: 'BAFT-01' }],
    ['reservas/r2', { ...r(), id: 'r2', reservationCode: 'BAFT-02' }],
    ['reservas/r1/payments/p1', p(100000)], ['reservas/r2/payments/p2', p(60000, 'cash', { reservationId: 'r2' })],
  ]);
  const updated: string[] = [];
  function collection(path: string) {
    return {
      collectionPath: path,
      doc: (id: string) => ref(`${path}/${id}`),
      where: (_field: string, _operator: string, reservationId: string) => ({ collectionPath: path, reservationId }),
    };
  }
  function ref(path: string) {
    return { path, id: path.split('/').at(-1)!, collection: (name: string) => collection(`${path}/${name}`) };
  }
  type Ref = ReturnType<typeof ref>;
  const snapshot = (document: Ref) => ({ ref: document, id: document.id, exists: records.has(document.path), data: () => records.get(document.path) });
  const db = { collection, runTransaction: async (run: (transaction: unknown) => Promise<void>) => {
    const writes: Array<() => void> = [];
    await run({
      get: async (target: Ref | { collectionPath: string; reservationId?: string }) => {
        assert.equal(writes.length, 0);
        if ('path' in target) return snapshot(target);
        return { docs: [...records].filter(([path, data]) => path.startsWith(`${target.collectionPath}/`)
          && (!target.reservationId || (data as LedgerEntry).reservationId === target.reservationId)).map(([path]) => snapshot(ref(path))) };
      },
      getAll: async (...targets: Ref[]) => targets.map(snapshot),
      create: (target: Ref, data: object) => writes.push(() => { assert.ok(!records.has(target.path)); records.set(target.path, data); }),
      update: (target: Ref, patch: Record<string, unknown>) => writes.push(() => {
        updated.push(target.path);
        const reservation = records.get(target.path) as BusinessReservation;
        for (const [key, value] of Object.entries(patch)) {
          if (key.startsWith('referredBy.')) Object.assign(reservation.referredBy!, { [key.slice(11)]: value });
        }
        if ('operations.commissions' in patch) reservation.operations!.commissions = patch['operations.commissions'] as NonNullable<BusinessReservation['operations']>['commissions'];
      }),
    });
    writes.forEach((write) => write());
  } } as unknown as Firestore;

  const ledger = () => [...records].filter(([path]) => path.startsWith('operationsLedger/')).map(([, entry]) => entry as LedgerEntry);
  return { records, db, updated, ledger };
}

function bonusSale() {
  const reservation = r();
  reservation.amountTotal = reservation.baseSubtotalAmount = 44000000;
  reservation.operations!.sellerHotelId = '';
  reservation.operations!.commissions = null;
  reservation.operations!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
  reservation.referredBy = { vendorId: 'v1', vendorName: 'Ana', commissionAmount: 4400000, commissionType: 'percent',
    commissionValue: 10, commissionCurrency: 'ars', payoutStatus: 'accrued' };
  reservation.vendorBonusPercent = 10;
  return reservation;
}

test('plus del referido sobre la ganancia bruta antes de ambas comisiones, con y sin hotel', async () => {
  const sale = bonusSale();
  const d = { ...data(), reservations: [sale], payments: [p(sale.amountTotal)] };
  const liquidation = () => buildBaftravelLiquidation(d, 'ARS').reservations[0];
  const row = liquidation();
  assert.equal(row.providerCost, 35200000);
  assert.equal(row.vendor?.bonusBase, 8800000);
  assert.equal(row.vendor?.bonusAmount, 880000);
  assert.equal(row.vendor?.amount, 5280000);
  assert.equal(row.commission, 3520000);
  assert.equal(buildReport(d, filters()).summary.margin, row.commission);
  assert.equal(buildFinanceReservationDetail({ reservation: sale, ledger: [], payments: d.payments }).referral?.payable, 5280000);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await baftravelLiquidationWorkbook([row], { period: '2026', currency: 'ARS' }));
  const sheet = workbook.getWorksheet('3 Vendedores')!;
  assert.equal(sheet.getCell('F2').value, 52800);
  assert.equal(sheet.getCell('M2').value, 88000);
  assert.equal(sheet.getCell('N2').value, 8800);
  sale.operations!.sellerHotelId = 'h1';
  sale.operations!.commissions = r().operations!.commissions;
  assert.equal(liquidation().commission, -880000);
  assert.equal(liquidation().vendor?.bonusAmount, 880000);
  sale.referredBy!.payoutStatus = 'paid';
  assert.equal(liquidation().vendor?.paid, 4400000);
  assert.equal(liquidation().vendor?.bonusAmount, 0);
  sale.referredBy!.payoutStatus = 'pending';
  sale.vendorBonusPercent = 12.35;
  assert.equal(liquidation().vendor?.status, 'waiting');
  assert.equal(liquidation().vendor?.bonusAmount, 1086800);
  sale.referredBy!.commissionCurrency = 'USD';
  assert.equal(liquidation().commission, null);
  assert.equal(liquidation().vendor?.payable, null);
  delete sale.referredBy;
  assert.equal(liquidation().vendor, null);
  assert.equal(liquidation().commission, 4400000);
});

test('pago a vendedor: revalida el plus y los parciales, concilia centavos y congela solo al saldar', async () => {
  const { db, records, ledger } = settlementFixture();
  const sale = bonusSale();
  const catalog = commercialCatalog();
  catalog.excursion!.providers[0].rule = sale.operations!.providers[0].rule!;
  records.set('packageOperations/p1', catalog.excursion!);
  records.set('counterparties/s1', catalog.parties.get('s1')!);
  records.set('reservas/r1', sale);
  records.set('vendors/v1', { bonusPercent: 10 });
  const item = { reservationId: 'r1', counterpartyId: 'v1', amount: 2000001, expectedBalance: 5280000,
    parts: [{ method: 'transfer', amount: 2000000 }, { method: 'cash', amount: 1 }] };
  const input = { requestId: crypto.randomUUID(), method: 'transfer', currency: 'ARS', items: [item],
    occurredAt: '2026-11-03T15:00:00Z', note: 'Anticipo', receiptUrl: 'https://example.test/pago.pdf' };
  const post = (body: unknown) => {
    const parsed = vendorPaymentBatchSchema.parse(body);
    return recordSettlementBatch(db, 'admin', { ...parsed, kind: 'vendor_payment', receiptUrl: parsed.receiptUrl! }, parsed);
  };
  assert.equal(vendorPaymentBatchSchema.safeParse({ ...input, items: [item, item] }).success, false);
  await assert.rejects(post({ ...input, currency: 'USD' }), /moneda/);
  await assert.rejects(post({ ...input, items: [{ ...item, counterpartyId: 'h1' }] }), /referido/);
  sale.referredBy!.payoutStatus = 'pending';
  await assert.rejects(post(input), /habilitada/);
  sale.referredBy!.payoutStatus = 'accrued';
  await post(input);
  await post(input);
  assert.equal(ledger().length, 2);
  assert.equal(sale.referredBy!.paidAmount, 2000001);
  const load = () => buildBaftravelLiquidation({ ...data(), reservations: [sale], ledger: ledger() }, 'ARS').reservations[0];
  assert.equal(load().vendor?.status, 'partial');
  assert.equal(load().vendor?.payable, 3279999);
  records.set('vendors/v1', { bonusPercent: 5 });
  const rest = { ...input, requestId: crypto.randomUUID(), items: [{ ...item, parts: undefined, expectedBalance: 3279999, amount: 3279999 }] };
  await assert.rejects(post(rest), /saldo cambió/);
  await post({ ...rest, items: [{ ...rest.items[0], expectedBalance: 2839999, amount: 2839999 }] });
  assert.equal(sale.referredBy!.payoutStatus, 'paid');
  assert.equal(load().vendor?.paid, 4840000);
  assert.equal(load().vendor?.bonusPercent, 5);
  assert.equal(load().vendor?.payable, 0);
  assert.equal(load().commission, 3960000);
  await assert.rejects(post({ ...input, requestId: crypto.randomUUID() }), /habilitada/);
  const entries = ledger().map((entry, i) => ({ ...entry, id: `entry-${i}` }));
  entries.push(e('reversal', 1, { reversalOf: 'entry-1', counterpartyId: 'v1' }));
  sale.referredBy!.paidAmount = 4839999;
  sale.referredBy!.payoutStatus = 'accrued';
  delete sale.referredBy!.payoutSnapshot;
  sale.vendorBonusPercent = 5;
  const detail = buildFinanceReservationDetail({ reservation: sale, ledger: entries, payments: [] });
  assert.equal(detail.referral?.payable, 1);
  assert.equal(detail.settlement?.result, 3960000);
  sale.vendorBonusPercent = 0;
  const excess = buildFinanceReservationDetail({ reservation: sale, ledger: entries, payments: [] });
  assert.equal(excess.referral?.paymentExcess, 439999);
  assert.equal(excess.referral?.payable, null);
});

test('partial provider payments validate the live balance, preserve receipts and retry all methods atomically', async () => {
  const { records, db, updated, ledger } = settlementFixture();
  const catalog = commercialCatalog();
  records.set('packageOperations/p1', catalog.excursion!);
  records.set('counterparties/s1', catalog.parties.get('s1')!);
  const reservation = r();
  reservation.operations!.serviceExecuted = true;
  records.set('reservas/r1', reservation);
  const item = { counterpartyId: 's1', reservationId: 'r1', amount: 12001, expectedBalance: 84000,
    parts: [{ method: 'transfer', amount: 10000 }, { method: 'cash', amount: 2001 }] };
  const input = { requestId: crypto.randomUUID(), currency: 'ARS', occurredAt: '2026-11-03T15:00:00Z',
    method: 'transfer', note: 'Parcial', receiptUrl: 'https://example.test/parcial.pdf', items: [item] };
  for (const patch of [{ amount: 12000 }, { expectedBalance: 10000 }, { parts: [item.parts[0], item.parts[0]] }]) {
    assert.equal(providerPaymentBatchSchema.safeParse({ ...input, items: [{ ...item, ...patch }] }).success, false);
  }
  const post = (body: typeof input) => {
    const parsed = providerPaymentBatchSchema.parse(body);
    return recordSettlementBatch(db, 'admin@example.test', { ...parsed, kind: 'provider_payment', receiptUrl: parsed.receiptUrl! }, parsed);
  };
  await assert.rejects(post({ ...input, items: [{ ...item, expectedBalance: 80000 }] }), /El saldo cambió/);
  await assert.rejects(post({ ...input, currency: 'USD' }), /moneda/);
  assert.deepEqual(ledger(), []);
  await post(input);
  await post(input);
  assert.deepEqual(updated, ['reservas/r1']);
  assert.deepEqual(ledger().map(({ method, amount, receiptUrl }) => [method, amount, receiptUrl]), [
    ['transfer', 10000, input.receiptUrl], ['cash', 2001, input.receiptUrl],
  ]);
  await assert.rejects(post({ ...input, requestId: crypto.randomUUID() }), /El saldo cambió/);
  await assert.rejects(post({ ...input, note: 'Otra referencia' }), /ya fue registrado/);
});

test('hotel batch rejects a changed balance atomically and retries without duplicate movements', async () => {
  const { records, db, updated, ledger } = settlementFixture();
  const input = {
    requestId: crypto.randomUUID(), kind: 'hotel_receipt' as const, counterpartyId: 'h1', currency: 'ARS',
    occurredAt: '2026-11-03T15:00:00Z', method: 'cash', note: 'Recepción parcial', receiptUrl: 'https://example.test/lote.pdf',
    items: [{ reservationId: 'r1', amount: 12550, expectedBalance: 90000 }, { reservationId: 'r2', amount: 50000, expectedBalance: 50000 }],
  };
  assert.equal(hotelPaymentBatchSchema.safeParse(input).success, true);
  assert.equal(hotelPaymentBatchSchema.safeParse({ ...input, method: 'transfer' }).success, true);
  assert.equal(hotelPaymentBatchSchema.safeParse({ ...input, method: 'card' }).success, false);
  assert.equal(hotelPaymentBatchSchema.safeParse({ ...input, items: [input.items[0], input.items[0]] }).success, false);
  const post = (body: typeof input) => recordSettlementBatch(db, 'admin@example.test', {
    ...body, items: body.items.map((item) => ({ ...item, counterpartyId: body.counterpartyId })),
  }, body);
  await assert.rejects(post({ ...input, items: [input.items[0], { ...input.items[1], expectedBalance: 50100 }] }), /BAFT-02.*El saldo cambió/);
  assert.deepEqual(ledger(), []);
  assert.deepEqual(updated, []);
  await post(input);
  await post(input);
  assert.deepEqual(updated, ['reservas/r1', 'reservas/r2']);
  assert.deepEqual(ledger().map(({ reservationId, amount, receiptUrl }) => [reservationId, amount, receiptUrl]), [
    ['r1', 12550, input.receiptUrl], ['r2', 50000, input.receiptUrl],
  ]);
  await assert.rejects(post({ ...input, note: 'Referencia distinta' }), /ya fue registrado/);

  const mixed = { ...input, requestId: crypto.randomUUID(), items: [{ reservationId: 'r1', amount: 1000, expectedBalance: 77450,
    parts: [{ method: 'transfer' as const, amount: 650 }, { method: 'cash' as const, amount: 350 }] }] };
  assert.equal(hotelPaymentBatchSchema.safeParse(mixed).success, true);
  assert.equal(hotelPaymentBatchSchema.safeParse({ ...mixed, items: [{ ...mixed.items[0], amount: 999 }] }).success, false);
  await post(mixed);
  await post(mixed);
  assert.deepEqual(ledger().slice(2).map(({ method, amount }) => [method, amount]), [['transfer', 650], ['cash', 350]]);

  records.set('counterparties/h1', commercialCatalog().parties.get('h1')!);
  records.set('reservas/r3', { ...r(), id: 'r3', reservationCode: 'BAFT-03' });
  records.set('reservas/r3/payments/p3', p(100000, 'cash', { reservationId: 'r3' }));
  const open = { ...input, requestId: crypto.randomUUID(), items: [{ reservationId: 'r3', amount: 1000, expectedBalance: 90000 }] };
  await assert.rejects(post(open), /BAFT-03.*El saldo cambió/);
  await post({ ...open, items: [{ ...open.items[0], expectedBalance: 85000 }] });
  records.set('counterparties/h1', { kind: 'hotel', name: 'Hotel 1', commissions: { cash: { type: 'percent', value: 25, currency: 'ARS' } } });
  await assert.rejects(post({ ...open, requestId: crypto.randomUUID(), items: [{ ...open.items[0], expectedBalance: 84000 }] }), /El saldo cambió/);
  await post({ ...open, requestId: crypto.randomUUID(), items: [{ ...open.items[0], expectedBalance: 74000 }] });
});

test('a split payment preserves cents across payment methods and reservation totals', () => {
  const parts = allocatePayment(10001, [{ method: 'cash', share: 5000 }, { method: 'transfer', share: 5000 }]);
  assert.deepEqual(parts, [{ method: 'cash', amount: 5001 }, { method: 'transfer', amount: 5000 }]);
  const allocated = distributeSettlement([1, 10000], parts);
  assert.deepEqual(allocated, [[{ method: 'cash', amount: 1 }], [{ method: 'cash', amount: 5000 }, { method: 'transfer', amount: 5000 }]]);
});

test('financial corrections split real movements without changing the original or exceeding settled balances', () => {
  const now = new Date('2026-12-11T17:30:00Z');
  const payment: FinanceDetailPayment = { ...p(100000, 'cash', { id: 'paid' }), source: 'manual' };
  const delivery = e('hotel_receipt', 50000, { id: 'receipt', method: 'cash' });
  const reservation = r();
  const correction = { reservationId: reservation.id, requestId: crypto.randomUUID(), reason: 'Medio correcto' };
  const edit = { movementId: delivery.id, occurredOn: '2026-11-03', reference: 'Orden 1', note: 'Prueba', receiptUrl: '' };
  const input: FinancialCorrection = { ...correction, edit: { ...edit, kind: 'ledger',
    parts: [{ method: 'cash', amount: 20000 }, { method: 'transfer', amount: 30000 }] } };
  const result = planFinancialCorrection({ reservation, payments: [payment], ledger: [delivery] }, input, now);
  assert.equal(result.preview.before.hotelReceivable, 40000);
  assert.equal(result.preview.after.hotelReceivable, 40000);
  assert.equal(result.reversal?.reversalOf, delivery.id);
  assert.ok(result.movementParts.every((entry) => entry.correctsMovementId === delivery.id));
  assert.deepEqual(effectiveLedger(result.next.ledger).map(({ method, amount }) => [method, amount]), [['cash', 20000], ['transfer', 30000]]);
  assert.equal(delivery.method, 'cash');

  const passenger: FinancialCorrection = { ...correction, edit: { ...edit, kind: 'passenger', movementId: payment.id,
    parts: [{ method: 'cash', amount: 60000 }, { method: 'card', amount: 40000 }] } };
  const replacement = planFinancialCorrection({ reservation, payments: [payment], ledger: [] }, passenger, now);
  assert.deepEqual(replacement.paymentParts.map(({ collectedBy }) => collectedBy), ['hotel', 'baft']);
  assert.equal(replacement.preview.before.passenger, replacement.preview.after.passenger);
  assert.throws(() => planFinancialCorrection({ reservation, payments: [payment], ledger: [e('hotel_receipt', 75000)] }, passenger, now), /por encima del saldo/);
  assert.throws(() => planFinancialCorrection({ reservation, payments: [{ ...payment, source: 'mercadopago' }], ledger: [] }, passenger, now), /no admite correcciones/);

  reservation.operations!.commissions!.deposit = { type: 'per_booking', value: 40, currency: 'ARS' };
  const commission: FinancialCorrection = { ...correction, edit: { kind: 'commission', parts: [
    { method: 'cash', share: 5000, rule: null },
    { method: 'transfer', share: 5000, rule: null },
  ] } };
  const split = planFinancialCorrection({ reservation, payments: [payment], ledger: [] }, commission, now);
  assert.deepEqual(split.preview.commission.map(({ amount }) => amount), [5000, 2000]);
  assert.equal(split.preview.newAmount, 7000);
  assert.equal(reservationFinancials(split.next.reservation, [payment], []).hotelCommissionRetained, 5000);
});

test('liquidations and Dashboard use registered supplier costs without requiring cost confirmation', () => {
  const d = data();
  const valid = r();
  valid.operations!.costsComplete = false;
  const noCost = r();
  noCost.id = 'no-cost';
  noCost.operations!.costsComplete = false;
  noCost.operations!.providers = [];
  const legacyNoCost = r();
  legacyNoCost.id = 'legacy-no-cost';
  legacyNoCost.operations!.providers = [];
  const zeroCost = r();
  zeroCost.id = 'zero-cost';
  zeroCost.operations!.providers[0].rule!.value = 0;
  const unconfirmedZero = r();
  unconfirmedZero.id = 'unconfirmed-zero';
  unconfirmedZero.operations!.providers[0].rule!.value = 0;
  unconfirmedZero.operations!.costsComplete = false;
  const foreignCost = r();
  foreignCost.id = 'foreign-cost';
  foreignCost.operations!.providers[0].rule!.currency = 'USD';
  const unidentifiedCurrency = r();
  unidentifiedCurrency.id = 'unknown-currency';
  d.reservations = [valid, noCost, legacyNoCost, zeroCost, foreignCost, unidentifiedCurrency];
  d.payments.push(p(1000, 'cash', { reservationId: unidentifiedCurrency.id, currency: '' }));

  const rows = new Map(buildBaftravelLiquidation(d, 'ARS').reservations.map((row) => [row.reservationId, row]));
  assert.equal(rows.get(valid.id)?.commission, 10000);
  assert.equal(rows.get(valid.id)?.providerCost, 80000);
  assert.equal(rows.get(valid.id)?.commissionReviewReason, null);
  assert.equal(buildReport({ ...d, reservations: [valid] }, filters()).summary.margin, 10000);
  for (const reservation of [noCost, legacyNoCost]) {
    assert.equal(rows.get(reservation.id)?.providerCost, 0);
    assert.equal(rows.get(reservation.id)?.commission, 90000);
    assert.equal(rows.get(reservation.id)?.commissionReviewReason, null);
  }
  assert.equal(rows.get(zeroCost.id)?.commission, -10000);
  assert.equal(rows.get(zeroCost.id)?.providerCost, 100000);
  const provisional = buildBaftravelLiquidation({ ...d, reservations: [unconfirmedZero] }, 'ARS').reservations[0];
  assert.equal(provisional.providerCost, null);
  assert.equal(provisional.commission, null);
  assert.equal(provisional.commissionReviewReason, 'Comisión cero de BAFT sin confirmar');
  assert.equal(rows.get(foreignCost.id)?.commission, null);
  assert.equal(rows.get(foreignCost.id)?.commissionReviewReason, 'Costo de proveedor inválido o en otra moneda');
  assert.equal(rows.get(unidentifiedCurrency.id)?.commission, null);
  assert.equal(rows.get(unidentifiedCurrency.id)?.commissionReviewReason, 'Movimiento sin moneda válida');

  const report = buildReport(d, filters());
  assert.equal(report.summary.margin, null);
  assert.equal(report.summary.missingProviderCosts, 2);
  const details = report.sections.find((section) => section.title === 'Detalle de reservas')!.rows;
  assert.equal(details[1]['Costo proveedores'], 'Sin costo de proveedor cargado');
  assert.equal(details[1].Margen, null);
  assert.equal(details[3]['Costo proveedores'], 100000);
  assert.equal(details[3]['Comisión bruta de BAFT'], 0);
});

test('liquidaciones descuenta solo las partes asignadas, independientemente del servicio y los pagos', async () => {
  const d = data();
  d.counterparties = [...commercialCatalog().parties.values()];
  const reservation = d.reservations[0];
  const operations = reservation.operations!;
  operations.sellerHotelId = '';
  operations.commissions = null;
  const load = () => buildBaftravelLiquidation(d, 'ARS').reservations[0];
  const waiting = load();
  assert.equal(waiting.hotel, null);
  assert.equal(waiting.providers[0].status, 'waiting');
  assert.equal(waiting.commission, 20000);
  assert.equal(summarizeBaftravelLiquidation([waiting]).payable, 0);
  operations.serviceExecuted = true;
  assert.equal(summarizeBaftravelLiquidation([load()]).payable, 80000);
  assert.equal(load().commission, waiting.commission);
  d.ledger.push(e('provider_payment', 80000));
  assert.equal(load().providers[0].status, 'settled');
  assert.equal(load().commission, waiting.commission);

  d.ledger = [];
  operations.providers = [];
  assert.equal(load().commission, 100000);
  reservation.referredBy = { vendorId: 'v1', vendorName: 'Vendedora', commissionAmount: 5000, commissionCurrency: 'ARS', payoutStatus: 'paid' };
  const direct = load();
  assert.equal(direct.commission, 95000);
  assert.equal(direct.commissionNeedsReview, false);
  const totals = summarizeBaftravelLiquidation([direct]);
  assert.equal(totals.commission, 95000);
  assert.equal(totals.needsReview, 0);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await baftravelLiquidationWorkbook([direct], { currency: 'ARS', period: 'Todos' }));
  assert.equal(workbook.worksheets[0].getCell('I5').value, 0);
  assert.equal(workbook.worksheets[0].getCell('J5').value, 950);
});

test('liquidation reconciles all counterparties without subtracting retained commission or paid amounts twice', async () => {
  const d = data();
  const reservation = d.reservations[0];
  reservation.reservationCode = 'BAFT-001';
  reservation.referredBy = {
    vendorId: 'v1', vendorName: 'Vendedora de prueba', commissionType: 'percent', commissionValue: 5,
    commissionAmount: 5000, commissionCurrency: 'ars', payoutStatus: 'accrued',
  };
  const party = { active: true, taxId: '', email: '', phone: '', contact: '', address: '', notes: '', commissions: {} };
  d.counterparties = [{ ...party, id: 'h1', kind: 'hotel', name: 'Hotel 1' }, { ...party, id: 's1', kind: 'provider', name: 'Guía' }];
  d.payments = [p(60000), p(40000, 'transfer')];
  const reversed = e('provider_payment', 6000, { occurredAt: '2026-11-09T12:00:00-03:00' });
  d.ledger = [
    e('provider_payment', 5000), reversed, e('reversal', 6000, { reversalOf: reversed.id }),
    e('hotel_payment', 2000), e('hotel_receipt', 8000),
    e('offset', 1000, { offsetSide: 'payable' }), e('offset', 3000, { offsetSide: 'receivable' }),
  ];
  const load = () => buildBaftravelLiquidation(d, 'ARS').reservations[0];
  const row = load();
  assert.equal(row.commission, 5000);
  assert.deepEqual([row.providers[0].paid, row.providers[0].payable, row.providers[0].status, row.providers[0].paymentDate], [5000, 75000, 'partial', '2026-11-03']);
  assert.deepEqual([row.hotel?.amount, row.hotel?.paid, row.hotel?.retained, row.hotel?.payable, row.hotel?.receivable], [10000, 2000, 7000, 0, 42000]);
  assert.deepEqual([row.vendor?.amount, row.vendor?.paid, row.vendor?.payable, row.vendor?.status], [5000, 0, 5000, 'payable']);
  const totals = summarizeBaftravelLiquidation([row]);
  assert.deepEqual([totals.payable, totals.providersPayable, totals.hotelsPayable, totals.vendorsPayable], [80000, 75000, 0, 5000]);
  assert.equal(summarizeBaftravelLiquidation([row]).receivable, 42000);
  const criteria = { hotel: '', vendor: 'v1', excursion: '', from: '', to: '', state: 'payable' };
  assert.equal(matchesLiquidationFilters(row, criteria), true);
  assert.equal(matchesLiquidationFilters(row, { ...criteria, vendor: 'different' }), false);
  assert.equal(matchesLiquidationFilters(row, { ...criteria, state: 'settled' }), false);

  reservation.referredBy.payoutStatus = 'paid';
  reservation.referredBy.payoutAt = '2026-11-06T12:00:00-03:00';
  const after = load();
  assert.equal(after.commission, row.commission);
  assert.deepEqual([after.vendor?.paid, after.vendor?.payable, after.vendor?.paymentDate], [5000, 0, '2026-11-06']);
  assert.equal(summarizeBaftravelLiquidation([after]).payable, 75000);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await baftravelLiquidationWorkbook([after], { currency: 'ARS', period: 'Todos los períodos' }));
  assert.equal(workbook.worksheets[0].getCell('J5').value, 50);
  const providerSheet = workbook.getWorksheet('1 Proveedores')!;
  assert.equal(providerSheet.getCell('F2').value, 200);
  assert.equal(providerSheet.getCell('G2').value, 800);
  assert.equal(workbook.worksheets[0].getCell('P5').value, 420);
  const sellerSheet = workbook.getWorksheet('3 Vendedores')!;
  assert.equal(sellerSheet.getCell('F2').value, 50);
  assert.equal(sellerSheet.getCell('G2').value, 50);
  assert.equal(sellerSheet.getCell('J2').value, '06/11/2026');

  reservation.referredBy.commissionCurrency = 'USD';
  const different = load();
  assert.equal(different.commission, null);
  assert.equal(different.vendor?.status, 'review');
  assert.match(different.commissionReviewReason!, /vendedor/);
});

test('finance detail reconciles a reservation with reversals, two-sided offsets and passenger payments', () => {
  const d = data();
  const reservation = d.reservations[0];
  d.ledger = [
    e('provider_payment', 5000, { id: 'provider-paid' }),
    e('provider_payment', 3000, { id: 'provider-reversed', receiptUrl: 'https://example.test/receipt.pdf' }),
    e('reversal', 3000, { reversalOf: 'provider-reversed', note: 'Movimiento duplicado' }),
    e('hotel_payment', 2000),
    e('hotel_receipt', 5000, { method: 'cash' }),
    e('offset', 1000, { offsetSide: 'payable', pairedReservationId: 'r2' }),
    e('offset', 3000, { offsetSide: 'receivable', pairedReservationId: 'r3' }),
  ];
  const detail = buildFinanceReservationDetail({
    reservation, payments: d.payments, ledger: d.ledger, relatedCodes: new Map([['r2', 'BAFT-002'], ['r3', 'BAFT-003']]),
  });
  const dashboard = buildFinancialDashboard(d, 'ARS').obligations;
  assert.equal(detail.sale?.totalPaid, 100000);
  assert.equal(detail.sale?.balance, 0);
  assert.equal(detail.passengerMovements[0].collector, 'Hotel 1');
  assert.equal(detail.providers[0].paid, 5000);
  assert.equal(detail.providers[0].payable, dashboard.find((row) => row.type === 'provider')?.payable);
  assert.equal(detail.hotel?.paid, 2000);
  assert.equal(detail.hotel?.received, 5000);
  assert.equal(detail.hotel?.retained, 7000);
  assert.equal(detail.hotel?.compensatedPayable, 1000);
  assert.equal(detail.hotel?.compensatedReceivable, 3000);
  assert.equal(detail.hotel?.payable, dashboard.find((row) => row.type === 'hotel')?.payable);
  assert.equal(detail.hotel?.receivable, dashboard.find((row) => row.type === 'hotel')?.receivable);
  assert.equal(detail.settlement?.payable, 75000);
  assert.equal(detail.settlement?.result, 10000);
  assert.equal(detail.hotel?.receivable, 85000);
  const reversed = detail.movements.find((movement) => movement.id === 'provider-reversed');
  assert.equal(reversed?.reversal?.note, 'Movimiento duplicado');
  assert.equal(reversed?.receiptUrl, 'https://example.test/receipt.pdf');
  assert.equal(detail.movements.find((movement) => movement.offsetSide === 'payable')?.pairedReservationCode, 'BAFT-002');
});

test('el detalle separa el resultado de la venta de los saldos a pagar y cobrar', () => {
  const reservation = r();
  reservation.referredBy = { vendorId: 'v1', vendorName: 'Ana', commissionType: 'fixed', commissionValue: 50,
    commissionAmount: 5000, commissionCurrency: 'ARS', payoutStatus: 'pending' };
  const payments = [p(40000), p(60000, 'transfer')];
  const ledger = [e('provider_payment', 50000)];
  const load = () => buildFinanceReservationDetail({ reservation, payments, ledger });
  const detail = load();
  assert.equal(detail.settlement?.total, 100000);
  assert.equal(detail.settlement?.result, 5000);
  assert.equal(detail.providers[0].commission, 20000);
  assert.equal(detail.providers[0].payable, 30000);
  assert.equal(detail.hotel?.payable, 0);
  assert.equal(detail.hotel?.receivable, 30000);
  assert.equal(detail.referral?.payable, 5000);
  assert.equal(detail.referral?.waiting, true);
  assert.equal(detail.settlement?.payable, 35000);
  assert.equal(detail.settlement?.partial, false);

  reservation.referredBy.payoutStatus = 'paid';
  ledger.push(e('hotel_receipt', 20000));
  const updated = load();
  assert.equal(updated.referral?.paid, 5000);
  assert.equal(updated.settlement?.payable, 30000);
  assert.equal(updated.hotel?.receivable, 10000);
  assert.equal(updated.settlement?.result, detail.settlement?.result);

  reservation.referredBy.commissionCurrency = 'USD';
  const partial = load();
  assert.equal(partial.referral?.paid, null);
  assert.equal(partial.settlement?.partial, true);
  assert.equal(partial.settlement?.payable, 30000);
  assert.equal(partial.settlement?.result, null);
  assert.match(partial.settlement?.review ?? '', /vendedor/);
});

test('el detalle omite participantes ausentes y conserva los ajustes de la venta neta', () => {
  const reservation = r();
  delete reservation.operations;
  const payments = [p(100000), p(5000, 'cash', { movementType: 'discount' }), p(10000, 'cash', { movementType: 'refund', status: 'recorded' })];
  const detail = buildFinanceReservationDetail({ reservation, payments, ledger: [] });
  assert.equal(detail.hotel, null);
  assert.equal(detail.referral, null);
  assert.equal(detail.providers.length, 0);
  assert.equal(detail.providerCostIssue, null);
  assert.equal(detail.sale?.baseTotal, 100000);
  assert.deepEqual(detail.sale?.adjustments, [{ label: 'Descuento', amount: -5000 }]);
  assert.equal(detail.sale?.refunded, 10000);
  assert.equal(detail.settlement?.total, 85000);
  assert.equal(detail.settlement?.result, 85000);
  assert.equal(detail.settlement?.payable, 0);
  assert.equal(detail.settlement?.partial, false);
  reservation.status = 'cancelled';
  assert.equal(buildFinanceReservationDetail({ reservation, payments, ledger: [] }).settlement, null);
});

test('finance detail keeps archived evidence and marks passenger balances with unidentified currency for review', () => {
  const reservation = r();
  const payments = [p(100000, 'cash', { currency: '' })];
  const ledger = [e('hotel_receipt', 5000)];
  const active = buildFinanceReservationDetail({ reservation, payments, ledger });
  assert.equal(active.sale?.totalPaid, null);
  assert.equal(active.hotel?.receivable, null);
  const archived = buildFinanceReservationDetail({ reservation, payments, ledger, archived: { deletedAt: '2026-11-20' } });
  assert.equal(archived.reservation?.archivedTotal, 100000);
  assert.equal(archived.sale, null);
  assert.equal(archived.settlement, null);
  assert.equal(archived.hotel, null);
  assert.equal(archived.passengerMovements.length, 1);
  assert.equal(archived.movements.length, 1);
});

test('finance Excel exports matching amounts and handles an empty search without template files', async () => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await financeTemplateWorkbook('liquidaciones', [
    ['17/01/2030', 'Pasajero de prueba', '', '', 'Excursión de prueba', 'Proveedor 1 · Proveedor 2', 'WhatsApp', 1250.50, 1000.50, 250, 'DEMO-001'],
    ['17/01/2030', 'Pasajero de prueba', '', '', 'Excursión de prueba', 'Proveedor 3', 'WhatsApp', 800, 'Por revisar', 'Costo cero sin confirmar', 'DEMO-002'],
  ], { period: 'Todos los períodos', currency: 'ARS' }));
  const sheet = workbook.worksheets[0];
  assert.deepEqual(['H4', 'I4', 'J4', 'K4'].map((cell) => sheet.getCell(cell).value), ['Venta neta', 'Costo proveedores', 'Resultado BAFT', 'Reserva']);
  assert.equal(sheet.getCell('F5').value, 'Proveedor 1 · Proveedor 2');
  assert.equal(sheet.getCell('H5').value, 1250.50);
  assert.match(sheet.getCell('H5').numFmt, /0\.00/);
  assert.equal(sheet.getCell('I5').value, 1000.50);
  assert.equal(sheet.getCell('J5').value, 250);
  assert.doesNotMatch(sheet.getCell('J5').numFmt, /0\.00/);
  assert.equal(sheet.getCell('J6').value, 'Costo cero sin confirmar');
  const empty = new ExcelJS.Workbook();
  await empty.xlsx.load(await financeTemplateWorkbook('liquidaciones', [], { period: 'Todos los períodos', currency: 'ARS' }));
  assert.equal(empty.worksheets[0].getCell('A5').value, 'Sin resultados para los filtros aplicados');
});

test('referral display tolerates missing commission currency and amount without showing invented money', () => {
  for (const currency of [undefined, null, '', 123]) assert.equal(moneyLabel(5000, currency), 'Por completar');
  for (const amount of [undefined, null, NaN, Infinity, '5000']) assert.equal(moneyLabel(amount, 'ARS'), 'Por completar');
  assert.equal(moneyLabel(0, 'ars'), '0 ARS');
  assert.equal(moneyLabel(5000, ' ars '), '50 ARS');
});
test('referral totals remain incomplete for missing data and never combine different currencies', () => {
  assert.equal(moneyTotalsLabel([{ amount: 5000, currency: undefined }]), 'Por completar');
  assert.equal(moneyTotalsLabel([{ amount: 5000, currency: 'ARS' }, { amount: undefined, currency: 'ARS' }]), 'Por completar');
  assert.equal(moneyTotalsLabel([{ amount: 5000, currency: 'ars' }, { amount: 1000, currency: 'ARS' }, { amount: 2000, currency: 'USD' }]), '60 ARS · 20 USD');
  assert.equal(moneyTotalsLabel([]), 'Sin registros');
});

test('legacy referral without commission currency does not crash reports or claim a complete margin', () => {
  const d = data();
  d.reservations[0].referredBy = { vendorId: 'v1', vendorName: 'Vendedor', commissionAmount: 5000, commissionCurrency: 'ARS' };
  Reflect.deleteProperty(d.reservations[0].referredBy, 'commissionCurrency');
  const result = reservationFinancials(d.reservations[0], d.payments);
  assert.equal(result.vendorComplete, false);
  assert.equal(result.margin, null);
  const report = buildReport(d, filters());
  assert.equal(report.summary.sales, 100000);
  assert.equal(report.summary.collected, 100000);
  assert.equal(report.summary.margin, null);
  assert.equal(report.summary.incompleteCosts, 1);
  assert.equal(report.sections.find((s) => s.title === 'Detalle de reservas')!.rows[0]['Comisión vendedor'], null);
  assert.doesNotThrow(() => buildFinancialDashboard(d, 'ARS'));
});
test('missing, null and malformed currencies never default to ARS or match each other', () => {
  for (const value of [undefined, null, '', '  ', 123, {}, 'invalid']) assert.equal(currencyCode(value), '');
  assert.equal(currencyCode(' ars '), 'ARS');
  const d = data();
  Reflect.deleteProperty(d.reservations[0], 'currency');
  Reflect.deleteProperty(d.payments[0], 'currency');
  const result = reservationFinancials(d.reservations[0], d.payments);
  assert.equal(result.netPaid, 0);
  assert.equal(result.margin, null);
  assert.equal(result.moneyComplete, false);
  const report = buildReport(d, filters());
  assert.equal(report.summary.reservations, 0);
  assert.equal(report.summary.sales, 0);
  assert.deepEqual(report.currencyIssues, { reservations: 1, payments: 1, ledger: 0 });
  assert.match(currencyWarning(report.currencyIssues), /totales pueden estar incompletos/);
  const finance = buildFinancialDashboard(d, 'ARS');
  assert.equal(finance.cash.length, 0);
  assert.equal(finance.obligations.length, 0);
  assert.deepEqual(finance.currencyIssues, report.currencyIssues);
});
test('unidentified payment or ledger currency keeps affected calculations incomplete', () => {
  for (const kind of ['payment', 'ledger']) {
    const d = data();
    if (kind === 'payment') Reflect.deleteProperty(d.payments[0], 'currency');
    else { d.ledger.push(e('provider_payment', 1000)); Reflect.deleteProperty(d.ledger[0], 'currency'); }
    d.reservations[0].operations!.serviceExecuted = true;
    const result = reservationFinancials(d.reservations[0], d.payments, d.ledger);
    assert.equal(result.margin, null);
    assert.equal(result.moneyComplete, false);
    assert.equal(result.commissionProvisional, false);
    const finance = buildFinancialDashboard(d, 'ARS');
    assert.equal(finance.obligations.find((o) => o.type === 'hotel')!.provisional, false);
    assert.equal(finance.obligations.find((o) => o.type === 'provider')!.provisional, true);
    assert.equal(buildReport(d, filters()).summary.incompleteCosts, 1);
  }
});
test('unidentified passenger payments do not block hotel commission, but unknown discounts do', () => {
  const d = data();
  Reflect.deleteProperty(d.payments[0], 'currency');
  assert.equal(reservationFinancials(d.reservations[0], d.payments).hotelPaymentProvisional, false);
  const adjustment = p(1000, 'cash', { movementType: 'discount', status: 'recorded' });
  Reflect.deleteProperty(adjustment, 'currency');
  d.payments.push(adjustment);
  assert.equal(reservationFinancials(d.reservations[0], d.payments).hotelPaymentProvisional, true);
});
test('incomplete legacy commission rules remain unknown instead of throwing', () => {
  const d = data();
  Reflect.deleteProperty(d.reservations[0].operations!.commissions!, 'cash');
  assert.equal(reservationFinancials(d.reservations[0], d.payments).margin, null);
  d.reservations[0].referredBy = { vendorId: 'v1', vendorName: 'Vendedor', commissionAmount: 5000, commissionCurrency: 'ARS' };
  Reflect.deleteProperty(d.reservations[0].referredBy, 'commissionAmount');
  assert.equal(reservationFinancials(d.reservations[0], d.payments).vendorComplete, false);
});

test('visible reservation codes never fall back to internal IDs', () => {
  const d = data();
  assert.equal(buildFinancialDashboard(d, 'ARS').obligations[0].reservationCode, 'Sin código');
  assert.equal(buildReport(d, filters()).sections.find((s) => s.title === 'Detalle de reservas')!.rows[0]['Código de reserva'], 'Sin código');
  d.reservations[0].reservationCode = 'BAFT-123';
  const obligation = buildFinancialDashboard(d, 'ARS').obligations[0];
  assert.equal(obligation.reservationCode, 'BAFT-123');
  assert.equal(obligation.reservationId, 'r1');
});
test('payment labels are understandable without changing stored methods', () => {
  assert.equal(paymentMethodLabel('transfer'), 'Transferencia');
  assert.equal(paymentMethodLabel('admin'), 'Medio por identificar');
  assert.equal(paymentMethodLabel('unknown'), 'Otro medio');
});
test('payment collector is derived from the hotel seller and real movement method', () => {
  assert.equal(collectorForPayment('', 'cash'), 'baft');
  assert.equal(collectorForPayment('h1', 'cash'), 'hotel');
  for (const method of ['transfer', 'card', 'mercadopago']) assert.equal(collectorForPayment('h1', method), 'baft');
});
test('receivable exports retain numeric currency units', async () => {
  const buffer = await excelWorkbook([{ title: 'Pendientes', rows: [{ 'A cobrar': 12345 }] }], {});
  const book = new ExcelJS.Workbook(); await book.xlsx.load(buffer);
  assert.equal(book.worksheets[1].getCell('A2').value, 123.45);
});
test('reservation export retains separate hotel commission headers', () => {
  const row = buildReport(data(), filters()).sections.find((section) => section.title === 'Detalle de reservas')!.rows[0];
  assert.equal(row['Comisión efectivo hotel'], 10000);
  assert.equal(row['Comisión depósito'], 20000);
  assert.equal(row['Comisión TC'], 20000);
});
test('administrative Excel dates use day/month/year and 24-hour time without changing IDs', async () => {
  const buffer = await excelWorkbook([{ title: 'Reservas', rows: [{ Fecha: '2026-11-06', Reserva: '2026-11-06', Mes: '2026-11' }] }], { Desde: '2026-11-01', 'Generado el': '2026-11-06T18:45:00Z' });
  const book = new ExcelJS.Workbook(); await book.xlsx.load(buffer);
  assert.equal(book.worksheets[1].getCell('A2').value, '06/11/2026');
  assert.equal(book.worksheets[1].getCell('B2').value, '2026-11-06');
  assert.equal(book.worksheets[1].getCell('C2').value, '11/2026');
  assert.equal(book.worksheets[0].getCell('B2').value, '01/11/2026');
  assert.equal(book.worksheets[0].getCell('B3').value, '06/11/2026 15:45');
});

test('age is measured at departure, validates dates and never invents unknown ages', () => {
  assert.equal(ageAt('1990-11-06', '2026-11-05'), 35);
  assert.equal(ageAt('1990-11-06', '2026-11-06'), 36);
  assert.equal(ageAt('2026-02-31', '2026-11-05'), null);
  assert.equal(ageAt('', '2026-11-05'), null);
  assert.equal(ageAt('2030-01-01', '2026-11-05'), null);
  assert.equal(ageAt('1990-01-01', 'sin-fecha'), null);
  assert.equal(dateKey('2026-11-06T01:00:00Z'), '2026-11-05');
});
test('commission uses the reservation method and is independent of collection progress', () => {
  const f = reservationFinancials(r(), [p(60000), p(40000, 'transfer')]);
  assert.equal(f.hotelCommission, 10000);
  assert.equal(f.hotelCashCommission, 10000);
  assert.equal(f.hotelDepositCommission, 20000);
  assert.equal(f.commissionProvisional, false);
  assert.equal(f.providerCost, 80000);
  assert.equal(f.margin, 10000);
  assert.equal(reservationFinancials(r(), []).hotelCommission, 10000);
  const cancelled = r(); cancelled.status = 'cancelled';
  assert.equal(reservationFinancials(cancelled, []).hotelCommission, 0);
});
test('fixed commission rules calculate the selected method once', () => {
  const reservation = r();
  reservation.operations!.commissionMethod = 'card';
  reservation.operations!.commissions = { cash: { type: 'per_person', value: 50, currency: 'ARS' }, deposit: { type: 'per_booking', value: 100, currency: 'ARS' }, creditCard: { type: 'per_booking', value: 200, currency: 'ARS' } };
  assert.equal(reservationFinancials(reservation, [p(50000), p(50000, 'card')]).hotelCommission, 20000);
  assert.equal(ruleAmount({ type: 'per_person', value: 0, currency: 'ARS' }, 100000, 2, 'ARS'), 0);
  assert.equal(ruleAmount({ type: 'per_booking', value: 10, currency: 'USD' }, 100000, 2, 'ARS'), null);
});
test('installments do not duplicate commissions; provisional/missing data never claims a margin', () => {
  const paid = reservationFinancials(r(), [p(40000), p(60000)]);
  assert.equal(paid.hotelCommission, 10000);
  assert.equal(paid.commissionProvisional, false);
  assert.equal(reservationFinancials(r(), [p(40000)]).margin, null);
  assert.equal(reservationFinancials(r(), [p(100000, 'admin')]).margin, null);
  const reservation = r(); reservation.operations!.providers = [];
  assert.equal(reservationFinancials(reservation, [p(100000)]).margin, null);
});
test('el hotel incluye adicionales y descuenta rebajas y reintegros una sola vez', () => {
  const reservation = r(); reservation.extrasTotalAmount = 20000; reservation.baseSubtotalAmount = 80000;
  assert.equal(reservationFinancials(reservation, [p(100000)]).hotelCommission, 10000);
  const f = reservationFinancials(reservation, [p(100000), p(10000, 'cash', { movementType: 'discount', status: 'recorded' }), p(10000, 'cash', { movementType: 'refund', status: 'refunded' })]);
  assert.equal(f.gross, 80000); assert.equal(f.hotelCommission, 8000); assert.equal(f.netPaid, 90000);
  assert.equal(f.providerCost, 60000);
  assert.equal(f.margin, 12000);
  reservation.operations!.providers[0].rule = { type: 'percent', value: 20, currency: 'ARS' };
  const discounted = reservationFinancials(reservation, [p(100000), p(10000, 'cash', { movementType: 'discount' }), p(10000, 'cash', { movementType: 'refund' })]);
  assert.deepEqual([discounted.providerCost, discounted.hotelCommission, discounted.margin], [64000, 8000, 8000]);
  assert.equal(signedPayment(p(10000, 'cash', { movementType: 'extra', status: 'recorded' })), 0);
});
test('money retained by hotels is a receivable, never BAFT cash', () => {
  const d = data(); d.payments = [p(100000, 'cash', { collectedBy: 'baft' })];
  const f = buildFinancialDashboard(d, 'ARS');
  assert.equal(f.cash.length, 0); assert.equal(f.totals.receivable, 90000); assert.equal(f.totals.payable, 0);
});
test('offsets settle both sides without fictitious cash; reversals restore debts', () => {
  const d = data(); d.payments = [p(100000, 'cash', { collectedBy: 'hotel' })];
  d.ledger = [e('offset', 10000)];
  assert.equal(buildFinancialDashboard(d, 'ARS').cash.length, 0);
  assert.equal(reservationFinancials(r(), d.payments, d.ledger).hotelReceivable, 90000);
  assert.equal(reservationFinancials(r(), d.payments, d.ledger).hotelPayable, 0);
  const paid = e('hotel_payment', 10000);
  assert.equal(reservationFinancials(r(), [], [paid, e('reversal', 10000, { reversalOf: paid.id })]).hotelPayable, 10000);
});
test('cross-reservation offsets consume only the explicitly allocated side', () => {
  const pays = [p(100000, 'cash', { collectedBy: 'hotel' })];
  assert.equal(reservationFinancials(r(), pays, [e('offset', 10000, { offsetSide: 'payable' })]).hotelReceivable, 100000);
  assert.equal(reservationFinancials(r(), pays, [e('offset', 10000, { offsetSide: 'receivable' })]).hotelPayable, 0);
  assert.equal(reservationFinancials(r(), pays, [e('offset', 10000, { offsetSide: 'receivable' })]).hotelReceivable, 80000);
});
test('reports count actual nationalities per passenger and include zero-sale excursions', () => {
  const report = buildReport(data(), filters());
  assert.equal(report.summary.passengers, 2);
  assert.deepEqual(report.sections[0].rows, [{ Nacionalidad: 'Argentina', Pasajeros: 1 }, { Nacionalidad: 'Chile', Pasajeros: 1 }]);
  assert.equal(report.sections.find((s) => s.title === 'Excursiones menos vendidas')!.rows[0].Nombre, 'Sin ventas');
  const filtered = buildReport(data(), { ...filters(), nationality: 'Chile', age: '13–17' });
  assert.equal(filtered.summary.passengers, 1); assert.equal(filtered.summary.sales, 100000);
  assert.equal(buildReport(data(), { ...filters(), nationality: 'Chile', age: '30–44' }).summary.reservations, 0);
});
test('currency, state, inclusive dates and payment-date filtering are respected', () => {
  const d = data();
  d.reservations.push({ ...r(), id: 'usd', currency: 'USD' }, { ...r(), id: 'cancelled', status: 'cancelled' });
  assert.equal(buildReport(d, filters()).summary.reservations, 1);
  assert.equal(buildReport(d, { ...filters(), from: '2026-11-01', to: '2026-11-01' }).summary.reservations, 1);
  assert.equal(buildReport(d, { ...filters(), dateBy: 'payment', from: '2026-11-02', to: '2026-11-02' }).summary.collected, 100000);
  assert.equal(buildReport(d, { ...filters(), dateBy: 'payment', from: '2026-11-03', to: '2026-11-03' }).summary.collected, 0);
});
test('reports aggregate all records beyond the old 200-row dashboard limit', () => {
  const d = data(); d.reservations = Array.from({ length: 501 }, (_, i) => ({ ...r(), id: `r${i}` })); d.payments = [];
  assert.equal(buildReport(d, filters()).summary.sales, 50100000);
  assert.equal(buildReport(d, filters()).summary.reservations, 501);
});
test('commission schemas reject invalid percentages and duplicate counterparties', () => {
  assert.equal(commissionRuleSchema.safeParse({ type: 'percent', value: 101, currency: 'ARS' }).success, false);
  assert.equal(packageOperationsSchema.safeParse({ hotels: [{ hotelId: 'h1', cash: null, bank: null }, { hotelId: 'h1', cash: null, bank: null }], providers: [], costsComplete: false }).success, false);
});
test('hotel seller operations require an explicit commission method and package rates retain legacy bank values', () => {
  const hotelReservation = { ...EMPTY_RESERVATION_OPERATIONS, sellerHotelId: 'h1' };
  assert.equal(reservationOperationsSchema.safeParse(hotelReservation).success, false);
  assert.equal(reservationOperationsSchema.safeParse({ ...hotelReservation, commissionMethod: 'transfer' }).success, true);
  const legacy = packageOperationsSchema.parse({ hotels: [{ hotelId: 'h1', cash: null, bank: { type: 'percent', value: 12, currency: 'ARS' } }], providers: [], costsComplete: false });
  assert.deepEqual(legacy.hotels[0], { hotelId: 'h1', cash: null, deposit: { type: 'percent', value: 12, currency: 'ARS' }, creditCard: { type: 'percent', value: 12, currency: 'ARS' } });
  assert.equal(packageOperationsSchema.safeParse({ hotels: [], providers: [] }).success, true);
});
test('Excel is a genuine workbook, preserves text as text and numeric money', async () => {
  const buffer = await excelWorkbook([{ title: 'Ventas', rows: [{ Nombre: '=HYPERLINK("https://invalid.test")', Importe: 12345, Margen: null }] }], { currency: 'ARS', from: '2026-11-01' });
  assert.equal(Buffer.from(buffer).subarray(0, 2).toString(), 'PK');
  const book = new ExcelJS.Workbook(); await book.xlsx.load(buffer as never);
  assert.equal(book.worksheets.length, 2);
  assert.equal(book.worksheets[1].getCell('A2').type, ExcelJS.ValueType.String);
  assert.equal(book.worksheets[1].getCell('B2').value, 123.45);
});
test('a past departure does not imply execution; completing the reservation enables supplier payment', () => {
  const d = data(); d.reservations[0].date = '2020-01-01';
  assert.equal(buildFinancialDashboard(d, 'ARS').obligations.find((o) => o.type === 'provider')!.provisional, true);
  const hotelBefore = buildFinancialDashboard(d, 'ARS').obligations.find((o) => o.type === 'hotel');
  d.reservations[0].serviceExecutedAt = '2020-01-01T15:00Z';
  const after = buildFinancialDashboard(d, 'ARS').obligations;
  assert.equal(after.find((o) => o.type === 'provider')!.provisional, false);
  assert.deepEqual(after.find((o) => o.type === 'hotel'), hotelBefore);
  assert.equal(d.reservations[0].status, 'reserved');
  delete d.reservations[0].serviceExecutedAt;
  d.reservations[0].status = 'completed';
  d.reservations[0].operations!.serviceExecuted = false;
  assert.equal(buildFinancialDashboard(d, 'ARS').obligations.find((o) => o.type === 'provider')!.provisional, false);
});
test('cancelling a performed service never erases its supplier obligation', () => {
  const d = data(); d.reservations[0].status = 'cancelled'; d.reservations[0].operations!.serviceExecuted = true;
  assert.equal(reservationFinancials(d.reservations[0], d.payments).providerCost, 80000);
  assert.equal(buildFinancialDashboard(d, 'ARS').obligations.find((o) => o.type === 'provider')!.payable, 80000);
});
test('allocated expenses reduce margin once; paying a supplier does not double its cost', () => {
  const f = reservationFinancials(r(), [p(100000)], [e('expense', 5000), e('provider_payment', 20000)]);
  assert.equal(f.margin, 5000);
  assert.equal(f.allocatedExpenses, 5000);
});
test('sales channel and payment method filters combine with excursion and dates', () => {
  assert.equal(buildReport(data(), { ...filters(), channel: 'front', method: 'cash', packageId: 'p1' }).summary.reservations, 1);
  assert.equal(buildReport(data(), { ...filters(), channel: 'web' }).summary.reservations, 0);
  assert.equal(buildReport(data(), { ...filters(), method: 'card' }).summary.reservations, 0);
});
test('provider ranking uses actual payment date, even if the sale is older or subsequently cancelled', () => {
  const d = data(); d.reservations[0].createdAt = '2025-01-01'; d.reservations[0].status = 'cancelled';
  d.ledger = [e('provider_payment', 20000)];
  const report = buildReport(d, filters());
  assert.equal(report.sections.find((s) => s.title === 'Pagos a proveedores (fecha de pago)')!.rows[0].Pagado, 20000);
});
test('new sales channels are accepted and reports filter without changing historical channels', () => {
  for (const channel of ['front', 'web', 'whatsapp', 'friend', 'released', 'backoffice', 'hotel', 'other']) {
    assert.equal(reservationOperationsSchema.safeParse({ ...EMPTY_RESERVATION_OPERATIONS, channel }).success, true);
    const d = data(); d.reservations[0].operations!.channel = channel as typeof EMPTY_RESERVATION_OPERATIONS.channel;
    assert.equal(buildReport(d, { ...filters(), channel }).summary.reservations, 1);
    assert.equal(buildReport(d, { ...filters(), channel: 'not-matching' }).summary.reservations, 0);
    assert.equal(buildReport(d, filters()).summary.sales, 100000);
  }
});
