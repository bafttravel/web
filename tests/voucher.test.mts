import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { Webhook } from 'svix';
import { voucherData, voucherFilename } from '../lib/vouchers/model.ts';
import { voucherConditions, voucherIssuer } from '../lib/vouchers/conditions.ts';
import { renderVoucherPdf } from '../lib/vouchers/pdf.ts';
import { buildReservationVoucher } from '../lib/vouchers/server.ts';
import { buildVoucherReminder } from '../lib/vouchers/delivery.ts';
import { buildVoucherEmail } from '../lib/emails/voucher-reminder.ts';
import { emailFailureKind, immediateEmailIds, nextEmailRetryAt, pickReadyEmails } from '../lib/sales/email-batch.ts';
import { currentHandover, documentIssue, handoverKey, inspectEmails, reviewDaysUntil } from '../lib/sales/email-review.ts';
import { scheduleConflict } from '../lib/sales/mail-controls.ts';
import { needsAttention } from '../lib/admin/email-monitor.ts';
import { calendarRange, clearFilters, mailDay, matchesMail } from '../lib/admin/mailbox.ts';
import { recoverSending, retireRecipientJobs } from '../lib/sales/email-queue-server.ts';
import { obsoleteVoucherIds } from '../lib/sales/obsolete-vouchers.ts';
import { emailRequestUrl, whatsappOnlyError } from '../lib/reservas/customer-contact.ts';
import { computeVentaFinance } from '../lib/sales/finance.ts';
import { reservationBreakdown, reservationMoneyDetails, reservationMoneyTextLines } from '../lib/sales/reservation-breakdown.ts';
import { reservationWhatsAppUrl } from '../lib/reservas/whatsapp-message.ts';
import { calculateVoucherReminderSchedule, decideVoucherDelivery, sentVoucherMatchesDate, voucherScheduleFields } from '../lib/vouchers/schedule.ts';
import { migrateVoucherSchedule } from '../lib/sales/migrate-voucher-schedule.ts';
import { isNewerEmailReceipt, parseResendReceipt, readSignedResendReceipt } from '../lib/sales/email-receipts.ts';
import { selectReservationEmail, reservationEmailStatus, type ReservationCommunication } from '../lib/admin/reservation-communication.ts';
import type { EmailQueueJob } from '../lib/admin/email-queue.ts';

const source = {
  reservationCode: 'BAFT-5806', customerName: 'Ana María Righetti', packageTitle: 'Discovery C/T',
  date: '2027-01-17', people: 2, peopleAdults: 2, peopleMinors: 0,
  confirmedByName: 'Administradora de prueba', createdByName: 'Operador de prueba',
  operations: { pickupHotelName: 'Hosteria los Ñires', pickupTime: '07:30' },
};
const logo = readFileSync('public/images/logo.png');
function streams(bytes: Uint8Array): string {
  const buffer = Buffer.from(bytes); const raw = buffer.toString('latin1'); const result: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n/g)) {
    const end = raw.indexOf('endstream', match.index);
    try { result.push(inflateSync(buffer.subarray(match.index + match[0].length, end)).toString('latin1')); } catch { /* Image data is not a content stream. */ }
  }
  return result.join('\n');
}

test('voucher maps real counts, date, pickup and named actors without inventing missing data', () => {
  const data = voucherData(source);
  assert.equal(data.date, '17/01/2027'); assert.equal(data.pickupTime, '07:30');
  assert.equal(data.adults, '2'); assert.equal(data.minors, '0'); assert.equal(data.people, '2');
  assert.equal(data.customer, source.customerName); assert.equal(data.confirmedBy, source.confirmedByName);
  for (const missing of [{}, { people: 2 }, { people: 2, peopleAdults: 3, peopleMinors: 0 }]) {
    const legacy = voucherData(missing);
    assert.equal(legacy.adults, 'Sin informar'); assert.equal(legacy.minors, 'Sin informar');
    assert.equal(legacy.code, 'Sin código'); assert.equal(legacy.bookedBy, 'Sin informar');
    assert.equal(legacy.pickup, 'A confirmar'); assert.equal(legacy.pickupTime, '');
  }
  for (const date of ['2027-02-30', 'sin-fecha', 'invalid']) assert.equal(voucherData({ date }).date, 'A coordinar');
  assert.equal(voucherData({ operations: { pickupTime: '25:00' } }).pickupTime, '');
  assert.equal(voucherData({ operations: { pickupTime: '00:00' } }).pickupTime, '00:00');
  const legacyPickup = voucherData({ pickupPoint: 'Terminal', pickupPointTime: '08:15', departureTime: '09:00' });
  assert.equal(legacyPickup.pickup, 'Terminal');
  assert.equal(legacyPickup.pickupTime, '08:15');
  assert.equal(legacyPickup.departureTime, '09:00');
  assert.equal(voucherData({ departureTime: '09:00' }).pickupTime, '');
  const online = { paymentMethod: 'wetravel', departureTime: '07:30', operations: { pickupTime: '07:30' } };
  assert.equal(voucherData(online).departureTime, '');
  assert.equal(voucherData({ ...online, serviceStartTime: null }).departureTime, '');
  assert.equal(voucherData({ ...online, serviceStartTime: '08:00' }).departureTime, '08:00');
  assert.equal(voucherData({ createdByAdmin: true, statusHistory: [{ status: 'reserved', actor: 'admin' }] }).confirmedBy, 'Administración');
  assert.equal(voucherData({ createdByAdmin: false }).bookedBy, 'Web');
  assert.equal(voucherData({ createdByAdmin: true, createdByVendorId: 'vendor1' }).bookedBy, 'Vendedor');
  assert.equal(voucherData({ status: 'cancelled' }).status, 'CANCELADA / CANCELLED');
});

test('PDF is a single Letter page with the new logo, full grid and every bilingual condition', async () => {
  const pdf = await buildReservationVoucher(source);
  const raw = Buffer.from(pdf.bytes).toString('latin1'); const text = streams(pdf.bytes);
  assert.ok(raw.startsWith('%PDF-')); assert.equal(pdf.filename, 'voucher-BAFT-5806.pdf');
  assert.equal((raw.match(/\/Type \/Page\b/g) ?? []).length, 1);
  assert.match(raw, /\/MediaBox \[0 0 612\. 792\.\]/);
  assert.match(raw, /\/Subtype \/Image/);
  for (const value of ['Dirigido a / To', 'Punto de retiro / Pick up', 'Servicios a prestar / Services to be rendered', 'DOCUMENTO NO VALIDO COMO FACTURA', 'Confirmó:', 'Reservó:', 'Disfrute su día / Have nice day', '17/01/2027', '07:30', source.customerName, source.packageTitle, source.confirmedByName, source.createdByName, ...Object.values(voucherIssuer)]) {
    // PDF literal strings escape parentheses.
    assert.ok(text.replace(/\\([()])/g, '$1').includes(value), `Missing PDF text: ${value}`);
  }
  for (const condition of voucherConditions) {
    assert.ok(text.includes(condition.esTitle)); assert.ok(text.includes(condition.enTitle));
  }
  assert.match(text, /24 hs antes/); assert.match(text, /100 %/); assert.match(text, /passport/);
});

test('long lists of extras paginate without dropping services or the final conditions', () => {
  const extras = Array.from({ length: 80 }, (_, index) => ({ label: `Servicio adicional ${index + 1}.` }));
  const pdf = renderVoucherPdf(voucherData({ ...source, selectedExtras: extras, selectedSeats: ['A1', 'A2'] }), logo);
  const raw = Buffer.from(pdf).toString('latin1'); const text = streams(pdf);
  assert.ok((raw.match(/\/Type \/Page\b/g) ?? []).length > 1);
  for (const extra of extras) assert.ok(text.includes(extra.label), `Missing PDF text: ${extra.label}`);
  assert.match(text, /RESTRICTIONS FOR EXCURSIONS/); assert.match(text, /A1, A2/);
  assert.equal(voucherFilename('../../x\r\nheader'), 'voucher-------x--header.pdf');
});

test('legacy room data and team notes are absent from the voucher and customer reminder', async () => {
  const legacy = { ...source, roomType: 'LEGACY-TYPE-SECRET', operations: { ...source.operations, room: 'LEGACY-ROOM-SECRET', notes: 'INTERNAL-NOTES' } };
  assert.deepEqual(voucherData(legacy).extras, []);
  const reminder = await buildVoucherReminder(legacy, { name: 'BAFT', email: 'contact@example.test', whatsapp: '' });
  assert.doesNotMatch(reminder.html + reminder.text + streams(reminder.attachments[0].content), /LEGACY-ROOM-SECRET|LEGACY-TYPE-SECRET|INTERNAL-NOTES|Habitación|Room|Adicionales incluidos/);
});

test('reminder renders the voucher copy on a white card, with a safe action on a sage background', () => {
  const data = { customerName: '<script>test</script>', experienceTitle: 'Discovery C/T', dateFormatted: '17/01/2027', pickupTime: '07:30', reservationCode: 'BAFT-5806', lookupUrl: 'javascript:alert(1)' };
  const brand = { name: 'BAFT', email: 'contact@example.test', whatsapp: '+54 9 2966 701907' };
  const { subject, html, text } = buildVoucherEmail(data, brand);
  const { text: withoutContactEmail } = buildVoucherEmail(data, { ...brand, email: '' });
  assert.equal(subject, 'Voucher de tu excursión: Discovery C/T');
  assert.doesNotMatch(subject + html + text, /\b(?:24|48)\s*h(?:s|oras?)?\b|recordatorio/i);
  assert.doesNotMatch(html + text + withoutContactEmail, /respondé este correo/);
  assert.match(withoutContactEmail, /escribinos por WhatsApp \(https:\/\/wa\.me\//);
  assert.match(html, /href="https:\/\/wa\.me\/5492966701907"/);
  assert.match(html, /href="mailto:contact@example\.test"/);
  assert.match(text, /correo a contact@example\.test/);
  assert.match(html, /&lt;script&gt;test&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>|linear-gradient|box-shadow|javascript:/);
  assert.match(html, /<table role="presentation"[^>]+bgcolor="#eef3ef"/);
  assert.match(html, /<table role="presentation"[^>]+bgcolor="#ffffff"[^>]+border-top:5px solid #174c3c/);
  assert.match(text, /Adjuntamos el voucher de tu excursión/);
  assert.match(text, /Excursión: Discovery C\/T\nFecha: 17\/01\/2027\nA partir de: 07:30\nPunto de encuentro: A confirmar/);
  assert.match(text, /A nombre de: <script>test<\/script>\nPago: Confirmado/);
  assert.match(text, /presentar el PDF/);
  assert.doesNotMatch(text, /Aguardamos comprobante/);
  assert.match(text, /BAFT-5806/); assert.match(text, /5492966701907/);
  const privateUrl = 'https://www.example.test/consultar-reserva/detalle#token-de-prueba';
  const { html: linkedHtml, text: linkedText } = buildVoucherEmail({ ...data, lookupUrl: privateUrl }, brand);
  assert.match(linkedHtml, /<a href="https:\/\/www\.example\.test\/consultar-reserva\/detalle#token-de-prueba"[^>]+background-color:#174c3c[^>]*>.*<span[^>]*>Ver mi reserva<\/span>/);
  assert.equal(linkedHtml.split(privateUrl).length, 2);
  assert.match(linkedText, /Ver mi reserva: https:\/\//);
});

test('all reminder send paths forward generated attachments and ADMIN downloads the same server renderer', () => {
  const sender = readFileSync('lib/sales/send-email-job.ts', 'utf8');
  assert.match(sender, /currentReservationEmail\(/);
  assert.match(sender, /attachments = content\.attachments/);
  assert.match(sender, /El recordatorio no tiene una reserva asociada/);
  assert.match(readFileSync('app/api/cron/email/route.ts', 'utf8'), /sendEmailJobNow\(id, \{ scheduled: true \}\)/);
  assert.match(readFileSync('app/api/admin/emails/route.ts', 'utf8'), /sendEmailJobNow\(/);
  assert.match(readFileSync('lib/operations/email-content.ts', 'utf8'), /buildVoucherReminder\(r,/);
  assert.match(readFileSync('app/api/admin/reservas/[id]/voucher/route.ts', 'utf8'), /guardAdmin\(request\)/);
  assert.match(readFileSync('app/api/admin/reservas/[id]/voucher/route.ts', 'utf8'), /buildReservationVoucher\(reservation, reservationMoneyDetails\(breakdown\)\)/);
  assert.doesNotMatch(readFileSync('components/admin/ReservationOperationsPanel.tsx', 'utf8'), /import\('jspdf'\)/);
});

test('la tanda prioriza salidas próximas sin postergar confirmaciones antiguas ni duplicar trabajos', () => {
  const ready = [{ id: 'confirmation1', due: 1, departure: null }, { id: 'confirmation2', due: 2, departure: null }];
  const urgent = [{ id: 'voucherLate', due: 5, departure: 900 }, { id: 'voucherSoon', due: 4, departure: 300 },
    { id: 'voucherNext', due: 3, departure: 600 }];
  assert.deepEqual(pickReadyEmails([...ready, urgent[1]], urgent, 4).map(({ id }) => id),
    ['voucherSoon', 'voucherNext', 'confirmation1', 'confirmation2']);
  assert.deepEqual(pickReadyEmails([], urgent, 3).map(({ id }) => id), ['voucherSoon', 'voucherNext', 'voucherLate']);
  assert.deepEqual([1, 2, 3, 4, 5].map(attempt => nextEmailRetryAt(attempt, 1_000)), [61_000, 181_000, 601_000, 1801_000, 3601_000]);
  assert.equal(nextEmailRetryAt(6, 1_000), null);
});

test('el primer intento incluye los trabajos de la pasarela y respeta los vouchers futuros', () => {
  const now = Date.parse('2027-01-16T05:00:00Z');
  const queued = (jobId: string) => ({ jobId, status: 'queued' });
  const delivery = { customerConfirmation: queued('mp_confirm'), customerVoucher: queued('mp_voucher'),
    adminNotification: queued('admin'), vendorNotification: queued('admin') };
  assert.deepEqual(immediateEmailIds(delivery, now, now), ['mp_confirm', 'mp_voucher', 'admin']);
  assert.deepEqual(immediateEmailIds(delivery, now, now + 1), ['mp_confirm', 'admin']);
  assert.deepEqual(immediateEmailIds({ customerConfirmation: { jobId: 'c', status: 'sent' },
    customerVoucher: { jobId: 'v', status: 'cancelled' }, adminNotification: queued('../other') }, now), []);
  assert.equal(emailFailureKind('rate_limit_exceeded', 429), 'temporary');
  assert.equal(emailFailureKind('application_error'), 'temporary');
  assert.equal(emailFailureKind('validation_error'), 'permanent');
  assert.equal(emailFailureKind('invalid_from_address'), 'configuration');
  assert.equal(emailFailureKind('invalid_idempotent_request', 409), 'permanent');
});

test('la revisión no recrea avisos históricos, cancelados, sin pago o ya emitidos', () => {
  const now = Date.parse('2027-01-16T05:00:00Z');
  const r = { status: 'reserved', date: '2027-01-17', customerEmail: 'sample@example.test', createdAt: Timestamp.fromMillis(now - 300_000) };
  assert.equal(inspectEmails(r, [], true, now).repair, true);
  for (const update of [{ status: 'cancelled' }, { cancelledByOperator: true }, { date: 'sin-fecha' },
    { serviceExecutedAt: now }, { createdAt: '2021-01-01' }, { operations: { automaticEmails: false } }]) {
    assert.equal(inspectEmails({ ...r, ...update }, [], true, now).repair, false);
  }
  assert.equal(inspectEmails(r, [], false, now).repair, false);
  const confirmation = { type: 'cliente_confirmacion_compra', status: 'sent' };
  const voucher = { type: 'cliente_voucher_48hs', status: 'cancelled' };
  assert.equal(inspectEmails(r, [confirmation, voucher], true, now).repair, false);
  const pending = { ...voucher, status: 'pending', to: 'old@example.test' };
  const issues = inspectEmails(r, [confirmation, pending, pending], true, now).issues;
  assert.ok(issues.includes('Destinatario desactualizado'));
  assert.ok(issues.includes('Posible duplicado'));
});

test('la revisión prioriza por fecha local y distingue contacto pendiente, casilla interna y WhatsApp acordado', () => {
  const now = Date.parse('2027-01-01T02:00Z');
  const r = { status: 'reserved', date: '2027-01-01', createdAt: Timestamp.fromMillis(now - 300_000) };
  assert.equal(reviewDaysUntil(r, now), 1);
  assert.equal(reviewDaysUntil({ ...r, timeZone: 'Europe/Madrid' }, now), 0);
  assert.equal(reviewDaysUntil({ ...r, status: 'cancelled' }, now), null);
  const corporate = inspectEmails({ ...r, customerEmail: ' Reservas@Avisos.BAFTRAVEL.COM ' }, [], true, now);
  assert.ok(corporate.issues.includes('Email corporativo de BAFT como titular'));
  assert.equal(corporate.repair, false);
  const manual = { ...r, whatsappOnly: true, customerPhone: '+54 9 11 5555 5500' };
  assert.deepEqual(inspectEmails(manual, [], true, now), { issues: [], repair: false });
  assert.ok(whatsappOnlyError({ ...manual, customerEmail: 'demo@example.test' }));
  const url = new URL(emailRequestUrl(manual)!);
  assert.equal(url.pathname, '/5491155555500');
  assert.match(url.searchParams.get('text')!, /correo electrónico/);
  for (const customerPhone of ['+1', '+54', '+1 202 555 01234']) {
    assert.equal(emailRequestUrl({ customerPhone }), null);
    assert.ok(inspectEmails({ ...manual, customerPhone }, [], true, now).issues.includes('Revisar teléfono de WhatsApp'));
  }
});

test('la agenda cruza el año, incluye meses de seis semanas y filtra fechas en hora argentina', () => {
  const week = calendarRange('2027-01-01', true);
  assert.equal(week.from, '2026-12-28');
  assert.equal(week.until, '2027-01-04');
  assert.equal(calendarRange('2026-08-31', false).days.length, 42);
  assert.equal(mailDay('2027-01-01T02:59:00Z'), '2026-12-31');
  const job = { type: 'cliente_voucher_48hs', to: 'reservas@baftravel.com', status: 'sent', sentAt: '2027-01-01T02:59:00Z',
    passenger: { name: 'Ana María', excursion: 'Excursión al lago', phone: '+54 (11) 5555-5555', departure: '2027-01-01',
      purchased: '2026-12-28T12:00:00Z', channel: 'WhatsApp', origin: 'Vendedor', email: 'reservas@baftravel.com' } } as EmailQueueJob;
  const filters = { ...clearFilters, type: 'Voucher', day: '2026-12-31', contact: 'baft', receipt: 'none' };
  for (const query of ['maria', 'excursion', '1155555555']) assert.ok(matchesMail(job, filters, query));
  assert.equal(matchesMail(job, { ...filters, receipt: 'delivered' }, ''), false);
  assert.ok(matchesMail(job, { ...filters, channel: 'WhatsApp', origin: 'Vendedor' }, ''));
  assert.equal(matchesMail(job, { ...filters, channel: 'Web', origin: 'Vendedor' }, ''), false);
  assert.equal(matchesMail(job, { ...filters, field: 'Salida' }, ''), false);
  assert.ok(matchesMail(job, { ...filters, field: 'Compra', day: '2026-12-28' }, ''));
  assert.equal(matchesMail({ ...job, type: 'admin_aviso' }, { ...clearFilters, contact: 'baft' }, ''), false);
});

test('la entrega se vincula al titular, la versión y la salida; un acuse interno no acredita entrega al cliente', () => {
  const r = { ...source, customerEmail: 'ana@example.test', emailDelivery: { customerVoucher: { jobId: 'v1' } } };
  const sent = { id: 'v1', status: 'sent', type: 'cliente_voucher_48hs', to: r.customerEmail, providerMessageId: 'resend' };
  const delivered = new Map([['resend', 'delivered']]);
  assert.equal(documentIssue(r, [sent], delivered), null);
  assert.ok(documentIssue(r, [sent], new Map()));
  assert.ok(documentIssue({ ...r, statusLinkVersion: 'changed' }, [sent], delivered));
  const to = 'reservas@baftravel.com';
  assert.ok(documentIssue({ ...r, customerEmail: to }, [{ ...sent, to }], delivered));
  const mark = { at: '2027-01-16T10:00Z', by: 'Operador', key: handoverKey(r) };
  assert.equal(currentHandover(r, mark)?.by, 'Operador');
  const row = { daysUntil: 1, handover: mark, issues: ['Email corporativo de BAFT como titular'] };
  assert.equal(needsAttention(row), false);
  assert.equal(needsAttention({ ...row, issues: [...row.issues, 'Envío fallido'] }), true);
  assert.equal(needsAttention({ ...row, handover: null }), true);
  for (const change of [{ date: '2027-01-18' }, { customerPhone: '+54' }, { customerEmail: to }, { operations: { pickupAddress: 'Otro hotel' } }]) {
    assert.equal(currentHandover({ ...r, ...change }, mark), null);
  }
});

test('reprogramar respeta el recordatorio, la salida, el destinatario y el primer intento', () => {
  const now = Date.parse('2027-01-14T12:00Z');
  const after = Date.parse('2027-01-16T11:01Z');
  const r = { ...source, status: 'reserved', customerEmail: 'ana@example.test',
    emailDelivery: { customerVoucher: { jobId: 'v1', status: 'queued' } } };
  const job = { type: 'cliente_voucher_48hs', to: r.customerEmail, status: 'pending', attempts: 0 };
  assert.equal(scheduleConflict(job, 'v1', r, after, now), null);
  assert.ok(scheduleConflict(job, 'v1', r, Date.parse('2027-01-16T10:59Z'), now));
  assert.ok(scheduleConflict(job, 'v1', r, Date.parse('2027-01-17T10:30Z'), now));
  assert.ok(scheduleConflict(job, 'v1', { ...r, status: 'cancelled' }, after, now));
  assert.ok(scheduleConflict(job, 'older', r, after, now));
  for (const change of [{ attempts: 1 }, { status: 'sending' }, { to: 'old@example.test' }, { firstProviderAttemptAt: Timestamp.now() }]) {
    assert.ok(scheduleConflict({ ...job, ...change }, 'v1', r, after, now));
  }
});

test('la limpieza requiere reemplazo vigente, misma versión y ningún intento previo', () => {
  const now = Date.parse('2026-12-15T16:00Z');
  const r = { status: 'reserved', date: '2027-01-05', customerEmail: 'test@example.test',
    emailDelivery: { customerVoucher: { jobId: 'active', status: 'queued' } } };
  const previous = { type: 'cliente_voucher_48hs', status: 'pending', id: 'old', to: r.customerEmail, attempts: 0 };
  const scheduledReminderAtMs = Date.parse('2027-01-04T11:00:00Z');
  const active = { ...previous, id: 'active', scheduledReminderAtMs, nextAttemptAt: Timestamp.fromMillis(scheduledReminderAtMs) };
  const uncertain = [{ status: 'sending' }, { status: 'sent' }, { status: 'failed' }, { attempts: 1 },
    { providerMessageId: 'accepted' }, { firstProviderAttemptAt: Timestamp.now() }, { statusLinkVersion: 'other' },
    { to: 'other@example.test' }, { type: 'admin_aviso' }].map((change, i) => ({ ...previous, ...change, id: `skip-${i}` }));
  const jobs = [previous, active, ...uncertain, { ...previous, id: 'legacy', type: 'cliente_confirmacion' }];
  assert.deepEqual(obsoleteVoucherIds(r, jobs, now), ['old', 'legacy']);
  assert.deepEqual(obsoleteVoucherIds(r, [previous], now), []);
  for (const changes of [{ date: '2027-01-06' }, { voucherSent: true }, { cancelledByOperator: true }, { emailDelivery: {} }]) {
    assert.deepEqual(obsoleteVoucherIds({ ...r, ...changes }, jobs, now), []);
  }
});

test('una corrección de email respeta avisos internos, mensajes enviados y despachos inciertos', async () => {
  const writes: string[] = [];
  const docs = [
    { type: 'admin_aviso', status: 'pending' }, { type: 'cliente_confirmacion_compra', status: 'sent' },
    { type: 'cliente_voucher_48hs', status: 'pending' }, { type: 'cliente_confirmacion_compra', status: 'sending' },
  ].map(data => ({ ref: data.type, get: (field: keyof typeof data) => data[field] }));
  const db = { collection: () => ({ where: () => ({ select: () => ({ docs }) }) }) } as unknown as Firestore;
  const tx = { get: (q: unknown) => q, update: (ref: string) => writes.push(ref) } as unknown as Parameters<typeof retireRecipientJobs>[1];
  await assert.rejects(retireRecipientJobs(db, tx, 'r1'), /en curso/);
  assert.deepEqual(writes, []);
  docs.pop();
  await retireRecipientJobs(db, tx, 'r1');
  assert.deepEqual(writes, ['cliente_voucher_48hs']);
});

test('los bloqueados con acuse se cierran sin reenvío y los inciertos antiguos quedan para revisión', async () => {
  const now = Date.now();
  const stuck = { status: 'sending', updatedAt: Timestamp.fromMillis(now - 1_800_000), type: 'admin_aviso', to: 'demo@example.test' };
  const jobs = new Map<string, Record<string, unknown>>([
    ['accepted', { ...stuck, dispatchKey: 'verified', claimId: 'known' }],
    ['retry', { ...stuck, claimId: 'retry' }], ['uncertain', stuck],
    ['recent', { ...stuck, updatedAt: Timestamp.now() }],
    ['expired', { ...stuck, claimId: 'expired', firstProviderAttemptAt: Timestamp.fromMillis(now - 86_400_000) }],
  ]);
  const db = {
    collection(name: string) {
      const query = {
        where: () => query, limit: () => query,
        get: () => ({ docs: [...jobs].map(([id, value]) => ({ id, data: () => value })) }),
        doc: (id: string) => ({ id, get: () => ({ get: () => name === 'emailAcknowledgements' ? 'resend-id' : null }) }),
      };
      return query;
    },
    runTransaction: (run: (tx: unknown) => Promise<void>) => run({
      get: ({ id }: { id: string }) => ({ get: (field: string) => jobs.get(id)?.[field] }),
      update: ({ id }: { id: string }, data: object) => jobs.set(id, { ...jobs.get(id), ...data }),
      create: () => undefined,
    }),
  } as unknown as Firestore;
  const result = await recoverSending(db, { role: 'system', uid: 'test', ip: null, email: null, browser: null });
  assert.deepEqual(result, { recovered: 2, unresolved: 2 });
  assert.equal(jobs.get('accepted')?.providerMessageId, 'resend-id');
  assert.equal(jobs.get('accepted')?.status, 'sent');
  assert.equal(jobs.get('retry')?.status, 'pending');
  for (const key of ['uncertain', 'recent', 'expired']) assert.equal(jobs.get(key)?.status, 'sending');
});

test('Comunicación usa el trabajo vigente de su tipo y no interpreta aceptación como entrega', () => {
  const sentAt = '2027-01-15T16:00:00.000Z';
  const old = { id: 'old', type: 'cliente_voucher_48hs', status: 'sent', sentAt, createdAt: sentAt } as EmailQueueJob;
  const current = { id: 'current', type: old.type, status: 'pending', sentAt: null, createdAt: '2027-01-16T16:00:00.000Z',
    nextAttemptAt: '2027-01-17T16:00:00.000Z' } as EmailQueueJob;
  assert.deepEqual(selectReservationEmail([old, current], 'current'), { job: current, previousSentAt: sentAt });
  assert.equal(selectReservationEmail([], old.id).job, null);
  const row: ReservationCommunication['rows'][number] = { kind: 'voucher', job: current, historicalSend: null, previousSentAt: sentAt,
    expectedRecipient: 'cliente@example.test', blocked: null, recipientChanged: false };
  assert.equal(reservationEmailStatus(row, current.createdAt!), 'scheduled');
  assert.equal(reservationEmailStatus(row, current.nextAttemptAt!), 'pending');
  assert.equal(reservationEmailStatus({ ...row, job: old }, sentAt), 'sent');
  assert.equal(reservationEmailStatus({ ...row, job: { ...old, receipt: { status: 'delivered', occurredAt: sentAt, reason: null } } }, sentAt), 'delivered');
  assert.equal(reservationEmailStatus({ ...row, job: null, historicalSend: { sentAt: null } }, sentAt), 'legacy');
});

test('la entrega registrada por Resend es idempotente y no retrocede con eventos viejos', () => {
  const event = { type: 'email.delivered', created_at: '2027-01-15T16:00:00Z',
    data: { email_id: 'example-id', from: 'BAFT <info@example.test>', to: ['cliente@example.test'], subject: 'No guardar este asunto' } };
  const sent = parseResendReceipt(event);
  assert.deepEqual(sent?.receipt, { status: 'delivered', occurredAt: '2027-01-15T16:00:00.000Z', reason: null });
  assert.ok(sent);
  const raw = JSON.stringify(event);
  const key = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
  const now = new Date();
  const headers = new Headers({
    'svix-id': 'msg_fixture', 'svix-timestamp': String(Math.floor(now.getTime() / 1000)),
    'svix-signature': new Webhook(key).sign('msg_fixture', now, raw),
  });
  assert.deepEqual(readSignedResendReceipt(raw, headers, key), { event: sent });
  assert.deepEqual(readSignedResendReceipt(`${raw} `, headers, key), { error: 'signature' });
  assert.equal(isNewerEmailReceipt(sent.receipt, sent.receipt), false);
  const bounce = parseResendReceipt({ ...event, type: 'email.bounced', created_at: '2027-01-15T16:04:00Z',
    data: { ...event.data, bounce: { message: 'Correo inválido' } } });
  assert.ok(bounce);
  assert.equal(bounce.receipt.reason, 'Correo inválido');
  assert.equal(isNewerEmailReceipt(sent.receipt, bounce.receipt), true);
  assert.equal(isNewerEmailReceipt(bounce.receipt, sent.receipt), false);
  const spam = parseResendReceipt({ ...event, type: 'email.complained' })!;
  assert.match(spam.blockedAddress!, /^[0-9a-f]{64}$/);
  assert.equal(isNewerEmailReceipt(spam.receipt, sent.receipt), false);
  assert.equal(isNewerEmailReceipt(sent.receipt, parseResendReceipt({ ...event, type: 'email.delivery_delayed' })!.receipt), false);
  assert.equal(parseResendReceipt({ ...event, type: 'email.suppressed' })?.blockedAddress, spam.blockedAddress);
  assert.equal(parseResendReceipt({ ...event, type: 'email.bounced', data: { ...event.data, bounce: { type: 'Permanent' } } })?.blockedAddress, spam.blockedAddress);
  assert.equal(bounce.blockedAddress, null);
  assert.equal(parseResendReceipt({ ...event, type: 'email.sent' }), null);
  assert.equal(parseResendReceipt({ ...event, data: { email_id: '../unsafe' } }), null);
});

test('the voucher lists included extras without prices and keeps the total and balances', async () => {
  const reservation = {
    ...source, status: 'reserved', paymentTrackingVersion: 1, currency: 'ARS',
    amountTotal: 12_500_000, baseSubtotalAmount: 10_000_000, extrasTotalAmount: 2_500_000,
    peopleAdults: 2, peopleMinors: 0, unitAmountAdults: 5_000_000,
    selectedExtras: [
      { label: 'Navegación', scope: 'per_person', amount: 1_000_000 },
      { label: 'Traslado', scope: 'per_booking', amount: 500_000 },
    ],
  };
  const move = (movementType: string, amount: number, status = 'recorded') =>
    ({ method: 'mercadopago', currency: 'ARS', status, movementType, amount });
  const movements = [
    { ...move('extra', 500_000), includedInTotal: true },
    move('discount', 1_500_000), move('discount', 100_000, 'voided'),
    move('payment', 4_500_000, 'approved'), move('refund', 500_000, 'refunded'), move('payment', 1_000_050, 'pending'),
  ];
  const finance = computeVentaFinance(reservation, movements);
  const breakdown = reservationBreakdown(reservation, finance);
  assert.ok(breakdown);
  assert.equal(breakdown.incomplete, false);
  assert.equal(breakdown.priceLines.reduce((sum, line) => sum + line.amount, 0), 11_000_000);
  assert.equal(breakdown.paid, 4_000_000);
  assert.equal(breakdown.balance, 7_000_000);
  assert.equal(breakdown.pending, 1_000_050);
  const details = reservationMoneyDetails(breakdown);
  assert.ok(details);
  const lines = reservationMoneyTextLines(details);
  assert.ok(lines.includes('Navegación (por pasajero) · 2 × ARS 10.000: ARS 20.000'));
  assert.ok(lines.includes('Saldo pendiente: ARS 70.000'));
  assert.ok(lines.includes('Pago en proceso: ARS 10.000,50'));
  assert.ok(lines.every((line) => !/,00(?:\D|$)/.test(line)));
  const webDetails = reservationMoneyDetails(breakdown, 'symbol');
  assert.ok(webDetails);
  const webLines = reservationMoneyTextLines(webDetails);
  assert.deepEqual(webDetails.rows[0], {
    label: 'Importe base de la reserva', value: '$ 100.000', details: ['2 pasajeros × $ 50.000'],
  });
  assert.ok(webLines.includes('Navegación (por pasajero) · 2 × $ 10.000: $ 20.000'));
  assert.ok(webLines.includes('Saldo pendiente: $ 70.000'));
  assert.ok(webLines.includes('Pago en proceso: $ 10.000,50'));
  const whatsapp = new URL(reservationWhatsAppUrl(reservation, [], details)).searchParams.get('text')!;
  assert.match(whatsapp, /Estado del pago: Saldo pendiente\n/);
  assert.doesNotMatch(whatsapp, /Detalle del importe|ARS|\$|Pago completado/);
  const reminder = await buildVoucherReminder(reservation, { name: 'BAFT', email: '', whatsapp: '' }, undefined, undefined, details);
  const pdf = streams(reminder.attachments[0].content).replace(/\\([()])/g, '$1');
  for (const line of lines) {
    assert.ok(reminder.text.includes(line), line);
  }
  for (const line of ['Navegación (por pasajero)', 'Traslado (por reserva)', 'Total: ARS 110.000', 'Abonado neto: ARS 40.000', 'Saldo pendiente: ARS 70.000']) {
    assert.ok(pdf.includes(line), line);
  }
  for (const line of lines.filter((row) => row.startsWith('Navegación') || row.startsWith('Traslado'))) {
    assert.ok(!pdf.includes(line), `El voucher muestra el precio de un adicional: ${line}`);
  }

  const legacy = {
    status: 'reserved', paymentMethod: 'wetravel', wetravelStatus: 'paid', paidAt: {},
    currency: 'USD', amountTotal: 50_000, people: 3, selectedExtras: [{ label: 'Equipo', amount: 5000, scope: 'per_person' }],
  };
  const legacyBreakdown = reservationBreakdown(legacy, computeVentaFinance(legacy, []));
  assert.ok(legacyBreakdown?.incomplete);
  assert.deepEqual(legacyBreakdown.priceLines, [{ label: 'Importe registrado', amount: 50_000 }]);
  assert.equal(legacyBreakdown.paid, 50_000);
  assert.equal(reservationMoneyDetails(legacyBreakdown, 'symbol')?.rows[0].value, 'US$ 500');

  const deposit = {
    status: 'reserved', currency: 'USD', amountTotal: 20_000, baseSubtotalAmount: 20_000,
    pricingMode: 'percent', depositPercentAdults: 50, peopleAdults: 2, peopleMinors: 0,
  };
  const depositBreakdown = reservationBreakdown(deposit, computeVentaFinance(deposit, [
    { movementType: 'discount', status: 'recorded', amount: 25_000, currency: 'USD', method: 'admin' },
  ]));
  assert.ok(depositBreakdown?.incomplete);
  assert.equal(depositBreakdown.priceLines[0].label, 'Seña pactada');
  assert.equal(depositBreakdown.priceLines.reduce((sum, line) => sum + line.amount, 0), 0);
});

test('el importe base desglosa tarifas pactadas distintas y no presenta promedios como tarifas', () => {
  const reservation = { status: 'reserved', currency: 'ARS', amountTotal: 12_050, baseSubtotalAmount: 12_050, people: 3 };
  const row = (pricing: Partial<typeof reservation> & Record<string, unknown>) => {
    const stored = { ...reservation, ...pricing };
    return reservationMoneyDetails(reservationBreakdown(stored, computeVentaFinance(stored, [])), 'symbol')?.rows[0];
  };
  assert.deepEqual(
    row({ peopleAdults: 2, peopleMinors: 1, unitAmountAdults: 5_000, unitAmountMinors: 2_050 }),
    { label: 'Importe base de la reserva', value: '$ 120,50', details: ['2 adultos × $ 50', '1 menor × $ 20,50'] },
  );
  assert.deepEqual(
    row({ peopleAdults: 1, peopleMinors: 2, unitAmountAdults: 12_050, unitAmountMinors: 0 })?.details,
    ['1 adulto × $ 120,50', '2 menores × $ 0'],
  );
  assert.equal(row({ peopleAdults: 2, peopleMinors: 1, unitAmountAdults: 5_000, unitAmountMinors: 2_000 })?.details, undefined);
  assert.equal(row({ peopleAdults: 2, peopleMinors: 2, unitAmountAdults: 5_000, unitAmountMinors: 2_050 })?.details, undefined);
  assert.equal(row({ amountTotal: 12_000, baseSubtotalAmount: 12_000 })?.details, undefined);
  assert.deepEqual(row({ amountTotal: 12_000, baseSubtotalAmount: 12_000, legacyBaseUnitAmount: 4_000 })?.details, ['3 pasajeros × $ 40']);
  assert.deepEqual(row({ people: 1 })?.details, ['1 pasajero × $ 120,50']);
});

test('reminder attachment and exported voucher contain the same PDF data, refreshed at delivery', async () => {
  const brand = { name: 'BAFT', email: 'contact@example.test', whatsapp: '5492966701907' };
  const direct = await buildReservationVoucher(source);
  const reminder = await buildVoucherReminder(source, brand, undefined, '1200.00 ARS');
  assert.equal(reminder.subject, 'Voucher de tu excursión: Discovery C/T');
  assert.match(reminder.text, /Pago: 1200.00 ARS/);
  assert.equal(reminder.attachments.length, 1);
  assert.equal(reminder.attachments[0].filename, direct.filename);
  assert.equal(streams(reminder.attachments[0].content), streams(direct.bytes));
  const updatedSource = { ...source,
    departureTime: '09:15', operations: { pickupHotelName: 'Otro hotel', pickupTime: '08:45' },
    selectedExtras: [
      { label: 'Navegación', id: 'INTERNAL-ADDON', amount: 543210, scope: 'per_person' },
      { label: 'Lunch', scope: 'per_booking' },
      { label: 'Guía', perPerson: false },
      { label: 'Traslado' }, null, { label: ' ' },
    ],
  };
  const updated = await buildVoucherReminder(updatedSource, brand);
  const updatedPdf = streams(updated.attachments[0].content).replace(/\\([()])/g, '$1');
  assert.match(updated.text, /Otro hotel/); assert.match(updated.text, /08:45/);
  assert.match(updated.text, /A partir de: 08:45 \(salida: 09:15\)/);
  assert.match(updatedPdf, /Otro hotel/); assert.match(updatedPdf, /08:45/); assert.match(updatedPdf, /09:15/);
  for (const output of [updated.text, updated.html, updatedPdf]) {
    for (const extra of ['Navegación (por pasajero)', 'Lunch (por reserva)', 'Guía (por reserva)', 'Traslado']) {
      assert.ok(output.includes(extra), `Missing extra: ${extra}`);
    }
    assert.doesNotMatch(output, /INTERNAL-ADDON|543210|Traslado \(/);
  }
  const changed = await buildVoucherReminder({ ...updatedSource, selectedExtras: [{ label: 'Almuerzo' }] }, brand);
  assert.match(changed.text, /Almuerzo/);
  assert.doesNotMatch(changed.text + streams(changed.attachments[0].content), /Navegación|Lunch/);
});

test('voucher reminder is set for 08:00 Argentine time the previous day', () => {
  const nowMs = Date.parse('2027-01-14T10:30:00.000Z');
  const result = calculateVoucherReminderSchedule({ date: '2027-01-17', departureTime: '07:30', nowMs });
  assert.equal(result.kind, 'scheduled');
  if (result.kind !== 'scheduled') return;
  assert.equal(result.departureAtMs, Date.parse('2027-01-17T10:30:00.000Z'));
  assert.equal(result.reminderAtMs, Date.parse('2027-01-16T11:00:00.000Z'));
  assert.equal(result.nextAttemptAtMs, result.reminderAtMs);
  assert.equal(result.timeZone, 'America/Argentina/Buenos_Aires');

  const defaultTime = calculateVoucherReminderSchedule({ date: '2027-01-17', nowMs });
  assert.equal(defaultTime.kind, 'scheduled');
  if (defaultTime.kind === 'scheduled') {
    assert.equal(defaultTime.departureTime, null);
    assert.equal(defaultTime.departureAtMs, Date.parse('2027-01-18T03:00:00.000Z'));
    assert.equal(defaultTime.reminderAtMs, result.reminderAtMs);
  }
  const yearBoundary = calculateVoucherReminderSchedule({ date: '2028-01-01', departureTime: '20:30', timeZone: 'America/New_York', nowMs });
  assert.equal(voucherScheduleFields(yearBoundary).scheduledReminderAtMs, Date.parse('2027-12-31T11:00:00.000Z'));
  assert.equal(sentVoucherMatchesDate({ scheduledDepartureAtMs: Date.parse('2027-01-17T23:00:00Z') }, '2027-01-17', result), true);
  assert.equal(sentVoucherMatchesDate({ scheduledDepartureAtMs: Date.parse('2027-01-16T23:00:00Z') }, '2027-01-17', result), false);
  assert.equal(sentVoucherMatchesDate(voucherScheduleFields(result), '2027-01-17', result), true);
});

test('last-minute departures send at once only while the excursion is still in the future', () => {
  const nowMs = Date.parse('2027-01-17T08:00:00.000Z');
  const result = calculateVoucherReminderSchedule({ date: '2027-01-17', departureTime: '07:30', nowMs });
  assert.equal(result.kind, 'scheduled');
  if (result.kind === 'scheduled') assert.equal(result.nextAttemptAtMs, nowMs);
  assert.equal(calculateVoucherReminderSchedule({ date: '2027-01-17', departureTime: '07:30', nowMs: Date.parse('2027-01-17T10:30:00.000Z') }).kind, 'skipped');
});

test('missing or invalid dates cannot be scheduled and invalid times do not block the reminder', () => {
  const nowMs = Date.parse('2027-01-14T10:30:00.000Z');
  assert.deepEqual(calculateVoucherReminderSchedule({ date: 'sin-fecha', nowMs }), { kind: 'skipped', reason: 'missing_departure_date' });
  assert.equal(calculateVoucherReminderSchedule({ date: '2027-02-30', nowMs }).kind, 'skipped');
  const invalidTime = calculateVoucherReminderSchedule({ date: '2027-01-17', departureTime: '99:00', timeZone: 'Mars/Olympus', nowMs });
  assert.equal(voucherScheduleFields(invalidTime).scheduledReminderAtMs, Date.parse('2027-01-16T11:00:00.000Z'));
});

test('delivery revalidates reservation status and defers early jobs to the recalculated due time', () => {
  const nowMs = Date.parse('2027-01-15T10:30:00.000Z');
  assert.equal(decideVoucherDelivery({ reservationStatus: 'completed', date: '2027-01-17', nowMs }).action, 'cancel');
  assert.equal(decideVoucherDelivery({ reservationStatus: 'cancelled', date: '2027-01-17', nowMs }).action, 'cancel');
  const deferred = decideVoucherDelivery({ reservationStatus: 'reserved', date: '2027-01-17', departureTime: '07:30', nowMs });
  assert.equal(deferred.action, 'defer');
  const dueAt = Date.parse('2027-01-16T11:00:00.000Z');
  if (deferred.action === 'defer') assert.equal(deferred.schedule.nextAttemptAtMs, dueAt);
  assert.equal(decideVoucherDelivery({ reservationStatus: 'reserved', date: '2027-01-17', departureTime: '07:30', nowMs: dueAt }).action, 'send');
  assert.equal(decideVoucherDelivery({ reservationStatus: 'reserved', date: '2027-01-17', nowMs: dueAt }).action, 'send');
});

test('hoy y mañana se despachan al confirmar, incluso antes de las 08 y a más de 24 horas de la salida', () => {
  const nowMs = Date.parse('2027-12-31T05:00:00Z');
  const input = { reservationStatus: 'reserved', date: '2028-01-01', departureTime: '23:30', nowMs };
  assert.equal(decideVoucherDelivery(input).action, 'send');
  assert.equal(decideVoucherDelivery({ ...input, departureTime: undefined }).action, 'send');
  assert.equal(decideVoucherDelivery({ ...input, timeZone: 'America/Los_Angeles' }).action, 'defer');
  assert.equal(decideVoucherDelivery({ ...input, date: '2027-12-31', departureTime: '02:00' }).action, 'cancel');
  assert.equal(decideVoucherDelivery({ ...input, date: '2027-12-31', departureTime: '02:01' }).action, 'send');
  assert.equal(decideVoucherDelivery({ ...input, date: '2028-01-02' }).action, 'defer');
});

test('migration brings a pending voucher for tomorrow forward immediately and leaves completed and cancelled jobs untouched', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2027-01-16T09:00:00Z'));
  const future = Timestamp.fromMillis(Date.parse('2027-01-16T18:00:00Z'));
  const jobs = {
    pending: { status: 'pending', type: 'cliente_voucher_48hs', reservationId: 'sample', nextAttemptAt: future },
    sent: { status: 'sent', type: 'cliente_voucher_48hs', reservationId: 'sample', nextAttemptAt: future },
    cancelled: { status: 'cancelled', type: 'cliente_voucher_48hs', reservationId: 'sample', nextAttemptAt: future },
  };
  const written = new Map<string, Record<string, unknown>>();
  let done = false;
  const ref = (path: string) => ({ path });
  const db = {
    collection(name: string) {
      const query = { where: () => query, orderBy: () => query, limit: () => ref(name), doc: (id: string) => ref(`${name}/${id}`) };
      return query;
    },
    async runTransaction(run: (tx: unknown) => Promise<unknown>) {
      return run({
        get(target: { path: string }) {
          if (target.path.startsWith('systemJobs/')) return { get: (key: string) => key === 'done' ? done : undefined };
          assert.equal(target.path, 'emailJobs');
          const docs = Object.entries(jobs).filter(([, job]) => ['pending', 'failed'].includes(job.status))
            .map(([id, job]) => ({ id, ref: ref(`emailJobs/${id}`), data: () => job }));
          return { docs, size: docs.length };
        },
        getAll(...refs: Array<{ path: string }>) {
          return refs.map((ref) => ({ ref, get: () => ({ jobId: 'pending' }),
            data: () => ({ date: '2027-01-17', status: 'reserved', operations: { pickupTime: '15:00' } }),
          }));
        },
        update(ref: { path: string }, values: Record<string, unknown>) {
          written.set(ref.path, values);
        },
        set(_ref: unknown, state: { done: boolean }) { done = state.done; },
      });
    },
  } as unknown as Firestore;
  await migrateVoucherSchedule(db);
  assert.deepEqual([...written.keys()], ['emailJobs/pending', 'reservas/sample']);
  const expected = Date.parse('2027-01-16T09:00:00Z');
  assert.equal((written.get('emailJobs/pending')?.nextAttemptAt as Timestamp).toMillis(), expected);
  assert.equal(written.get('emailJobs/pending')?.scheduledReminderAtMs, Date.parse('2027-01-16T11:00:00Z'));
  assert.equal((written.get('reservas/sample')?.voucherScheduledAt as Timestamp).toMillis(), expected);
  written.clear();
  await migrateVoucherSchedule(db);
  assert.equal(written.size, 0);
});
