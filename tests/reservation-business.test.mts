import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { Reservation } from '../components/landing-reserva/types.ts';
import { reservationOperationLabels } from '../lib/admin/reservation-operation-labels.ts';
import { normalizeSalesReservationCode, salesReservationCodeQuery, salesReservationCodeValues } from '../lib/admin/sales-search.ts';
import { readSalesPage, readSalesWorkspace } from '../lib/admin/sales-list-server.ts';
import { filterSales, initialSalesFilters, workspaceReservation } from '../lib/admin/sales-workspace.ts';
import { loadReservationCatalog, snapshotOperations } from '../lib/operations/server.ts';
import { EMPTY_PACKAGE_OPERATIONS, EMPTY_RESERVATION_OPERATIONS } from '../lib/operations/types.ts';
import { reservationBusinessStatus, reservationServiceExecuted } from '../lib/reservas/business-status.ts';
import { repriceItinerary } from '../lib/reservas/itinerary-pricing.ts';
import { changeReservationItinerary, itinerarySchema } from '../lib/admin/reservation-itinerary.ts';
import { manualPassengerSchema, optionalReservationEmail, passengerAge, reservationPassengerSummaries, webPassengerSchema } from '../lib/reservas/passengers.ts';
import { matchesReservationRecipient, readReservationStatusToken, readShortReservationStatusToken, reservationStatusUrl, shortReservationStatusUrl } from '../lib/reservas/status-link.ts';
import { computeVentaFinance } from '../lib/sales/finance.ts';
import { initialReservationStatusError, manualDepartureError } from '../lib/admin/manual-reservation.ts';
import { argentinaDateKey } from '../lib/admin/dates.ts';
import { packageOperationsSchema } from '../lib/operations/schemas.ts';
import { serviceCompletionDateBounds, serviceCompletionDueAt } from '../lib/reservas/service-completion.ts';
import { applyDueServices, completeDueServices, reviewServicePage } from '../lib/operations/complete-services.ts';
import { reservationWhatsAppUrl } from '../lib/reservas/whatsapp-message.ts';

test('Ventas encuentra códigos de reserva con o sin ceros y acepta el prefijo de copia', () => {
  for (const term of ['000138', '138', '  #000138  ', '# 138']) {
    assert.equal(salesReservationCodeQuery(term), '000138');
  }
  assert.equal(salesReservationCodeQuery('exp-123a'), 'EXP-123A');
  for (const term of ['Ana Pérez', 'cliente-138@example.test', 'Glaciares', '#']) {
    assert.equal(salesReservationCodeQuery(term), null);
  }
  assert.equal(normalizeSalesReservationCode('1000000'), '1000000');
  assert.deepEqual(salesReservationCodeValues('000138'), ['000138', '138', 138]);
  assert.deepEqual(salesReservationCodeValues('EXP-123A'), ['EXP-123A']);
  assert.deepEqual(salesReservationCodeValues('9007199254740993'), ['9007199254740993']);
});

function saleDoc(id: string, fields: Record<string, unknown>, payments: unknown[] = []) {
  return {
    id, data: () => fields, get: (key: string) => fields[key],
    ref: { firestore: { runTransaction: async () => ({ docs: payments.map(data => ({ data: () => data })) }) } },
  };
}

function salesDb(reservations: ReturnType<typeof saleDoc>[], orders: ReturnType<typeof saleDoc>[] = []) {
  function query(rows: typeof reservations) {
    return {
      orderBy: () => query(rows),
      where: (field: string, op: string, value: string | unknown[]) =>
        query(rows.filter(row => op === 'in' ? (value as unknown[]).includes(row.get(field)) : row.get(field) === value)),
      startAfter: (row: typeof reservations[number] | string) =>
        query(rows.slice((typeof row === 'string' ? rows.findIndex(doc => doc.id === row) : rows.indexOf(row)) + 1)),
      limit: (size: number) => query(rows.slice(0, size)),
      get: async () => ({ docs: rows, size: rows.length, empty: !rows.length }),
    };
  }
  return { collection: (name: string) => query(name === 'reservas' ? reservations : orders) } as unknown as Firestore;
}

test('Ventas continuas: una sola vez por reserva, aun con orden vinculada, ajuste y dos estados', async () => {
  const db = salesDb([saleDoc('target', {
    reservationCode: '000106', people: 3, customerName: 'José Pérez', status: 'reserved', serviceExecutedAt: 123,
    date: '2026-12-06', createdAt: '2026-12-03T01:30:00Z', amountTotal: 15000, currency: 'ars', createdByAdmin: true,
    operations: { channel: 'whatsapp', sellerHotelId: 'h1', sellerHotelName: 'Vendedor', pickupHotelName: 'Retiro',
      room: 'retired', providers: [{ providerId: 'p', name: 'Guías' }] },
    referredBy: { vendorId: 'v1', vendorName: 'Lucía' },
  }, [
    { amount: 2500, status: 'paid', movementType: 'extra', currency: 'ars' },
    { amount: 17500, status: 'paid', method: 'card', currency: 'ars' },
  ])], [
    saleDoc('linked', { reservationIds: ['target'] }),
    saleDoc('target', { status: 'pending', items: [{ date: '2026-12-06', people: 5 }], currency: 'USD', amountTotal: 8500 }),
  ]);
  const { rows } = await readSalesWorkspace(db, async reservations => reservations);
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes('retired'));
  const all = filterSales(rows, { ...initialSalesFilters, view: 'all' });
  assert.deepEqual(all.counts, { active: 1, realized: 1, cancelled: 0, all: 2 });
  assert.deepEqual(all.summary, { reservations: 1, orders: 1, people: 3, pending: 0, realized: 1, cancelled: 0,
    unverified: 0, amounts: new Map([['ARS', 17500]]) });
  const result = filterSales(rows, { ...initialSalesFilters, search: 'perez guias lucia tarjeta', statuses: ['realized', 'completed'],
    origin: 'admin', channel: 'WhatsApp', provider: 'p', hotel: 'h1', pickup: 'Retiro', vendor: 'v1', extras: 'with',
    from: '2026-12-06', to: '2026-12-06', createdFrom: '2026-12-02', createdTo: '2026-12-02' });
  assert.deepEqual(result.rows.map(r => r.key), ['reservation:target']);
  assert.equal(filterSales(rows, { ...initialSalesFilters, search: '#106', pickup: 'Vendedor' }).rows.length, 0);
  assert.equal(filterSales(rows, { ...initialSalesFilters, search: '#106', createdFrom: '2026-12-03' }).rows.length, 0);
});

test('Ventas continúa por órdenes aunque todo un lote ya esté vinculado a reservas', async () => {
  const db = salesDb([saleDoc('r', { status: 'reserved' })], [
    ...Array.from({ length: 240 }, (_, i) => saleDoc(`o${i}`, { reservationIds: ['r'] })),
    saleDoc('open', { status: 'pending', currency: 'usd', items: [] }),
  ]);
  const first = await readSalesWorkspace(db, async rows => rows);
  assert.deepEqual(first.rows.map(r => r.id), ['r']);
  assert.ok(first.next);
  const last = await readSalesWorkspace(db, async rows => rows, new URLSearchParams(first.next));
  assert.deepEqual(last.rows.map(r => r.id), ['open']);
  assert.equal(last.next, null);
});

test('Ventas: un proveedor independiente se encuentra por nombre y filtro sin duplicar la reserva', () => {
  const reservation = { id: 'extra', status: 'reserved', currency: 'ARS', amountTotal: 120000, people: 1,
    operations: { providers: [{ providerId: 'main', name: 'Guías' }],
      addonProviders: [0, 1].map(index => ({ index, providerId: 'bus', name: 'Transporte Austral', independent: true })) } } as Reservation;
  const sale = workspaceReservation(reservation, computeVentaFinance(reservation, []), reservation.amountTotal);
  assert.equal(sale.providers, 'Guías, Transporte Austral');
  assert.deepEqual(sale.providerOptions.map(p => p.value), ['main', 'bus']);
  const result = filterSales([sale], { ...initialSalesFilters, provider: 'bus', search: 'austral' });
  assert.equal(result.rows.length, 1);
  assert.equal(result.summary.amounts.get('ARS'), 120000);
});

test('Ventas continuas: orden por hora y totales de todas las coincidencias por moneda sin cancelaciones', () => {
  const rows = Array.from({ length: 401 }, (_, i) => {
    const reservation = { id: `r${i}`, createdAt: new Date(1775000000000 + i), people: 2, amountTotal: 1200,
      status: i === 400 ? 'cancelled' : 'reserved', currency: ['ARS', 'USD', 'BRL', 'EUR'][i % 4] } as Reservation;
    return workspaceReservation(reservation, computeVentaFinance(reservation, []), reservation.amountTotal);
  });
  const result = filterSales(rows, { ...initialSalesFilters, view: 'all' });
  assert.equal(result.rows[0].id, 'r400');
  assert.equal(result.rows.at(-1)?.id, 'r0');
  assert.deepEqual([...result.summary.amounts].sort(), [['ARS', 120000], ['BRL', 120000], ['EUR', 120000], ['USD', 120000]]);
  assert.equal(result.summary.people, 800);
  assert.equal(result.summary.cancelled, 1);
  assert.equal(filterSales(rows, { ...initialSalesFilters, currency: 'EUR' }).summary.pending, 100);
});

test('Ventas encuentra la 000106 por salida, pago o realización aunque esté detrás de cientos de ventas', async () => {
  const date = '2026-12-03';
  const sale = { date, packageId: 'sur', status: 'reserved', amountTotal: 25000000, currency: 'ars', createdByAdmin: true };
  const payment = { amount: sale.amountTotal, currency: 'ars', status: 'paid', movementType: 'payment' };
  const db = salesDb([
    ...Array.from({ length: 260 }, (_, i) => saleDoc(`recent${i}`, { ...sale, createdAt: 500 - i })),
    saleDoc('target', { ...sale, createdAt: 100, serviceExecutedAt: 150, reservationCode: '000106',
      selectedExtras: [{ label: 'Navegación' }] }, [payment]),
    saleDoc('cancelled', { ...sale, createdAt: 90, status: 'cancelled', serviceExecutedAt: 150 }, [payment]),
    saleDoc('other-day', { ...sale, date: '2026-12-04', createdAt: 80, serviceExecutedAt: 150 }, [payment]),
  ], [saleDoc('recent249', { items: [{ date }], status: 'pending', createdAt: 251 })]);
  const search = async (filters: Record<string, string>) => {
    const page = await readSalesPage(db, new URLSearchParams({ desde: date, hasta: date, ...filters }));
    assert.ok(!('error' in page));
    return page;
  };
  for (const statuses of ['completed', 'realized', 'completed,realized']) {
    const page = await search({ statuses });
    assert.equal(page.total, 1);
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.sequence, [['reservation', 'target']]);
    assert.equal(page.reservas[0].businessStatus, 'completed');
  }
  assert.equal((await search({ q: '106', statuses: 'completed', package: 'sur', extraName: 'navegacion', channel: 'admin' })).total, 1);
  assert.equal((await search({ q: '106', statuses: 'reserved' })).total, 0);
  assert.deepEqual((await search({ q: '106', extras: 'without' })).sequence, [['reservation', 'recent106']]);
  assert.equal((await search({ q: '#106', extras: 'without' })).total, 0);
  assert.equal((await search({ q: '106' })).total, 2);
  assert.deepEqual((await search({ q: '#000106' })).sequence, [['reservation', 'target']]);
  assert.equal((await search({ q: '106', desde: '2026-12-04', hasta: '2026-12-04' })).total, 0);
  assert.deepEqual((await search({ view: 'active' })).counts, { active: 261, realized: 1, cancelled: 1, all: 263 });
  assert.equal((await search({ view: 'active', q: '#000106' })).total, 0);
  assert.deepEqual((await search({ view: 'realized', statuses: 'completed' })).sequence, [['reservation', 'target']]);
  assert.deepEqual((await search({ view: 'cancelled' })).sequence, [['reservation', 'cancelled']]);
  assert.equal((await readSalesPage(db, new URLSearchParams())).total, 261);
  assert.ok('error' in await readSalesPage(db, new URLSearchParams({ view: 'unknown' })));

  // A reservation and an order with the same instant and ID straddle a page boundary.
  const seen = new Set<string>();
  let cursor = '';
  do {
    const page = await search({ limit: '25', cursor });
    assert.equal(page.total, 263);
    assert.equal(page.sequence.length, Math.min(25, page.total - seen.size));
    for (const row of page.sequence) {
      const key = row.join(':');
      assert.ok(!seen.has(key));
      seen.add(key);
    }
    cursor = page.nextCursor ?? '';
  } while (cursor);
  assert.equal(seen.size, 263);
  assert.ok(seen.has('reservation:cancelled'));
  assert.ok(seen.has('order:recent249') && seen.has('reservation:recent249'));
});

test('Ventas combina términos de cliente, pasajeros, operación y cobros sin depender del orden o las tildes', async () => {
  const db = salesDb([saleDoc('venta', {
    reservationCode: '000106', customerName: 'José Pérez', customerPhone: '+54 9 (11) 2345-6789',
    customerEmail: 'jose@prueba.test', customerDocument: '36.532.881', passengerDetails: [{ firstName: 'Inés', lastName: 'Ruiz', document: 'AB-1489' }],
    operations: { sellerHotelId: 'h', sellerHotelName: 'Los Álamos', pickupHotelName: 'Austral', channel: 'whatsapp',
      providers: [{ name: 'Navegantes' }], serviceExecuted: true },
    referredBy: { vendorName: 'Lucía Santos' }, packageTitle: 'Safari Azul', selectedExtras: [{ label: 'Traslado' }],
    status: 'reserved', amountTotal: 20000000, currency: 'ars', date: '2026-12-03', createdAt: '2026-12-03T01:30:00Z',
  }, [
    { amount: 5000000, status: 'paid', movementType: 'adjustment', currency: 'ars' },
    { amount: 25000000, status: 'paid', method: 'card', currency: 'ars' },
  ])], [saleDoc('order', { items: [{ packageTitle: 'Glaciar' }], customer: { name: 'Ángel', phone: '451-5484' },
    amountTotal: 432100, status: 'pending', currency: 'ars' })]);
  for (const q of ['PEREZ safar', 'jose@prueba 36532881', 'ines ab1489 JOSE', '1123456789',
    'austral navega alamos lucia', 'traslado WhatsApp', '03/12/2026 02/12/2026', 'confirmada realizada tarjeta',
    '250000', '$ 250.000,00 ars']) {
    assert.deepEqual((await readSalesPage(db, new URLSearchParams({ q }))).sequence, [['reservation', 'venta']], q);
  }
  assert.deepEqual((await readSalesPage(db, new URLSearchParams({ q: 'angel 4515484 glaciar' }))).sequence, [['order', 'order']]);
  assert.equal((await readSalesPage(db, new URLSearchParams({ q: 'safari 200000' }))).total, 0);
  assert.equal((await readSalesPage(db, new URLSearchParams({ q: 'angel perez' }))).total, 0);
});

test('Ventas ordena todo el resultado antes de paginar y usa el importe ajustado visible', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => saleDoc(`r${i + 1}`, {
    packageTitle: `Paseo ${12 - i}`, customerName: i === 0 ? 'Álvaro' : `Cliente ${i}`, reservationCode: String(i + 1),
    date: `2026-12-${String(12 - i).padStart(2, '0')}`, createdAt: i + 1, currency: 'ars', amountTotal: (i + 1) * 100, status: 'reserved',
  }, i === 0 ? [{ amount: 3000, status: 'paid', movementType: 'adjustment', currency: 'ars' }] : []));
  const db = salesDb([...rows.reverse(), saleDoc('missing', { date: 'sin-fecha', status: 'reserved' })]);
  const forward = Array.from({ length: 12 }, (_, i) => `r${i + 1}`);
  for (const sort of ['package', 'customer', 'code', 'date', 'createdAt', 'amount']) {
    for (const direction of ['asc', 'desc']) {
      const params = new URLSearchParams({ sort, direction, limit: '10' });
      const first = await readSalesPage(db, params);
      assert.ok(first.nextCursor);
      params.set('cursor', first.nextCursor);
      const second = await readSalesPage(db, params);
      assert.equal(second.nextCursor, null);
      const expected = sort === 'amount' ? [...forward.slice(1), 'r1'] : [...forward];
      if (['package', 'date'].includes(sort)) expected.reverse();
      if (direction === 'desc') expected.reverse();
      assert.deepEqual([...first.sequence!, ...second.sequence!].map(([, id]) => id), [...expected, 'missing'], `${sort} ${direction}`);
    }
  }
});

test('reserva manual permite fichas parciales, checkout exige identidad y deriva edad a la salida', () => {
  assert.equal(optionalReservationEmail.safeParse(' ').success, true);
  assert.equal(optionalReservationEmail.safeParse('invalido').success, false);
  assert.deepEqual(manualPassengerSchema.parse({ document: '12345' }), { firstName: '', lastName: '', document: '12345' });
  assert.equal(webPassengerSchema.safeParse({ firstName: 'Ana', lastName: 'Paz' }).success, false);
  const passenger = { firstName: 'Ana', lastName: 'Paz', birthDate: '2008-02-29', phone: '11 5555 5500', document: 'AB123', nationality: 'Argentina' };
  assert.equal(webPassengerSchema.safeParse(passenger).success, true);
  assert.equal(webPassengerSchema.safeParse({ ...passenger, birthDate: '2009-02-29' }).success, false);
  assert.equal(webPassengerSchema.safeParse({ ...passenger, nationality: ' ' }).success, false);
  assert.equal(passengerAge(passenger.birthDate, '2026-02-28'), 17);
  assert.equal(passengerAge(passenger.birthDate, '2026-03-01'), 18);
});

test('el detalle de reserva muestra solo nombres y categorías guardadas, sin exponer los demás datos de pasajeros', () => {
  assert.deepEqual(reservationPassengerSummaries(undefined), []);
  assert.deepEqual(reservationPassengerSummaries([
    null,
    { firstName: ' ', document: '12345', travelerType: 'minor' },
    { firstName: ' Ana ', lastName: ' Paz ', travelerType: 'adult', document: 'ABC', birthDate: '2005-04-12', phone: '5551234' },
    { lastName: 'Díaz', travelerType: 'minor' },
    { firstName: 'Lucas', travelerType: 'otro', diet: 'Dato privado' },
  ]), [{ name: 'Ana Paz', category: 'adult' }, { name: 'Díaz', category: 'minor' }, { name: 'Lucas' }]);
});

test('sólo los cobros acreditados en la moneda de la reserva cambian el estado', () => {
  const reservation = { status: 'reserved', amountTotal: 10000, currency: 'ARS', paymentTrackingVersion: 1 };
  const movement = (amount: number, status: string, movementType: string = 'payment', currency = 'ars') => (
    { amount, status, method: 'transfer', movementType, currency }
  );
  const state = (...payments: ReturnType<typeof movement>[]) => reservationBusinessStatus(reservation, computeVentaFinance(reservation, payments));
  assert.equal(state(movement(10000, 'pending'), movement(10000, 'paid', 'payment', 'USD')), 'pending');
  assert.equal(state(movement(2000, 'paid')), 'reserved');
  assert.equal(state(movement(10000, 'paid')), 'completed');
  assert.equal(state(movement(10000, 'paid'), movement(2000, 'paid', 'extra')), 'reserved');
  assert.equal(state(movement(10000, 'paid'), movement(1000, 'paid', 'refund')), 'reserved');
  assert.equal(state(movement(10000, 'voided')), 'pending');
  assert.equal(reservationBusinessStatus({ status: 'cancelled' }, { billedTotal: 100, totalPaid: 100 }), 'cancelled');
  assert.equal(reservationBusinessStatus({ status: 'completed' }, { billedTotal: 100, totalPaid: 0 }), 'pending');
  assert.equal(reservationBusinessStatus({ status: 'reserved', complimentary: true }, { billedTotal: 0, totalPaid: 0 }), 'completed');
  assert.equal(reservationServiceExecuted({ status: 'completed', createdByAdmin: false }), false);
  assert.equal(reservationServiceExecuted({ status: 'completed', createdByAdmin: false, operations: { serviceExecuted: true } }), true);
});

test('el marcado automático usa el inicio local y la demora de la excursión; se recalcula al cambiar la fecha', () => {
  const reservation = { status: 'reserved', date: '2027-01-09', operations: { pickupTime: '08:15' } };
  const legacyOptions = { hotels: [], providers: [] };
  const defaults = packageOperationsSchema.parse(legacyOptions);
  assert.equal(defaults.serviceCompletionDelayHours, 3);
  assert.equal(defaults.serviceStartTime, '');
  const settings = { ...defaults, serviceStartTime: '09:30' };
  assert.equal(serviceCompletionDueAt(reservation, settings), Date.parse('2027-01-09T15:30Z'));
  const updated = { ...settings, serviceCompletionDelayHours: 5 };
  assert.equal(serviceCompletionDueAt(reservation, updated), Date.parse('2027-01-09T17:30Z'));
  assert.equal(serviceCompletionDueAt({ ...reservation, date: '2027-01-10', timeZone: 'America/Lima' }, updated), Date.parse('2027-01-10T19:30Z'));
  assert.equal(serviceCompletionDueAt({ ...reservation, serviceStartTime: '23:00' }, defaults), Date.parse('2027-01-10T05:00Z'));
  assert.equal(serviceCompletionDueAt({ ...reservation, serviceStartTime: '09:30' }, { ...defaults, serviceCompletionDelayHours: 0 }), Date.parse('2027-01-09T12:30Z'));
  for (const invalid of [-1, 1.5, 169]) {
    assert.equal(packageOperationsSchema.safeParse({ ...legacyOptions, serviceCompletionDelayHours: invalid }).success, false);
  }
});

test('no se marca un servicio cancelado, ya realizado o con datos inválidos', () => {
  const reservation = { status: 'reserved', date: '2027-01-08', serviceStartTime: '10:00' };
  for (const update of [
    { status: 'cancelled' }, { cancelledByOperator: true }, { status: 'pending' },
    { serviceExecutedAt: new Date('2027-01-08T16:00Z') }, { operations: { serviceExecuted: true } },
    { date: 'sin-fecha' }, { date: '2027-02-30' }, { serviceStartTime: '25:00' }, { timeZone: 'Mars/Olympus' },
  ]) {
    assert.equal(serviceCompletionDueAt({ ...reservation, ...update }, undefined), null);
  }
});

test('sin horario se esperan 24 horas locales, sin usar el retiro ni sumar la demora configurada', () => {
  const pickupOnly = { status: 'reserved', date: '2027-01-09', departureTime: '10:00', operations: { pickupTime: '10:00' } };
  const midnight = Date.parse('2027-01-10T03:00Z');
  assert.equal(serviceCompletionDueAt(pickupOnly, { serviceCompletionDelayHours: 168 }), midnight);
  assert.equal(serviceCompletionDueAt({ ...pickupOnly, operations: undefined, pickupPointTime: '10:00' }, undefined), midnight);
  for (const paymentMethod of ['mercadopago', 'wetravel']) {
    assert.equal(serviceCompletionDueAt({ ...pickupOnly, operations: undefined, paymentMethod }, undefined), midnight);
  }
  assert.equal(serviceCompletionDueAt({ ...pickupOnly, serviceStartTime: '11:00' }, undefined), Date.parse('2027-01-09T17:00Z'));
  assert.equal(serviceCompletionDueAt({ ...pickupOnly, operations: undefined, serviceStartTime: '' }, undefined), Date.parse('2027-01-09T16:00Z'));
  assert.equal(serviceCompletionDueAt({ status: 'reserved', date: '2020-12-31', timezone: 'America/Lima' }, undefined), Date.parse('2021-01-01T05:00Z'));
  assert.deepEqual(serviceCompletionDateBounds(Date.parse('2027-01-20T23:00Z')), { firstDate: '2027-01-12', lastDate: '2027-01-21' });
});

test('la revisión incluye el historial, revalida cambios y registra una sola vez cada servicio vencido', async () => {
  const now = Date.parse('2027-01-10T03:00Z');
  const records: Record<string, Record<string, unknown>> = {
    old: { status: 'reserved', date: '2020-01-01', operations: { serviceExecuted: false } },
    yesterday: { status: 'reserved', date: '2027-01-09' },
    today: { status: 'reserved', date: '2027-01-10' },
    missing: { status: 'reserved' },
    moved: { status: 'reserved', date: '2021-06-10' },
    cancelled: { status: 'reserved', date: '2021-06-10' },
    done: { status: 'reserved', date: '2021-06-10', serviceExecutedAt: now },
  };
  const audits: string[] = [];
  const snapshot = (id: string) => ({ id, data: () => records[id], get: (key: string) => records[id][key] });
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ id, name }),
      orderBy: () => ({ select: () => ({ limit: () => ({ get: () => ({
        docs: Object.keys(records).map(snapshot), size: Object.keys(records).length,
      }) }) }) }),
    }),
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      get: ({ id }: { id: string }) => snapshot(id),
      update: ({ id }: { id: string }, fields: Record<string, unknown>) => Object.assign(records[id], fields),
      create: (_ref: unknown, data: { recordId: string }) => audits.push(data.recordId),
    }),
  } as unknown as Firestore;
  const actor = { uid: 'admin', role: 'admin' as const, email: null, ip: null, browser: null };
  const before = await reviewServicePage(db, null, null, now - 1);
  assert.equal(before.ids.includes('yesterday'), false);
  const page = await reviewServicePage(db, null, null, now);
  assert.deepEqual(page, { scanned: 7, ids: ['old', 'yesterday', 'moved', 'cancelled'], upcoming: 1, invalid: 1, cursor: null });
  records.moved.date = '2027-01-11';
  records.cancelled.status = 'cancelled';
  assert.deepEqual(await applyDueServices(db, page.ids, actor, now), { completed: 2, skipped: 2, failed: 0 });
  assert.equal(records.old['operations.serviceExecuted'], true);
  assert.equal(records.yesterday.operations, undefined);
  assert.deepEqual(await applyDueServices(db, page.ids, actor, now), { completed: 0, skipped: 4, failed: 0 });
  assert.deepEqual(audits.sort(), ['old', 'yesterday']);
});

test('el cierre de pendientes exige cobro total vigente, lo revalida y audita el cambio de estado', async () => {
  const now = Date.parse('2026-12-17T03:00Z');
  const sale = { status: 'pending', date: '2026-12-02', amountTotal: 10000, currency: 'ars', paidAt: now - 1 };
  const paid = { amount: 10000, status: 'paid', method: 'cash', currency: 'ars' };
  const payments: Record<string, object[]> = {
    full: [paid], partial: [{ ...paid, amount: 9000 }], reversed: [paid, { ...paid, movementType: 'refund' }],
    voided: [{ ...paid, status: 'voided' }], missing: [], wrongCurrency: [{ ...paid, currency: 'usd' }],
    pending: [{ ...paid, status: 'pending' }], changed: [paid], future: [paid], disputed: [paid], cancelled: [paid],
  };
  const records: Record<string, Record<string, unknown>> = Object.fromEntries(Object.keys(payments).map(id => [id, { ...sale }]));
  records.future.date = '2026-12-17';
  records.disputed.wetravelStatus = 'disputed';
  records.cancelled.cancelledByOperator = true;
  const audits: { changes: { field: string; before: unknown; after: unknown }[] }[] = [];
  const snapshot = (id: string) => saleDoc(id, { ...records[id] }, payments[id]);
  const db = {
    collection: () => ({
      doc: (id: string) => ({ id, collection: () => ({ id, payment: true }) }),
      orderBy: () => ({ select: () => ({ limit: () => ({ get: () => ({
        docs: Object.keys(records).map(snapshot), size: Object.keys(records).length,
      }) }) }) }),
    }),
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => run({
      get: ({ id, payment }: { id: string; payment?: boolean }) =>
        payment ? { docs: payments[id].map(data => ({ data: () => data })) } : snapshot(id),
      update: ({ id }: { id: string }, fields: Record<string, unknown>) => Object.assign(records[id], fields),
      create: (_ref: unknown, data: typeof audits[number]) => audits.push(data),
    }),
  } as unknown as Firestore;
  const actor = { uid: 'cron', role: 'system' as const, email: null, ip: null, browser: null };
  const review = await reviewServicePage(db, null, null, now);
  assert.deepEqual(review.ids, ['full', 'changed']);
  assert.equal(review.upcoming, 1);
  payments.changed = [{ ...paid, correctedBy: 'replacement' }];
  assert.deepEqual(await applyDueServices(db, review.ids, actor, now), { completed: 1, skipped: 1, failed: 0 });
  assert.equal(records.full.status, 'reserved');
  assert.ok(records.full.serviceExecutedAt);
  assert.equal(records.changed.status, 'pending');
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0].changes.find(change => change.field === 'status'), { field: 'status', before: 'pending', after: 'reserved' });
  assert.deepEqual((await reviewServicePage(db, null, null, now)).ids, []);
});

test('el cron retoma el historial por ID sin bloquear las salidas recientes y vuelve a recorrerlo al día siguiente', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-10T12:00Z') });
  const checkpoints = new Map<string, unknown>();
  const ids = Array.from({ length: 41 }, (_, n) => `old-${100 + n}`);
  const seen: string[] = [];
  const db = {
    collection(name: string) {
      if (name === 'systemJobs') return { doc: (id: string) => {
        const save = async (value: unknown) => { checkpoints.set(id, value); return { writeTime: 1 }; };
        return { get: async () => ({ data: () => checkpoints.get(id), updateTime: checkpoints.has(id) ? 1 : undefined }),
          create: save, update: save };
      } };
      assert.equal(name, 'reservas');
      let recent = false;
      let offset = 0;
      let limit = 0;
      return {
        where() { recent = true; return this; },
        orderBy() { return this; },
        startAfter(id: string) { offset = ids.indexOf(id) + 1; return this; },
        select() { return this; },
        limit(n: number) { limit = n; return this; },
        async get() {
          if (recent) return { docs: [], size: 0 };
          const batch = ids.slice(offset, offset + limit);
          seen.push(...batch);
          t.mock.timers.tick(36_000);
          return { docs: batch.map(id => ({ id, data: () => ({ status: 'cancelled' }) })), size: batch.length };
        },
      };
    },
  } as unknown as Firestore;
  assert.equal((await completeDueServices(db)).hasMore, true);
  assert.equal((await completeDueServices(db)).hasMore, false);
  assert.deepEqual(seen, ids);
  assert.equal((await completeDueServices(db)).history.scanned, 0);
  t.mock.timers.tick(86_400_000);
  assert.equal((await completeDueServices(db)).hasMore, true);
  assert.equal(seen[ids.length], ids[0]);
});

test('el aviso de WhatsApp usa la plantilla corta y calcula mañana en Argentina', () => {
  const message = (data: Parameters<typeof reservationWhatsAppUrl>[0]) =>
    new URL(reservationWhatsAppUrl(data)).searchParams.get('text')!;
  const reservation = {
    reservationCode: '000042', customerName: 'ANA PÉREZ', packageTitle: 'GLACIARES IDA Y VUELTA', date: '2026-12-11',
    departureTime: '09:00', people: 2, selectedSeats: ['A1', 'A2'],
    selectedExtras: [{ label: 'Navegación', scope: 'per_person', amount: 432100 }, { label: 'Lunch', scope: 'per_booking' }],
    operations: { pickupTime: '08:00', pickupAddress: 'TERMINAL', notes: 'NOTA INTERNA' },
  };
  const full = new URL(reservationWhatsAppUrl(reservation, ['card'], { incomplete: false, rows: [
    { label: 'Total', value: 'ARS 100.000', emphasis: 'total' },
    { label: 'Estado del pago', value: 'Pago completado', emphasis: 'paymentState' },
  ] }, new Date('2026-12-11T02:59:00Z'))).searchParams.get('text');
  assert.equal(full, [
    '¡Hola, ANA PÉREZ x 2!',
    'Te confirmamos tu excursión para mañana: GLACIARES IDA Y VUELTA.',
    '',
    'Fecha: 11/12/2026',
    'Horario de encuentro: 08:00',
    'Punto de encuentro: TERMINAL',
    'Pasajeros: 2',
    'Medio de pago: Tarjeta',
    'Código de reserva: 000042',
    '',
    'Estado del pago: Pago completado',
    '',
    'Seguinos en nuestras redes sociales: @baftravel',
    '',
    'Si tenés alguna consulta o querés sumar otra excursión a tu viaje, respondé este mensaje. Con gusto te ayudamos a elegir.',
    '',
    '¡Nos vemos pronto!',
    'BAFT STAFF',
  ].join('\n'));
  const afterMidnight = new URL(reservationWhatsAppUrl(reservation, [], null, new Date('2026-12-11T03:00:00Z'))).searchParams.get('text')!;
  assert.match(afterMidnight, /Te confirmamos tu excursión: GLACIARES IDA Y VUELTA\./);
  assert.doesNotMatch(afterMidnight, /para mañana|Pago completado/);
  const partial = message({});
  assert.match(partial, /^¡Hola!/);
  assert.match(partial, /Horario de encuentro: A confirmar\nPunto de encuentro: A confirmar/);
  assert.match(partial, /Estado del pago: A confirmar/);
  assert.doesNotMatch(partial, /Código de reserva|code=|Adicionales incluidos|Horario de salida|Medio de pago/);
  assert.match(message({ customerName: 'Ana Pérez x 2', people: 3 }), /^¡Hola, Ana Pérez x 3!/);
  assert.match(message({ customerName: 'Ana Pérez' }), /^¡Hola, Ana Pérez!/);
});

test('WhatsApp muestra solo los medios de cobros acreditados y no duplica sus etiquetas', () => {
  const reservation = { customerName: 'Ana Pérez', status: 'reserved', currency: 'ARS', amountTotal: 20000, paymentMethod: 'admin' };
  const payment = { amount: 12345, status: 'paid', method: 'transfer', movementType: 'payment', currency: 'ars' };
  const methods = computeVentaFinance(reservation, [
    payment,
    { ...payment, method: 'transferencia', status: 'recorded' },
    { ...payment, method: 'cash' },
    { ...payment, method: 'mercadopago', status: 'pending' },
    { ...payment, method: 'card', status: 'voided' },
    { ...payment, method: 'card', correctedBy: 'replacement' },
    { ...payment, method: 'card', movementType: 'refund' },
    { ...payment, method: 'card', movementType: 'discount' },
    { ...payment, method: 'card', currency: 'usd' },
  ]).accreditedPaymentMethods;
  const text = new URL(reservationWhatsAppUrl(reservation, methods)).searchParams.get('text')!;
  assert.match(text, /Medio de pago: Transferencia, Efectivo\n/);
  assert.doesNotMatch(text, /Tarjeta|Mercado Pago|12345/);
  assert.deepEqual(computeVentaFinance(reservation, [{ ...payment, status: 'pending' }]).accreditedPaymentMethods, []);
  assert.deepEqual(computeVentaFinance({ ...reservation, paidAt: {} }, []).accreditedPaymentMethods, []);
  assert.deepEqual(computeVentaFinance({ ...reservation, mercadoPagoPaymentId: 'legacy', mercadoPagoStatus: 'approved' }, []).accreditedPaymentMethods, ['mercadopago']);
});

test('WhatsApp usa el teléfono guardado más reciente y permite elegir destinatario si el número falta o es ambiguo', () => {
  const reservation = { customerName: 'Ana Pérez', reservationCode: 'BAFT-42' };
  const url = (customerPhone?: string, customerCountry?: string) =>
    new URL(reservationWhatsAppUrl({ ...reservation, customerPhone, customerCountry }));
  const share = url();
  const direct = url('+54 9 2966 70-1907');
  assert.equal(share.pathname, '/');
  assert.equal(direct.pathname, '/5492966701907');
  assert.equal(direct.search, share.search);
  assert.equal(url('+54 2966 70-1907').pathname, '/5492966701907');
  assert.equal(url('02966 15-701907', 'Argentina').pathname, direct.pathname);
  assert.equal(url('11 5555-5500').pathname, '/5491155555500');
  assert.equal(url('00 55 (11) 91234-5678', 'Argentina').pathname, '/5511912345678');
  assert.equal(url('+1 (202) 555-0142').pathname, '/12025550142');
  assert.equal(url('11 91234-5678', 'Brasil').pathname, '/');
  assert.equal(url('+54').pathname, '/');
  assert.equal(url('12345678').pathname, '/');
  assert.equal(url('+1 (202) 555-0142 ext 40').pathname, '/');
});

test('el alta manual admite hoy en Argentina y descarta salidas pasadas o inválidas', () => {
  const midnight = new Date('2026-12-17T03:00:00Z');
  const today = argentinaDateKey(midnight);
  assert.equal(manualDepartureError('2026-12-16', argentinaDateKey(new Date(+midnight - 1))), undefined);
  assert.match(manualDepartureError('2026-12-16', today)!, /ya pasó/);
  assert.match(manualDepartureError('2027-02-29', today)!, /válida/);
  for (const date of ['2026-12-17', '2027-01-01', 'sin-fecha']) assert.equal(manualDepartureError(date, today), undefined);
});

test('el alta manual exige que el estado elegido coincida con el cobro real', () => {
  const today = '2026-12-01';
  const payment = { method: 'transfer' as const, amount: 3000, occurredOn: today };
  assert.equal(initialReservationStatusError('pending', 10000), undefined);
  assert.equal(initialReservationStatusError('cancelled', 10000), undefined);
  assert.match(initialReservationStatusError('pending', 10000, payment)!, /no admite/);
  assert.match(initialReservationStatusError('cancelled', 10000, payment)!, /no admite/);
  assert.match(initialReservationStatusError('reserved', 10000)!, /medio/);
  assert.equal(initialReservationStatusError('reserved', 10000, payment, false, today), undefined);
  assert.match(initialReservationStatusError('reserved', 10000, { ...payment, amount: 10000 }, false, today)!, /menor/);
  assert.match(initialReservationStatusError('reserved', 10000, { ...payment, amount: 10001 }, false, today)!, /superar/);
  assert.match(initialReservationStatusError('reserved', 10000, { ...payment, occurredOn: '2026-02-30' }, false, today)!, /fecha/);
  assert.match(initialReservationStatusError('reserved', 10000, { ...payment, occurredOn: '2026-12-02' }, false, today)!, /fecha/);
  assert.match(initialReservationStatusError('completed', 10000, payment, false, today)!, /cubrir el total/);
  assert.equal(initialReservationStatusError('completed', 10000, { ...payment, amount: 10000 }, false, today), undefined);
  assert.match(initialReservationStatusError('completed', 0)!, /Registrar cortesía/);
  assert.equal(initialReservationStatusError('completed', 0, undefined, true), undefined);
  assert.match(initialReservationStatusError('completed', 10000, undefined, true)!, /total cero/);
});

test('editar pasajeros conserva tarifas pactadas y sólo escala adicionales por persona', () => {
  const reservation = {
    people: 2, peopleMinors: 1, baseSubtotalAmount: 15000, amountTotal: 18000,
    unitAmountAdults: 10000, unitAmountMinors: 5000,
    selectedExtras: [
      { code: 'packageAddon', label: 'Almuerzo', amount: 1000, scope: 'per_person' },
      { code: 'manualExtra', label: 'Traslado', amount: 1000, scope: 'per_booking' },
    ],
  } as const;
  const { pricing: increased } = repriceItinerary({ ...reservation, selectedExtras: [...reservation.selectedExtras] }, undefined, 2, 1);
  assert.equal(increased.baseSubtotalAmount, 25000);
  assert.equal(increased.amountTotal, 29000);
  assert.deepEqual(increased.selectedExtras.map((extra) => extra.amount), [3000, 1000]);
  const { pricing: reduced } = repriceItinerary({ ...increased, people: 3, peopleMinors: 1 }, undefined, 1, 0);
  assert.equal(reduced.amountTotal, 12000);
  assert.throws(() => repriceItinerary({ ...increased, people: 3, amountTotal: 28000 }, undefined, 1, 0), /no coincide/);
});

function rescheduleFixture() {
  const reservation = {
    id: 'sample', packageId: 'bus', date: '2026-09-19', people: 8, peopleAdults: 8, peopleMinors: 0,
    currency: 'ars', status: 'reserved', createdByAdmin: true, paymentMethod: 'admin', pricingMode: 'fixed',
    baseSubtotalAmount: 40_000_000, unitAmountAdults: 5_000_000, unitAmountMinors: 5_000_000,
    amountTotal: 104_000_000, extrasTotalAmount: 64_000_000,
    selectedExtras: [{ code: 'packageAddon', label: 'Navegación', amount: 64_000_000, unitAmount: 8_000_000, scope: 'per_person' }],
  } as Reservation;
  const departure = { fecha: '2026-12-28', precio: 56000 };
  const pkg = { precio: 60000, moneda: 'ARS', salidas: [{ fecha: reservation.date, precio: 50000 }, departure] };
  const payment = { amount: 30_000_000, status: 'paid', method: 'transfer', movementType: 'payment', currency: 'ars' };
  const ledger: Array<{ id: string; kind: string }> = [];
  const updates: Record<string, unknown>[] = [];
  const docRef = (path: string) => ({ path, collection: (name: string) => collection(`${path}/${name}`) });
  const collection = (path: string) => ({
    path, doc: (id: string) => docRef(`${path}/${id}`), where: () => ({ path }),
  });
  const db = {
    collection,
    runTransaction: async (update: (tx: unknown) => Promise<unknown>) => update({
      async get(ref: { path: string }) {
        switch (ref.path) {
          case 'reservas/sample': return { exists: true, id: 'sample', updateTime: { seconds: 1, nanoseconds: 0 }, data: () => reservation };
          case 'paquetes/bus': return { exists: true, data: () => pkg };
          case 'reservas/sample/payments': return { docs: [{ data: () => payment }] };
          case 'operationsLedger': return { docs: ledger.map((entry) => ({ id: entry.id, data: () => entry })) };
          default: throw new Error(`Inesperado: ${ref.path}`);
        }
      },
      update(ref: { path: string }, fields: Record<string, unknown>) {
        assert.equal(ref.path, 'reservas/sample');
        updates.push(fields);
      },
    }),
  } as unknown as Firestore;
  const change = (input: Record<string, unknown>) => changeReservationItinerary(
    db, reservation, itinerarySchema.parse({ date: departure.fecha, ...input }), 'admin@example.test', 'Cambio solicitado',
  );
  return { change, departure, pkg, payment, ledger, updates, reservation };
}

test('reprogramar aplica la tarifa vigente de la salida, conserva los adicionales y calcula el saldo', async () => {
  const { change, departure, updates, reservation } = rescheduleFixture();
  const previous = await change({ preview: true });
  assert.equal(previous.beforeFare?.unitAmountAdults, 5_000_000);
  assert.equal(previous.fare?.unitAmountAdults, 5_600_000);
  assert.equal(previous.beforeTotal, 104_000_000);
  assert.equal(previous.total, 108_800_000);
  assert.equal(previous.balance, 78_800_000);
  assert.equal(updates.length, 0);
  await assert.rejects(change({}), /vista previa/);
  departure.precio = 57000;
  await assert.rejects(change({ revision: previous.revision }), /tarifa cambió/);
  departure.precio = 56000;
  await change({ revision: previous.revision });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].date, departure.fecha);
  assert.equal(updates[0].baseSubtotalAmount, 44_800_000);
  assert.equal(updates[0].pricingBaseUnitAmount, 5_600_000);
  assert.equal(updates[0].amountTotal, 108_800_000);
  assert.deepEqual(updates[0].selectedExtras, reservation.selectedExtras);
  assert.equal((updates[0].pricingSnapshot as { amountTotal: number }).amountTotal, 108_800_000);
  assert.match(JSON.stringify(updates[0].statusHistory), /400\.000,00 ARS → 448\.000,00 ARS.*Cambio solicitado/);
});

test('reprogramar respeta pagos y liquidaciones, evita cambiar moneda y conserva cortesías', async () => {
  const { change, pkg, payment, ledger, updates, reservation } = rescheduleFixture();
  payment.status = 'pending';
  await assert.rejects(change({ preview: true }), /pago en curso/);
  payment.status = 'paid';
  ledger.push({ id: 'hotel', kind: 'hotel_payment' });
  await assert.rejects(change({ preview: true }), /liquidación/);
  ledger.length = 0;
  pkg.moneda = 'USD';
  await assert.rejects(change({ preview: true }), /otra moneda/);
  pkg.moneda = 'ARS';
  const simultaneous = await change({ preview: true, adults: 7, minors: 2 });
  assert.equal(simultaneous.fare?.baseSubtotalAmount, 50_400_000);
  assert.equal(simultaneous.extrasTotalAmount, 72_000_000);
  pkg.salidas[0].precio = 60000;
  const sameDeparture = await change({ preview: true, date: reservation.date, adults: 9 });
  assert.equal(sameDeparture.fare?.unitAmountAdults, 5_000_000);
  pkg.salidas[1].precio = 45000;
  payment.amount = 104_000_000;
  const lowerFare = await change({ preview: true });
  assert.equal(lowerFare.total, 100_000_000);
  assert.equal(lowerFare.balance, -4_000_000);
  reservation.complimentary = true;
  const courtesy = await change({ preview: true });
  assert.equal(courtesy.total, courtesy.beforeTotal);
  assert.equal(updates.length, 0);
});

test('la operación usa únicamente proveedores activos de la excursión y conserva las asignaciones históricas', async () => {
  const rule = { type: 'per_person', value: 3500, currency: 'ARS' } as const;
  const rules = ['sur', 'norte', 'inactivo'].map((providerId) => ({ providerId, rule }));
  const packageOps = { ...EMPTY_PACKAGE_OPERATIONS, providers: rules, costsComplete: true };
  const counterparties = {
    sur: { kind: 'provider', name: 'Operador Sur', active: true },
    norte: { kind: 'provider', name: 'Operador Norte', active: true },
    inactivo: { kind: 'provider', name: 'Proveedor anterior', active: false },
  };
  const db = {
    collection: () => ({ doc: (id: string) => ({ id, get: async () => ({ data: () => packageOps }) }) }),
    getAll: async (...refs: Array<{ id: keyof typeof counterparties }>) =>
      refs.map(({ id }) => ({ id, exists: id in counterparties, data: () => counterparties[id] })),
  } as unknown as Firestore;
  const options = { selectProvider: true, db };
  assert.deepEqual(await loadReservationCatalog(db, 'excursion'), {
    providers: [{ id: 'norte', name: 'Operador Norte', rule }, { id: 'sur', name: 'Operador Sur', rule }],
    sellerHotelIds: null,
  });
  await assert.rejects(snapshotOperations(EMPTY_RESERVATION_OPERATIONS, packageOps, options), /Seleccioná un proveedor/);
  for (const providerId of ['inactivo', 'otro']) {
    await assert.rejects(snapshotOperations({ ...EMPTY_RESERVATION_OPERATIONS, providerId }, packageOps, options), /no está disponible/);
  }
  const operations = await snapshotOperations({ ...EMPTY_RESERVATION_OPERATIONS, providerId: 'sur' }, packageOps, options);
  assert.deepEqual(operations.providers, [{ providerId: 'sur', name: 'Operador Sur', rule, rateBasis: 'commission_on_net_sale', rateSource: 'catalog', zeroCostConfirmed: false }]);
  assert.equal('providerId' in operations, false);
  const web = await snapshotOperations(EMPTY_RESERVATION_OPERATIONS, { ...packageOps, providers: [rules[0]],
    addonProviders: [{ addonId: 'transfer', independent: true, providerId: 'norte', percent: 65.5 }] },
    { db, webExtras: [{ source: 'packageAddon:transfer', label: 'Traslado', amount: 10000 }] });
  assert.equal(web.providers.length, 1);
  assert.equal(web.addonProviders?.[0].providerId, 'norte');
  assert.equal(web.addonProviders?.[0].percent, 65.5);
  const usdRule = { type: 'per_booking', value: 25, currency: 'USD' } as const;
  const scopedTerms = { ...rules[0], overrides: [{ rule: usdRule }] };
  const usd = await snapshotOperations(EMPTY_RESERVATION_OPERATIONS, { ...packageOps, providers: [scopedTerms] }, { ...options, currency: 'usd' });
  assert.deepEqual(usd.providers[0].rule, usdRule);
  assert.ok(!('overrides' in usd.providers[0]));
  const unsupported = await snapshotOperations(EMPTY_RESERVATION_OPERATIONS, { ...packageOps, providers: [scopedTerms] }, { ...options, currency: 'BRL' });
  assert.equal(unsupported.providers[0].providerId, 'sur');
  assert.equal(unsupported.providers[0].rule, null);
  assert.equal((await loadReservationCatalog(db, 'excursion', 'USD')).providers[0].rule, undefined);
  const single = await snapshotOperations(EMPTY_RESERVATION_OPERATIONS, { ...packageOps, providers: rules.slice(1) }, options);
  assert.equal(single.providers[0].providerId, 'norte');
  const empty = await snapshotOperations(EMPTY_RESERVATION_OPERATIONS, { ...packageOps, providers: rules.slice(2) }, options);
  assert.deepEqual(empty.providers, []);
  assert.equal(empty.costsComplete, false);
  const history = [{ providerId: 'removed', name: 'Operador histórico', rule }];
  const preserved = await snapshotOperations(EMPTY_RESERVATION_OPERATIONS, packageOps, {
    db, preserveProviders: { providers: history, costsComplete: true },
  });
  assert.deepEqual(preserved.providers, history);
  assert.deepEqual(reservationOperationLabels({
    operations: { ...operations, sellerHotelId: 'venta', sellerHotelName: 'Hotel Lago', pickupType: 'hotel',
      pickupHotelId: 'retiro', pickupHotelName: 'Hotel Centro', pickupAddress: 'Av. Roca 100', pickupTime: '07:30' },
  }), { sellerHotel: 'Hotel Lago', pickupLabel: 'Hotel de retiro', pickup: 'Hotel Centro — Av. Roca 100', pickupTime: '07:30', providers: 'Operador Sur' });
  assert.equal(reservationOperationLabels({ customerHotel: 'Hostería histórica' }).pickup, 'Hostería histórica');
});

test('los hoteles confirmados limitan asignaciones nuevas y cambios de vendedor, sin tocar el retiro ni la comisión histórica', async () => {
  const rate = { type: 'percent', value: 12, currency: 'ARS' } as const;
  const historicalRate = { ...rate, value: 8 };
  const counterparties = {
    nuevo: { kind: 'hotel', active: true, name: 'Hotel confirmado', commissions: { cash: rate } },
    retiro: { kind: 'hotel', active: true, name: 'Hotel de retiro', address: 'Avenida 123' },
    anterior: { kind: 'hotel', active: true, name: 'Hotel anterior', commissions: { cash: rate } },
    inactivo: { kind: 'hotel', active: false, name: 'Hotel inactivo' },
  };
  let packageOps = { ...EMPTY_PACKAGE_OPERATIONS, sellerHotelIds: ['nuevo', 'inactivo'] };
  const db = {
    collection: () => ({ doc: (id: string) => ({ id, get: async () => ({ data: () => packageOps }) }) }),
    getAll: async (...refs: Array<{ id: keyof typeof counterparties }>) =>
      refs.map(({ id }) => ({ id, exists: id in counterparties, data: () => counterparties[id] })),
  } as unknown as Firestore;
  const input = { ...EMPTY_RESERVATION_OPERATIONS, sellerHotelId: 'nuevo', pickupHotelId: 'retiro', pickupType: 'hotel', commissionMethod: 'cash' } as const;
  assert.deepEqual((await loadReservationCatalog(db, 'excursion')).sellerHotelIds, ['nuevo', 'inactivo']);
  const current = await snapshotOperations(input, packageOps, { db });
  assert.deepEqual(current.commissions, { cash: rate });
  assert.equal(current.pickupAddress, 'Avenida 123');
  await assert.rejects(snapshotOperations({ ...input, sellerHotelId: 'inactivo' }, packageOps, { db }), /está inactivo/);
  await assert.rejects(snapshotOperations({ ...input, sellerHotelId: 'anterior' }, packageOps, { db }), /ya no está confirmado/);
  const history = { sellerHotelId: 'fuera-del-directorio', sellerHotelName: 'Nombre guardado', commissions: { cash: historicalRate } };
  const saved = await snapshotOperations({ ...input, sellerHotelId: history.sellerHotelId, notes: 'Nuevo horario acordado' }, packageOps, { db, previousSeller: history });
  assert.equal(saved.sellerHotelName, history.sellerHotelName);
  assert.deepEqual(saved.commissions, history.commissions);
  assert.equal(saved.notes, 'Nuevo horario acordado');
  assert.deepEqual((await snapshotOperations(input, packageOps, { db, previousSeller: history })).commissions, { cash: rate });
  packageOps = { ...packageOps, sellerHotelIds: [] };
  assert.deepEqual((await loadReservationCatalog(db, 'excursion')).sellerHotelIds, []);
  await assert.rejects(snapshotOperations(input, packageOps, { db, previousSeller: history }), /ya no está confirmado/);
  assert.equal((await snapshotOperations({ ...input, sellerHotelId: '' }, packageOps, { db })).pickupHotelId, 'retiro');
  assert.equal((await snapshotOperations(input, EMPTY_PACKAGE_OPERATIONS, { db })).sellerHotelName, 'Hotel confirmado');
  assert.equal(packageOperationsSchema.safeParse({ ...packageOps, sellerHotelIds: ['nuevo', 'nuevo'] }).success, false);
});

function configureStatusLinkTest(t: TestContext) {
  const previousSecret = process.env.RESERVATION_STATUS_LINK_SECRET;
  const previousSite = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.RESERVATION_STATUS_LINK_SECRET = randomBytes(32).toString('base64url');
  process.env.NEXT_PUBLIC_SITE_URL = 'https://example.test';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.RESERVATION_STATUS_LINK_SECRET;
    else process.env.RESERVATION_STATUS_LINK_SECRET = previousSecret;
    if (previousSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previousSite;
  });
}

test('el enlace privado cifra la reserva, se puede reintentar y rechaza alteraciones, vencimiento y cambio de contacto', (t) => {
  configureStatusLinkTest(t);
  t.mock.method(Date, 'now', () => Date.parse('2027-01-02T00:00:00Z'));
  const issue = () => reservationStatusUrl('reserve-123', 'cliente@example.test', 'version-1', Date.now());
  const url = new URL(issue());
  assert.equal(url.pathname, '/consultar-reserva/detalle');
  assert.equal(url.search, '');
  assert.equal(url.href, issue());
  assert.doesNotMatch(Buffer.from(url.hash.slice(1), 'base64url').toString(), /reserve-123|cliente@example/);
  const parsed = readReservationStatusToken(url.hash.slice(1));
  assert.equal(parsed?.id, 'reserve-123');
  assert.ok(parsed);
  assert.equal(matchesReservationRecipient(parsed.recipient, 'CLIENTE@example.test', 'version-1'), true);
  assert.equal(matchesReservationRecipient(parsed.recipient, 'otro@example.test', 'version-1'), false);
  assert.equal(matchesReservationRecipient(parsed.recipient, 'cliente@example.test', 'version-2'), false);
  const tampered = Buffer.from(url.hash.slice(1), 'base64url');
  tampered[29] ^= 1;
  assert.equal(readReservationStatusToken(tampered.toString('base64url')), null);
  const expired = reservationStatusUrl('reserve-123', 'cliente@example.test', 'version-1', Date.parse('2025-01-01T00:00:00Z'));
  assert.equal(readReservationStatusToken(new URL(expired).hash.slice(1)), null);
});

test('el enlace corto de la reserva es privado, reutilizable y con vencimiento', async (t) => {
  configureStatusLinkTest(t);
  let now = Date.parse('2027-01-02T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  type Link = { id: string; recipient: string; expiresAt: Date };
  const links = new Map<string, Link>();
  const db = {
    collection: (name: string) => {
      assert.equal(name, 'reservationStatusLinks');
      return {
        doc: (hash: string) => ({
          get: async () => {
            const link = links.get(hash);
            return {
              exists: Boolean(link),
              data: () => link && { ...link, expiresAt: { toMillis: () => link.expiresAt.getTime() } },
            };
          },
          set: async (link: Link) => { links.set(hash, link); },
        }),
      };
    },
  } as unknown as Firestore;

  const issue = () => shortReservationStatusUrl(db, 'reserve-123', 'cliente@example.test', 'version-1', now);
  const url = new URL(await issue());
  const token = url.hash.slice(1);
  assert.match(url.href, /^https:\/\/example\.test\/r#[\w-]{22}$/);
  assert.equal(await issue(), url.href);
  assert.equal(links.size, 1);
  assert.doesNotMatch(JSON.stringify([...links.entries()]), new RegExp(`${token}|cliente@example`));

  const access = await readShortReservationStatusToken(db, token);
  assert.ok(access);
  assert.equal(access.id, 'reserve-123');
  assert.ok(matchesReservationRecipient(access.recipient, 'CLIENTE@example.test', 'version-1'));
  assert.equal(matchesReservationRecipient(access.recipient, 'otro@example.test', 'version-1'), false);
  assert.equal(matchesReservationRecipient(access.recipient, 'cliente@example.test', 'version-2'), false);
  const altered = `${token[0] === 'A' ? 'B' : 'A'}${token.slice(1)}`;
  assert.equal(await readShortReservationStatusToken(db, altered), null);
  const [hash, stored] = [...links.entries()][0];
  links.set(hash, { ...stored, id: 'otra-reserva' });
  assert.equal(await readShortReservationStatusToken(db, token), null);
  links.set(hash, stored);
  now = Date.parse('2028-01-02T00:00:00Z');
  assert.equal(await readShortReservationStatusToken(db, token), null);
});
