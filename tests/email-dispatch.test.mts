import test from 'node:test';
import assert from 'node:assert/strict';
import * as Module from 'node:module';
import { Timestamp } from 'firebase-admin/firestore';

// Exercise the real Next server flow without Firebase credentials or outbound requests.
test('el primer intento de Admin y de la pasarela envía una sola vez la confirmación y el PDF que corresponda', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-16T05:00:00Z') });
  process.env.RESEND_API_KEY = 'test';
  process.env.RESEND_FROM_EMAIL = 'reservas@example.test';
  process.env.NEXT_PUBLIC_SITE_URL = 'https://www.example.test';
  process.env.RESERVATION_STATUS_LINK_SECRET = Buffer.alloc(32, 5).toString('base64url');
  type Data = Record<string, unknown>;
  const records = new Map<string, Data>();
  const get = (data: Data | undefined, key: string) => key.split('.').reduce<unknown>((v, k) => (v as Data)?.[k], data);
  const snapshot = (ref: { path: string }) => {
    const data = records.get(ref.path);
    return { ref, exists: !!data, data: () => data && { ...data }, get: (key: string) => get(data, key),
      readTime: Timestamp.now(), updateTime: Timestamp.now() };
  };
  const payments = { get: () => ({ docs: [{ data: () => ({ amount: 10000, method: 'cash', currency: 'ARS', status: 'paid' }) }] }) };
  const db = {
    collection(name: string) {
      return { doc(id: string) {
        const ref = { path: `${name}/${id}`, firestore: db, collection: () => payments, get: () => snapshot(ref) };
        return ref;
      } };
    },
    runTransaction: (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: (ref: { get: () => unknown }) => ref.get(),
      create: () => undefined,
      set: ({ path }: { path: string }, data: Data) => records.set(path, data),
      update: ({ path }: { path: string }, data: Data) => {
        const record = records.get(path)!;
        for (const [key, value] of Object.entries(data)) {
          const names = key.split('.');
          const field = names.pop()!;
          const parent = names.reduce((v, k) => (v[k] ??= {}) as Data, record);
          parent[field] = value;
        }
      },
    }),
  };
  const fake = (source: string) => ({ shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` });
  const root = new URL('../', import.meta.url);
  // The project still targets older @types/node; synchronous hooks shipped in Node 22.15.
  type Context = { parentURL?: string };
  const hook = Reflect.get(Module, 'registerHooks')({
    resolve(specifier: string, context: Context, next: (name: string, context: Context) => unknown) {
      if (specifier === 'next/server') return fake('export function after(){throw Error("outside request")}');
      if (specifier === '@/lib/firebaseAdmin') return fake('export const adminDb = globalThis.testEmailDb');
      if (specifier === '@/lib/constants') return fake(`export const SITE_NAME='BAFT', CONTACT_INFO={whatsapp:''},
        RESERVATIONS_EMAIL='reservas@example.test', INTERNAL_NOTIFICATIONS_EMAIL='team@example.test'`);
      if (specifier === './server' && context.parentURL?.endsWith('lifecycle.ts')) return fake('export const snapshotOperations = () => ({})');
      if (specifier.startsWith('@/')) return next(new URL(`${specifier.slice(2)}.ts`, root).href, context);
      if (specifier.startsWith('.') && context.parentURL?.startsWith(`${root.href}lib/`) && !/\.\w+$/.test(specifier)) return next(`${specifier}.ts`, context);
      return next(specifier, context);
    },
  });
  Object.assign(globalThis, { testEmailDb: db });
  t.after(() => { hook.deregister(); Reflect.deleteProperty(globalThis, 'testEmailDb'); });
  const { resend } = await import('../lib/resend.ts');
  const sent: Array<{ to: string; pdf: boolean; key: string }> = [];
  t.mock.method(resend!.emails, 'send', async (message: { to: string; attachments?: { content: Buffer }[] }, options: { idempotencyKey: string }) => {
    sent.push({ to: message.to, pdf: message.attachments?.[0]?.content.toString('ascii', 0, 4) === '%PDF', key: options.idempotencyKey });
    return { data: { id: `provider-${sent.length}` }, error: null };
  });
  const { prepareReservationOperations } = await import('../lib/operations/lifecycle.ts');
  const reservation = { status: 'reserved', operations: {}, date: '2027-01-17', customerName: 'Prueba',
    customerEmail: 'test@example.test', packageTitle: 'Viaje', currency: 'ARS', amountTotal: 10000, people: 1 };
  records.set('reservas/admin', { ...reservation, createdByAdmin: true });
  await prepareReservationOperations('admin', true);
  assert.deepEqual(sent.map(s => [s.to, s.pdf]), [['test@example.test', false], ['test@example.test', true], ['team@example.test', false]]);
  await prepareReservationOperations('admin', true);
  assert.equal(sent.length, 3);
  records.set('reservas/web', { ...reservation, date: '2027-01-30', voucherScheduledAt: Timestamp.fromMillis(Date.parse('2027-01-29T11:00Z')),
    emailDelivery: { customerConfirmation: { jobId: 'wt_confirm', status: 'queued' }, customerVoucher: { jobId: 'wt_voucher', status: 'queued' } } });
  for (const [id, type] of [['wt_confirm', 'cliente_confirmacion_compra'], ['wt_voucher', 'cliente_voucher_48hs']]) {
    records.set(`emailJobs/${id}`, { to: reservation.customerEmail, type, status: 'pending', reservationId: 'web', nextAttemptAt: Timestamp.now() });
  }
  await prepareReservationOperations('web');
  assert.equal(sent.length, 4);
  assert.equal(sent[3].key, 'baft-email-wt_confirm');
  assert.equal(records.get('emailJobs/wt_voucher')?.status, 'pending');
  Object.assign(records.get('reservas/web')!, { date: '2027-01-16', financeVersion: 2 });
  await prepareReservationOperations('web', true, 'itinerary');
  assert.equal(sent.filter(s => s.pdf).length, 2);
  assert.equal(records.get('emailJobs/wt_voucher')?.status, 'sent');
  assert.equal(new Set(sent.map(s => s.key)).size, sent.length);
  const before = sent.length;
  records.set('reservas/phone', { ...reservation, whatsappOnly: true, customerEmail: '', createdByAdmin: true });
  await prepareReservationOperations('phone', true);
  assert.deepEqual(sent.slice(before).map(s => s.to), ['team@example.test']);
  Object.assign(records.get('reservas/phone')!, { customerEmail: 'updated@example.test', whatsappOnly: false,
    statusLinkVersion: 'changed', emailDelivery: {} });
  await prepareReservationOperations('phone', true, 'contact');
  await prepareReservationOperations('phone', true, 'contact');
  assert.deepEqual(sent.slice(before + 1).map(s => [s.to, s.pdf]), [['updated@example.test', false], ['updated@example.test', true]]);
});
