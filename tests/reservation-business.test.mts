import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { reservationBusinessStatus, reservationServiceExecuted } from '../lib/reservas/business-status.ts';
import { repriceItinerary } from '../lib/reservas/itinerary-pricing.ts';
import { manualPassengerSchema, optionalReservationEmail, passengerAge, webPassengerSchema } from '../lib/reservas/passengers.ts';
import { matchesReservationRecipient, readReservationStatusToken, reservationStatusUrl } from '../lib/reservas/status-link.ts';
import { computeVentaFinance } from '../lib/sales/finance.ts';
import { initialReservationStatusError } from '../lib/admin/manual-reservation.ts';
import { packageOperationsSchema } from '../lib/operations/schemas.ts';
import { serviceCompletionDateBounds, serviceCompletionDueAt } from '../lib/reservas/service-completion.ts';
import { reservationWhatsAppUrl } from '../lib/reservas/whatsapp-message.ts';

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
  const activation = Date.parse('2027-01-08T00:00Z');
  const reservation = { status: 'reserved', date: '2027-01-09', operations: { pickupTime: '08:15' } };
  const legacyOptions = { hotels: [], providers: [] };
  const defaults = packageOperationsSchema.parse(legacyOptions);
  assert.equal(defaults.serviceCompletionDelayHours, 3);
  assert.equal(defaults.serviceStartTime, '');
  const settings = { ...defaults, serviceStartTime: '09:30' };
  assert.equal(serviceCompletionDueAt(reservation, settings, activation), Date.parse('2027-01-09T15:30Z'));
  const updated = { ...settings, serviceCompletionDelayHours: 5 };
  assert.equal(serviceCompletionDueAt(reservation, updated, activation), Date.parse('2027-01-09T17:30Z'));
  assert.equal(serviceCompletionDueAt({ ...reservation, date: '2027-01-10', timeZone: 'America/Lima' }, updated, activation), Date.parse('2027-01-10T19:30Z'));
  assert.equal(serviceCompletionDueAt({ ...reservation, serviceStartTime: '23:00' }, defaults, activation), Date.parse('2027-01-10T05:00Z'));
  assert.equal(serviceCompletionDueAt({ ...reservation, serviceStartTime: '09:30' }, { ...defaults, serviceCompletionDelayHours: 0 }, activation), Date.parse('2027-01-09T12:30Z'));
  for (const invalid of [-1, 1.5, 169]) {
    assert.equal(packageOperationsSchema.safeParse({ ...legacyOptions, serviceCompletionDelayHours: invalid }).success, false);
  }
});

test('no se marca un servicio anterior a la activación, cancelado, ya realizado o sin un inicio válido', () => {
  const activation = Date.parse('2027-01-08T13:00Z');
  const reservation = { status: 'reserved', date: '2027-01-08', serviceStartTime: '10:00' };
  assert.notEqual(serviceCompletionDueAt(reservation, undefined, activation), null);
  for (const update of [
    { status: 'cancelled' }, { cancelledByOperator: true }, { status: 'pending' },
    { serviceExecutedAt: new Date('2027-01-08T16:00Z') }, { operations: { serviceExecuted: true } },
    { date: 'sin-fecha' }, { date: '2027-02-30' }, { serviceStartTime: '' }, { timeZone: 'Mars/Olympus' },
    { serviceStartTime: '09:59' },
  ]) {
    assert.equal(serviceCompletionDueAt({ ...reservation, ...update }, undefined, activation), null);
  }
  const pickupOnly = { status: 'reserved', date: '2027-01-09', departureTime: '10:00', operations: { pickupTime: '10:00' } };
  assert.equal(serviceCompletionDueAt(pickupOnly, undefined, activation), null);
  assert.equal(serviceCompletionDueAt({ ...pickupOnly, operations: undefined, paymentMethod: 'mercadopago' }, undefined, activation), null);
  assert.equal(serviceCompletionDueAt({ ...pickupOnly, serviceStartTime: '11:00' }, undefined, activation), Date.parse('2027-01-09T17:00Z'));
  const bounds = serviceCompletionDateBounds(activation, Date.parse('2027-01-20T23:00Z'));
  assert.deepEqual(bounds, { firstDate: '2027-01-07', lastDate: '2027-01-21', closedBefore: '2027-01-13' });
});

test('el aviso de WhatsApp usa la plantilla aprobada y el enlace de la reserva sin exponer datos internos', () => {
  const message = (data: Parameters<typeof reservationWhatsAppUrl>[0]) =>
    new URL(reservationWhatsAppUrl(data, 'https://example.test')).searchParams.get('text')!;
  const full = message({
    reservationCode: 'BAFT-42', customerName: 'Ana Pérez', packageTitle: 'Glaciares', date: '2027-01-09',
    departureTime: '09:00', people: 2, selectedSeats: ['A1', 'A2'],
    selectedExtras: [{ label: 'Navegación', scope: 'per_person', amount: 432100 }, { label: 'Lunch', scope: 'per_booking' }],
    operations: { pickupTime: '08:15', pickupAddress: 'Avenida del Lago 100', notes: 'NOTA INTERNA' },
  });
  assert.match(full, /^¡Hola, Ana Pérez!\n\nGracias por elegirnos para disfrutar de \*Glaciares\*\./);
  assert.match(full, /\*Fecha:\* 09\/01\/2027\n\*Horario de salida:\* 09:00\n\*Horario de encuentro:\* 08:15\n\*Punto de encuentro:\* Avenida del Lago 100/);
  assert.match(full, /\*Pasajeros:\* 2\n\*Butacas:\* A1, A2\n\*Código de reserva:\* BAFT-42/);
  assert.match(full, /\*Adicionales incluidos:\*\n- Navegación \(por pasajero\)\n- Lunch \(por reserva\)/);
  assert.match(full, /Podés consultar tu reserva en este enlace: https:\/\/example\.test\/consultar-reserva\?code=BAFT-42/);
  assert.match(full, /querés sumar otra excursión/);
  assert.doesNotMatch(full, /NOTA INTERNA|confirmada|432100|\p{Extended_Pictographic}/iu);
  const partial = message({});
  assert.match(partial, /^¡Hola!/);
  assert.match(partial, /Horario de encuentro:\* A confirmar\n\*Punto de encuentro:\* A confirmar/);
  assert.doesNotMatch(partial, /Código de reserva|code=|Adicionales incluidos|Horario de salida/);
});

test('WhatsApp usa el teléfono guardado más reciente y permite elegir destinatario si el número falta o es ambiguo', () => {
  const reservation = { customerName: 'Ana Pérez', reservationCode: 'BAFT-42' };
  const url = (customerPhone?: string, customerCountry?: string) =>
    new URL(reservationWhatsAppUrl({ ...reservation, customerPhone, customerCountry }, 'https://example.test'));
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
  const increased = repriceItinerary({ ...reservation, selectedExtras: [...reservation.selectedExtras] }, undefined, 2, 1);
  assert.equal(increased.baseSubtotalAmount, 25000);
  assert.equal(increased.amountTotal, 29000);
  assert.deepEqual(increased.selectedExtras.map((extra) => extra.amount), [3000, 1000]);
  const reduced = repriceItinerary({ ...increased, people: 3, peopleMinors: 1 }, undefined, 1, 0);
  assert.equal(reduced.amountTotal, 12000);
  assert.throws(() => repriceItinerary({ ...increased, people: 3, amountTotal: 28000 }, undefined, 1, 0), /no coincide/);
});

test('el enlace privado cifra la reserva, se puede reintentar y rechaza alteraciones, vencimiento y cambio de contacto', (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2027-01-02T00:00:00Z'));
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
