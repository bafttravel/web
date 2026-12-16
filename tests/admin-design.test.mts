import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { adminNavigation, canonicalAdminPath, isAdminNavigationActive } from '../lib/admin/navigation.ts';
import { referralDateLabel, referralStatus, referralStatuses } from '../lib/admin/referrals.ts';
import { adminTimeLabel, adminDateTimeLabel, adminDateTimeOrDateLabel, dateOnly, dateOnlyKey, adminReportDate, resolveAdminMovementDate } from '../lib/admin/dates.ts';
import { paymentSections, paymentKindForView, paymentPartyKind, paymentLimit, parsePaymentView } from '../lib/admin/payments.ts';
import { createPaymentSearch } from '../lib/admin/payment-search.ts';
import { fileSizeLabel, fileRejectionLabel, RECEIPT_MAX_SIZE, RECEIPT_ACCEPT } from '../lib/admin/files.ts';
import { salesChannels, salesChannelLabel } from '../lib/admin/sales-channels.ts';
import { isResendSenderConfigurationError, isValidResendSender, normalizeEmailSender } from '../lib/resend.ts';
import { appendAuditEvent, auditActor, auditChanges } from '../lib/admin/audit-server.ts';
import { archiveReservation, restoreArchivedReservation } from '../lib/admin/reservation-deletion.ts';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { matchesSalesExtras } from '../lib/admin/sales-search.ts';

test('Ventas filters extras by presence and by name, including zero-priced and unlabelled extras', () => {
  const labels = ['Navegación (por pasajero)', 'Almuerzo'];
  assert.equal(matchesSalesExtras('all', '', [], false), true);
  assert.equal(matchesSalesExtras('with', 'navegacion', labels, true), true);
  assert.equal(matchesSalesExtras('with', '', [], true), true);
  assert.equal(matchesSalesExtras('without', '', [], true), false);
  assert.equal(matchesSalesExtras('without', '', [], false), true);
  assert.equal(matchesSalesExtras('all', 'bicicleta', labels, true), false);
});

test('audit keeps actual diffs, hides credentials and ignores an untrusted forwarded IP', () => {
  const actor = auditActor(new Request('https://admin.example.test', {
    headers: { 'x-forwarded-for': '203.0.113.2', 'user-agent': 'Example browser' },
  }), { localId: 'user-2', email: 'admin@example.test' });
  assert.equal(actor.uid, 'user-2');
  assert.equal(actor.browser, 'Example browser');
  assert.equal(actor.ip, null);
  const changes = auditChanges({
    normalizedDni: 'private-dni', password: 'old-secret', document: { token: 'old-token' }, updatedAt: 1,
    passengerDetails: [{ firstName: 'Ana', document: 'private-passenger-document', passportNumber: 'private-passport' }],
    receiptUrl: 'https://storage.example.test/a?signature=old',
  }, {
    normalizedDni: 'another-dni', password: 'new-secret', document: { token: 'new-token' }, updatedAt: 2,
    passengerDetails: [{ firstName: 'Ana', document: 'other-passenger-document', passportNumber: 'other-passport' }],
    receiptUrl: 'https://storage.example.test/b?signature=new',
  });
  assert.doesNotMatch(JSON.stringify(changes), /private-dni|another-dni|old-secret|new-secret|old-token|new-token|updatedAt|signature|(?:private|other)-(?:passenger-document|passport)/);
  assert.ok(changes.some(({ field, after }) => field === 'receiptUrl' && after === 'https://storage.example.test/b'));
});

test('excursion audit keeps the responsible admin and a tariff change at the end of a large directory', () => {
  const actor = auditActor(new Request('https://admin.example.test'), { uid: 'u1', email: 'admin@example.test' });
  const before = { operations: { hotels: Array.from({ length: 300 }, (_, i) => ({
    hotelId: `h${i}`, cash: { type: 'percent', value: 10, currency: 'ARS' },
  })) } };
  const after = structuredClone(before);
  after.operations.hotels[299].cash.value = 15;
  const db = { collection: () => ({ doc: (id: string) => id }) } as unknown as Firestore;
  const saved: Array<{ id: string; actor: typeof actor; changes: ReturnType<typeof auditChanges> }> = [];
  const tx = { create: (id: string, data: Omit<typeof saved[number], 'id'>) => saved.push({ ...data, id }) } as unknown as Transaction;
  appendAuditEvent(db, tx, actor, { module: 'excursions', action: 'update', recordId: 'p1', before, after }, 'origin');
  assert.equal(saved[0].id, 'origin');
  assert.equal(saved[0].actor.uid, 'u1');
  assert.equal(saved[0].changes.length, 1);
  assert.match(JSON.stringify(saved[0].changes[0].before), /"value":10/);
  assert.match(JSON.stringify(saved[0].changes[0].after), /"value":15/);
});

test('reservation archive restores the same record, status, payments and history', async () => {
  type RecordData = Record<string, unknown>;
  const state = new Map<string, RecordData>([
    ['reservas/r1', { reservationCode: '000042', status: 'cancelled', cancelledByOperator: true,
      customerEmail: 'demo@example.test', attachments: [{ name: 'Comprobante de prueba.pdf' }],
      statusHistory: [{ status: 'cancelled' }] }],
    ['reservas/r1/payments/p1', { amount: 1000, currency: 'ARS' }],
    ['emailJobs/j1', { reservationId: 'r1', status: 'pending' }],
    ['orders/o1', { reservationIds: ['r1'] }],
    ['reservationDeletionArchives/old', { financialSnapshot: { reservationCode: '000003' } }],
  ]);
  let sequence = 0;
  const collection = (path: string) => ({
    path, doc: (id = `id-${++sequence}`) => reference(`${path}/${id}`),
    where: (key: string, _operator: string, value: unknown) => ({ path, key, value }),
  });
  const reference = (path: string) => ({ path, id: path.split('/').at(-1)!, collection: (name: string) => collection(`${path}/${name}`) });
  const snapshot = (ref: ReturnType<typeof reference>) => ({
    ref, id: ref.id, exists: state.has(ref.path), data: () => state.get(ref.path),
    get: (key: string) => state.get(ref.path)?.[key],
  });
  const db = {
    collection,
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const queued: Array<() => void> = [];
      const put = (ref: ReturnType<typeof reference>, value: RecordData) => queued.push(() => state.set(ref.path, value));
      const result = await run({
        get: async (ref: ReturnType<typeof reference> & { key?: string; value?: unknown }) => ref.id ? snapshot(ref) : (() => {
          const docs = [...state.keys()].filter((path) => path.startsWith(`${ref.path}/`) && !path.slice(ref.path.length + 1).includes('/') &&
            (!ref.key || state.get(path)?.[ref.key] === ref.value)).map((path) => snapshot(reference(path)));
          return { docs, size: docs.length };
        })(),
        getAll: async (...refs: Array<ReturnType<typeof reference>>) => refs.map(snapshot),
        create: (ref: ReturnType<typeof reference>, value: RecordData) => {
          assert.equal(state.has(ref.path), false, ref.path);
          put(ref, value);
        },
        set: put,
        update: (ref: ReturnType<typeof reference>, value: RecordData) => put(ref, { ...state.get(ref.path), ...value }),
        delete: (ref: ReturnType<typeof reference>) => queued.push(() => state.delete(ref.path)),
      });
      for (const write of queued) write();
      return result;
    },
  } as unknown as Firestore;
  const actor = { uid: 'admin-user', email: 'admin@example.test', role: 'admin' as const, ip: null, browser: null };
  await assert.rejects(archiveReservation(db, 'r1', actor, 'incorrecto'), /código de reserva/);
  assert.equal(state.has('reservas/r1'), true);
  assert.deepEqual(await archiveReservation(db, 'r1', actor, '000042'), { alreadyDeleted: false });
  assert.equal(state.has('reservas/r1'), false);
  assert.equal(state.get('emailJobs/j1')?.status, 'cancelled');
  assert.deepEqual(state.get('orders/o1')?.reservationIds, ['r1']);
  await assert.rejects(restoreArchivedReservation(db, 'r1', actor, 'stale'), /copia cambió/);
  await restoreArchivedReservation(db, 'r1', actor, String(state.get('reservationDeletionArchives/r1')?.snapshotId));
  assert.equal(state.get('reservas/r1')?.status, 'cancelled');
  assert.equal(state.get('reservas/r1')?.cancelledByOperator, true);
  assert.equal(state.get('reservas/r1')?.reservationCode, '000042');
  assert.equal(state.get('reservas/r1')?.customerEmail, 'demo@example.test');
  assert.deepEqual(state.get('reservas/r1/payments/p1'), { amount: 1000, currency: 'ARS' });
  assert.deepEqual(state.get('reservas/r1')?.attachments, [{ name: 'Comprobante de prueba.pdf' }]);
  assert.equal(state.get('emailJobs/j1')?.status, 'cancelled');
  assert.deepEqual([...state.entries()].filter(([path]) => path.startsWith('adminAuditEvents/')).map(([, event]) => event.action), ['delete', 'restore']);
  await assert.rejects(restoreArchivedReservation(db, 'r1', actor), /ya está disponible/);
  await assert.rejects(restoreArchivedReservation(db, 'old', actor), /No hay una copia completa/);
});

test('legacy email senders display BAFT without changing their address', () => {
  const address = 'baft@baftravel.com';
  for (const name of ['Baft', 'Baft Travel', 'Baftravel', 'BAFT']) {
    assert.equal(normalizeEmailSender(`${name} <${address}>`), `BAFT <${address}>`);
  }
  assert.equal(normalizeEmailSender(`"Baft • Reservas" <${address}>`), `"BAFT • Reservas" <${address}>`);
  assert.equal(normalizeEmailSender(address), address);
  assert.equal(normalizeEmailSender(`Otro remitente <${address}>`), `Otro remitente <${address}>`);
});

test('email dispatch distinguishes invalid sender configuration from retryable failures', () => {
  assert.equal(isValidResendSender('BAFT <reply@tucsdigital.app>'), true);
  assert.equal(isValidResendSender('reply@tucsdigital.app'), true);
  assert.equal(isValidResendSender('BAFT <reply@\ntucsdigital.app\n>'), false);
  assert.equal(isValidResendSender('BAFT <reply@tucsdigital>'), false);
  assert.equal(isValidResendSender('reply@tucsdigital.app,other@example.com'), false);
  assert.equal(isResendSenderConfigurationError('The tucsdigital.com domain is not verified. Please, add and verify your domain.'), true);
  assert.equal(isResendSenderConfigurationError('Invalid `from` field.'), true);
  assert.equal(isResendSenderConfigurationError('Invalid `to` field.'), false);
  assert.equal(isResendSenderConfigurationError('Too many requests. Please try again later.'), false);
});

test('a payment can be recorded before noon on the current Argentine date', () => {
  const morning = new Date('2026-12-01T12:00:00Z');
  assert.deepEqual(resolveAdminMovementDate('2026-12-01', morning), { date: morning });
  assert.deepEqual(resolveAdminMovementDate('2026-11-30', morning), { date: new Date('2026-11-30T15:00:00Z') });
  assert.deepEqual(resolveAdminMovementDate('2026-12-02', morning), { error: 'La fecha del movimiento no puede ser futura' });
  assert.deepEqual(resolveAdminMovementDate('2026-02-30', morning), { error: 'Ingresá una fecha válida para el movimiento' });

  const night = new Date('2026-12-02T02:59:59Z');
  const previous = '2026-12-01T11:20:00.000Z';
  assert.deepEqual(resolveAdminMovementDate('2026-12-01', night), { date: night });
  assert.deepEqual(resolveAdminMovementDate('2026-12-02', night), { error: 'La fecha del movimiento no puede ser futura' });
  assert.deepEqual(resolveAdminMovementDate('2026-12-01', morning, previous), { date: new Date(previous) });
  assert.deepEqual(resolveAdminMovementDate('2026-12-01', morning, '2026-12-01T15:00:00Z'), { date: morning });
});

test('payment search handles accents, multiple columns, display dates and peso amounts', () => {
  const row = {
    id: 'r1:hotel', reservationId: 'r1', reservationCode: 'BAFT-101', counterpartyId: 'h1', name: 'Hostería del Bosque',
    type: 'hotel' as const, date: '2030-01-17', excursion: 'Paseo Náutico', customer: 'Lucía Paz',
    people: 3, payable: 1234567, receivable: 0, provisional: false, receiptStatus: 'not_collected' as const,
  };
  assert.equal(createPaymentSearch('\t  ', 'ARS'), null);
  for (const query of ['HOSTERIA paseo lucia BAFT-101', '17/01/2030 $12.345,67', '2030-01-17 12345,67', '12345.67']) {
    assert.equal(createPaymentSearch(query, 'ARS')?.obligation('balance', row), true);
  }
  assert.equal(createPaymentSearch('hosteria inexistente', 'ARS')?.obligation('balance', row), false);
  assert.equal(createPaymentSearch('sin efectivo recibido', 'ARS')?.obligation('cobros-hoteles', row), true);
  const entry = {
    id: 'p1', kind: 'hotel_payment' as const, reservationId: 'r1', counterpartyId: 'h1', amount: 1234567,
    currency: 'ARS' as const, method: 'transfer', note: 'Pago único', occurredAt: '2030-01-18T02:30:00.000Z',
    recordedBy: 'admin@example.test', receiptUrl: '', reversalOf: '',
  };
  const reversal = { ...entry, id: 'r2', kind: 'reversal' as const, reversalOf: entry.id, note: 'Duplicado' };
  assert.equal(createPaymentSearch('2030-01-17 anulado DUPLICADO', 'ARS')?.history(entry, row.name, row.reservationCode, reversal), true);
  assert.equal(createPaymentSearch('anulado', 'ARS')?.history(entry, row.name), false);
});

test('initial collection belongs to reservation creation and the detail uses stored movements', () => {
  const flow = readFileSync('components/admin/ManualReservationFlow.tsx', 'utf8');
  assert.doesNotMatch(flow, /reservation-payment|¿Se recibió dinero|registrar cobro|onPaymentChange|InitialCollection/);
  const form = readFileSync('components/admin/AdminReservaForm.tsx', 'utf8');
  assert.match(form, /href="#reservation-payment"/);
  assert.doesNotMatch(form, /admin-reservation-balance|initialPartial/);
  assert.match(form, /initialReservationStatusError/);
  assert.doesNotMatch(form, /method: initialData \? 'PATCH'/);
  const detail = ['useReservationDetail', 'PaymentLedger'].map(name => readFileSync(`components/admin/reservation-detail/${name}.tsx`, 'utf8')).join('\n');
  assert.match(detail, /computeVentaFinance/);
  assert.match(detail, /paymentRows\.map/);
});
import { EMPTY_RESERVATION_OPERATIONS } from '../lib/operations/types.ts';
import { reservationOperationsSchema } from '../lib/operations/schemas.ts';

test('retired room field is neither requested nor displayed or exported', () => {
  assert.equal('room' in EMPTY_RESERVATION_OPERATIONS, false);
  const parsed = reservationOperationsSchema.parse({ ...EMPTY_RESERVATION_OPERATIONS, room: 'LEGACY-ROOM-SECRET' });
  assert.equal('room' in parsed, false);
  for (const file of [
    'components/admin/ManualReservationFlow.tsx', 'components/admin/ReservationOperationsFields.tsx',
    'components/admin/ReservationOperationsPanel.tsx', 'app/admin/reservas/[id]/page.tsx',
    ...readdirSync('components/admin/reservation-detail').filter(file => /\.tsx?$/.test(file)).map(file => `components/admin/reservation-detail/${file}`),
    'lib/vouchers/model.ts', 'lib/operations/email-content.ts', 'lib/operations/lifecycle.ts', 'lib/emails/reserva-confirmada.ts',
  ]) assert.doesNotMatch(readFileSync(file, 'utf8'), /habitaci[oó]n|\broom\b|\broomType\b/i, file);
  assert.match(readFileSync('app/api/admin/reservation-operations/route.ts', 'utf8'), /'room' in previous \? \{ room: previous.room \}/, 'editing other data preserves historical storage');
});

test('reservation detail has only one additional toggle and one form, independently of base subtotal', () => {
  const code = readFileSync('components/admin/reservation-detail/ReservationOverview.tsx', 'utf8');
  for (const pattern of [/<AddonDisclosureButton\s/g, /id="sale-addon-form"/g, /<AdminCatalogSelect\s+id="reservation-addon"/g]) assert.equal((code.match(pattern) ?? []).length, 1);
  assert.doesNotMatch(code, /extras.length > 0 \|\| typeof r.baseSubtotalAmount/);
});

test('manual creation keeps pickup time visible, removes optional logistics and embeds one review panel', () => {
  const flow = readFileSync('components/admin/ManualReservationFlow.tsx', 'utf8');
  assert.doesNotMatch(flow, /<details|Detalles opcionales|Dieta \/ alergias|Enviar confirmación y voucher|value\.diet|value\.notes|value\.automaticEmails/);
  assert.match(flow, /<AdminTimePicker id="reservation-pickup-time"/);
  const form = readFileSync('components/admin/AdminReservaForm.tsx', 'utf8');
  assert.match(form, /<ManualReservationFlow embedded/);
  assert.match(form, /dateOptions.length > 1/);
  assert.match(form, /allowedDates=\{dateOptions.length \? dateOptions : undefined\}/);
  assert.equal(EMPTY_RESERVATION_OPERATIONS.automaticEmails, true);
  assert.match(readFileSync('components/admin/ManualReservationFlow.tsx', 'utf8'), /¿Quién realizó la venta\?/);
  assert.match(readFileSync('components/admin/ManualReservationFlow.tsx', 'utf8'), /Medio de pago de la reserva/);
});

test('manual seller selection never assigns or clears pickup fields', () => {
  const flow = readFileSync('components/admin/ManualReservationFlow.tsx', 'utf8');
  assert.doesNotMatch(flow, /'same'|setPickupMode|En ese mismo hotel|Otro hotel|En un hotel/);
  assert.match(flow, /const pickupMode = value.pickupType/);
  assert.match(flow, /onChange\(\{ \.\.\.value, sellerHotelId: hotel.id \}\)/);
  assert.match(flow, /onChange\(\{ \.\.\.value, sellerHotelId: '', commissionMethod: '' \}\)/);
  assert.match(flow, />Hotel<\/button>/);
  assert.match(flow, />Otro<\/button>/);
});

test('admin navigation has a single Dashboard and no duplicated or legacy redirect destinations', () => {
  const items = adminNavigation.flatMap((g) => [...g.items]);
  assert.equal(items.filter((i) => i.href === '/admin').length, 1);
  assert.equal(new Set(items.map((i) => i.href)).size, items.length);
  assert.ok(!items.some((i) => String(i.href) === '/admin/blog'));
  assert.equal(items.find((i) => i.href === '/admin/proveedores')?.label, 'Proveedores');
  assert.equal(items.find((i) => i.href === '/admin/pagos')?.label, 'Pagos');
  assert.ok(!items.some((i) => String(i.href) === '/admin/finanzas'));
  for (const item of items) {
    assert.ok(existsSync(`app${item.href}/page.tsx`), `Missing destination: ${item.href}`);
    assert.notEqual(String(item.href), '/admin/reportes');
    assert.ok(!['/admin/stock', '/admin/butacas', '/admin/plantillas-micro'].includes(item.href));
  }
});
test('reservation and excursion aliases preserve one navigation identity', () => {
  assert.equal(canonicalAdminPath('/admin/reservas/test'), '/admin/ventas/test');
  assert.equal(isAdminNavigationActive('/admin/reservas/nueva', '/admin/ventas'), true);
  assert.equal(isAdminNavigationActive('/admin/ventas-extra', '/admin/ventas'), false);
  assert.equal(isAdminNavigationActive('/admin/excursiones/test', '/admin/paquetes'), true);
  assert.equal(isAdminNavigationActive('/admin/finanzas', '/admin'), false);
  assert.equal(canonicalAdminPath('/admin/prestadores'), '/admin/proveedores');
  assert.equal(isAdminNavigationActive('/admin/prestadores', '/admin/proveedores'), true);
  assert.match(readFileSync('app/admin/prestadores/page.tsx', 'utf8'), /redirect\('\/admin\/proveedores'\)/);
  assert.equal(canonicalAdminPath('/admin/finanzas'), '/admin/pagos');
  assert.equal(isAdminNavigationActive('/admin/finanzas', '/admin/pagos'), true);
  assert.equal(canonicalAdminPath('/admin/finanzas-extra'), '/admin/finanzas-extra');
  assert.match(readFileSync('app/admin/finanzas/page.tsx', 'utf8'), /redirect\('\/admin\/pagos'\)/);
});
test('former reports route redirects, while public component styles remain unchanged', () => {
  assert.match(readFileSync('app/admin/reportes/page.tsx', 'utf8'), /redirect\('\/admin'\)/);
  const css = readFileSync('app/admin/workspace.css', 'utf8');
  assert.match(css, /--admin-primary: #0f1f52/);
  assert.match(css, /body\[data-admin-ui='true'\]/);
  assert.match(readFileSync('components/ui/button.tsx', 'utf8'), /bg-\[#F6C000\]/);
});
test('admin typography uses one readable scale without smaller mobile overrides', () => {
  const css = readFileSync('app/admin/workspace.css', 'utf8');
  for (const [token, size] of Object.entries({ title: 24, section: 18, body: 14, caption: 12, metric: 28 })) {
    assert.match(css, new RegExp(`--admin-text-${token}: ${size}px`));
  }
  assert.doesNotMatch(css, /font-size:\s*(?:[0-9]|1[01])px/);
  assert.doesNotMatch(css, /\[class\*='text-'\]/, 'color utilities must not reset typography');
  for (const role of ['admin-section-title', 'admin-caption', 'admin-eyebrow', 'admin-metric']) assert.ok(css.includes(`.admin-content .${role}`) || css.includes(`.${role})`));
  const form = readFileSync('components/admin/AdminReservaForm.tsx', 'utf8');
  assert.equal((form.match(/role="heading" aria-level=\{2\} className="admin-section-title/g) ?? []).length, 3);
});

test('referral dates use Argentine format for Firestore, serialized timestamps and ISO dates', () => {
  const seconds = Date.parse('2026-10-15T12:00:00Z') / 1000;
  for (const value of [{ seconds }, { _seconds: seconds }, { toDate: () => new Date(seconds * 1000) }, new Date(seconds * 1000), seconds * 1000, '2026-10-15T12:00:00Z', '2026-10-15']) {
    assert.equal(referralDateLabel(value), '15/10/2026');
  }
  assert.equal(referralDateLabel('2026-10-15T01:00:00Z'), '14/10/2026');
  assert.equal(referralDateLabel({ seconds: 0 }), '31/12/1969');
});
test('invalid or missing referral dates never become the current date', () => {
  for (const value of [undefined, null, '', {}, 'invalid', '10/15/2026', '2026-02-31', '2026-02-31T12:00:00Z', new Date(NaN), { seconds: 'invalid' }, { toDate: () => { throw new Error('invalid'); } }]) {
    assert.equal(referralDateLabel(value), 'Sin fecha');
  }
});
test('referral states have Spanish labels and unknown states never leak internal codes', () => {
  assert.deepEqual(referralStatuses.map((s) => s.label), ['Pendiente', 'Lista para pagar', 'Pagada', 'Cancelada']);
  for (const status of referralStatuses) assert.equal(referralStatus(status.value).label, status.label);
  for (const value of [undefined, null, '', 'internal_status']) assert.equal(referralStatus(value).label, 'Sin informar');
});

test('admin datepickers preserve date-only values and reject impossible dates', () => {
  for (const key of ['2026-11-06', '2024-02-29', '1991-04-03']) assert.equal(dateOnlyKey(dateOnly(key)), key);
  for (const key of ['2026-02-29', '2026-02-31', '06/11/2026', '', 'sin-fecha']) assert.equal(dateOnly(key), undefined);
});
test('admin times are always 24-hour Argentine time, including midnight', () => {
  assert.equal(adminDateTimeOrDateLabel('2026-11-06'), '06/11/2026');
  assert.equal(adminDateTimeOrDateLabel('2026-11-06T03:00:00Z'), '06/11/2026 00:00');
  assert.equal(adminTimeLabel('2026-11-06T03:00:00Z'), '00:00');
  assert.equal(adminTimeLabel('2026-11-06T18:45:00Z'), '15:45');
  assert.equal(adminTimeLabel('23:59'), '23:59');
  assert.equal(adminTimeLabel('24:00'), 'Sin hora');
  assert.equal(adminDateTimeLabel('2026-11-06T01:30:00Z'), '05/11/2026 22:30');
  assert.equal(adminDateTimeLabel(undefined), 'Sin fecha');
  assert.equal(adminReportDate('Fecha', '2026-11-06'), '06/11/2026');
  assert.equal(adminReportDate('Mes', '2026-11'), '11/2026');
  assert.equal(adminReportDate('Reserva', '2026-11-06'), '2026-11-06');
});
test('all administrative date and time controls use shared pickers, not native date inputs', () => {
  function check(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) check(path);
      else if (entry.name.endsWith('.tsx')) {
        const source = readFileSync(path, 'utf8');
        assert.doesNotMatch(source, /type\s*=\s*["'](?:date|datetime-local|time)["']/, path);
        assert.doesNotMatch(source, /ArgentineDateInput/, path);
      }
    }
  }
  check('app/admin'); check('components/admin');
});

test('payments group the hotel tasks and keep previous section links working', () => {
  assert.deepEqual(paymentSections.map((s) => s.label), ['Pagos a proveedores', 'Cuentas de hoteles', 'Liquidaciones BAFT']);
  assert.equal(paymentKindForView('proveedores'), 'provider_payment');
  assert.equal(paymentPartyKind('proveedores'), 'provider');
  assert.equal(paymentKindForView('hoteles'), 'hotel_payment');
  assert.equal(paymentKindForView('cobros-hoteles'), 'hotel_receipt');
  assert.equal(paymentPartyKind('liquidaciones'), 'hotel');
  assert.equal(paymentKindForView('balance'), null);
  for (const section of ['hoteles', 'cobros-hoteles', 'balance', 'cuentas-hoteles']) assert.equal(parsePaymentView(section), 'cuentas-hoteles');
  assert.equal(parsePaymentView('caja'), 'proveedores');
  assert.equal(parsePaymentView('liquidaciones'), 'liquidaciones');
  for (const value of [undefined, '', 'invalid', ['hoteles']]) assert.equal(parsePaymentView(value), 'proveedores');
});
test('task-specific payment amounts preserve payable, receivable and offset limits', () => {
  const balance = { payable: 12000, receivable: 5000 };
  assert.equal(paymentLimit('provider_payment', balance), 12000);
  assert.equal(paymentLimit('hotel_payment', balance), 12000);
  assert.equal(paymentLimit('hotel_receipt', balance), 5000);
  assert.equal(paymentLimit('offset', balance), 5000);
  assert.equal(paymentLimit('offset', { payable: 0, receivable: 5000 }), 0);
});

test('administrative attachments use the shared library picker and never editable receipt links', () => {
  function check(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) check(path);
      else if (entry.name.endsWith('.tsx')) {
        const source = readFileSync(path, 'utf8');
        assert.doesNotMatch(source, /type\s*=\s*["']file["']/, `Native file input outside dropzone: ${path}`);
        assert.doesNotMatch(source, /value\s*=\s*\{[^}]*receiptUrl[^}]*\}/, `Editable receipt URL: ${path}`);
        assert.doesNotMatch(source, /Enlace al comprobante/i, path);
      }
    }
  }
  check('app/admin'); check('components/admin');
  const picker = readFileSync('components/admin/AdminFilePicker.tsx', 'utf8');
  assert.match(picker, /useDropzone/);
  assert.match(picker, /getInputProps/);
  assert.match(picker, /display: 'none'/);
  assert.match(picker, /type="button"/);
});
test('file validation messages and sizes stay Spanish and match receipt limits', () => {
  assert.equal(fileSizeLabel(512), '512 B');
  assert.equal(fileSizeLabel(1024), '1 KB');
  assert.equal(RECEIPT_MAX_SIZE, 4 * 1024 * 1024);
  assert.equal(fileSizeLabel(RECEIPT_MAX_SIZE), '4 MB');
  assert.match(fileRejectionLabel('file-too-large', RECEIPT_MAX_SIZE), /4 MB/);
  assert.match(fileRejectionLabel('file-invalid-type'), /formato no está permitido/);
  assert.match(fileRejectionLabel('file-too-small'), /vacío/);
  assert.match(fileRejectionLabel('too-many-files', undefined, 3), /hasta 3 archivos/);
  assert.deepEqual(Object.keys(RECEIPT_ACCEPT), ['application/pdf', 'image/jpeg', 'image/png']);
});
test('manual channels separate origin from hotel seller and do not reinterpret old data', () => {
  assert.deepEqual(salesChannels.map((channel) => channel.label), ['Front', 'Web', 'WhatsApp', 'Amigo', 'Liberado']);
  assert.equal(EMPTY_RESERVATION_OPERATIONS.channel, 'front');
  assert.equal(salesChannelLabel('backoffice'), 'Administración (anterior)');
  assert.equal(salesChannelLabel('hotel'), 'Hotel (anterior)');
});
