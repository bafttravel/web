import { test, expect } from '@playwright/test';
import { argentinaDateKey } from '../lib/admin/dates';
import { shiftDay } from '../lib/admin/mailbox';

test('new administrative reads never disclose business data without authentication', async ({ request }) => {
  for (const path of ['/api/admin/reportes', '/api/admin/finanzas', '/api/admin/finanzas/servicios', '/api/admin/finanzas/detalle?reserva=test', '/api/admin/finanzas/recalculo', '/api/admin/counterparties', '/api/admin/package-operations?id=test', '/api/admin/emails?view=queue', '/api/admin/emails/monitor', '/api/admin/auditoria', '/api/admin/auditoria?archive=test']) {
    const response = await request.get(path);
    expect([401, 403, 500]).toContain(response.status());
    const body = await response.json();
    expect(body.error).toBeTruthy();
    expect(body).not.toHaveProperty('reservations');
    expect(body).not.toHaveProperty('reservation');
    expect(body).not.toHaveProperty('summary');
    expect(body).not.toHaveProperty('counterparties');
    expect(body).not.toHaveProperty('jobs');
    expect(body).not.toHaveProperty('rows');
  }
});
test('administrative writes reject unauthenticated requests before executing mutations', async ({ request }) => {
  for (const path of ['/api/admin/finanzas', '/api/admin/finanzas/servicios', '/api/admin/finanzas/pagos-proveedores', '/api/admin/finanzas/pagos-hoteles', '/api/admin/finanzas/recalculo', '/api/admin/reservation-payments', '/api/admin/counterparties', '/api/admin/package-operations', '/api/admin/comprobantes', '/api/admin/emails', '/api/admin/emails/monitor', '/api/admin/auditoria', '/api/admin/auditoria/sesion', '/api/admin/catalogos']) {
    const response = await request.post(path, { data: {} });
    expect([401, 403, 500]).toContain(response.status());
    expect((await response.json()).error).toBeTruthy();
  }
  for (const path of ['/api/admin/reservation-operations', '/api/admin/finanzas/detalle']) {
    const response = await request.patch(path, { data: {} });
    expect([401, 403, 500]).toContain(response.status());
  }
});

test('Ventas, conciliación y despacho requieren autenticación', async ({ request }) => {
  for (const path of ['/api/admin/ventas?limit=10', '/api/admin/ventas?summary=1', '/api/admin/ventas/conciliacion', '/api/admin/emails?reservationId=test&summary=1']) {
    expect((await request.get(path)).status()).toBe(401);
  }
  expect((await request.patch('/api/admin/ventas/conciliacion', { data: {} })).status()).toBe(401);
  for (const gateway of ['mercadopago', 'wetravel']) {
    expect((await request.post(`/api/cron/${gateway}-reconcile`, { data: {} })).status()).toBe(401);
  }
  expect((await request.get('/api/cron/email')).status()).toBe(401);
  const receipt = await request.post('/api/resend/webhook', { data: { type: 'email.delivered' } });
  expect([401, 503]).toContain(receipt.status());
});

test('reservation attachments reject unauthenticated multipart uploads', async ({ request }) => {
  const response = await request.post('/api/admin/reservas/test/adjuntos', {
    multipart: { file: { name: 'test.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') } },
  });
  expect(response.status()).toBe(401);
  expect(await response.json()).toEqual({ error: 'Autenticación inválida' });
  const vendorResponse = await request.post('/api/vendor/reservas/test/adjuntos', {
    multipart: { file: { name: 'test.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') } },
  });
  expect(vendorResponse.status()).toBe(401);
  expect(await vendorResponse.json()).toEqual({ error: 'Necesitás iniciar sesión.' });
});

test('reservation PDF preview does not return bytes without authentication', async ({ request }) => {
  const response = await request.get('/api/admin/reservas/test/adjuntos/test/vista-previa');
  expect(response.status()).toBe(401);
  expect(await response.json()).toEqual({ error: 'Autenticación inválida' });
});

test('the sale detail bundle compiles without importing server-only R2', async ({ request }) => {
  const response = await request.get('/admin/ventas/test');
  expect(response.status()).toBe(200);
  expect(await response.text()).not.toContain('No se configuró R2_*');
});

test('the audit page builds and its archive download is protected', async ({ request }) => {
  const page = await request.get('/admin/auditoria?view=archives');
  expect(page.status()).toBe(200);
  expect(await page.text()).not.toContain('No se configuró R2_*');
  const attachment = await request.get('/api/admin/auditoria?archive=test&attachment=receipt');
  expect(attachment.status()).toBe(401);
});

test('un vendedor recupera su contraseña por correo desde el login común', async ({ page, request }) => {
  await page.route('**/api/auth/password-recovery/start', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ email: 'vendedor@example.test' });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/vendedor/login');
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByRole('button', { name: '¿Olvidaste tu contraseña?' }).click();
  await expect(page.getByText('DNI', { exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Email de tu cuenta' }).fill('vendedor@example.test');
  await page.getByRole('button', { name: 'Solicitar enlace' }).click();
  await expect(page.getByRole('heading', { name: 'Revisá tu correo' })).toBeVisible();
  await page.getByRole('button', { name: 'Volver al inicio de sesión' }).click();
  await expect(page.getByRole('button', { name: 'Iniciar sesión' })).toBeVisible();

  const oldRecovery = await request.post('/api/auth/password-recovery/start', { data: { role: 'vendor', dni: '00000000' } });
  expect(oldRecovery.status()).toBe(400);
  expect(await oldRecovery.json()).not.toHaveProperty('challengeToken');
});

test('el DNI por sí solo no restablece la contraseña del administrador', async ({ request }) => {
  const start = await request.post('/api/auth/password-recovery/start', { data: { role: 'admin', dni: '00000000' } });
  expect(start.status()).toBe(400);
  expect(await start.json()).not.toHaveProperty('challengeToken');
  const complete = await request.post('/api/auth/password-recovery/complete', { data: {} });
  expect(complete.status()).toBe(410);
});

test('el ingreso con DNI queda retirado y sus enlaces viejos llevan al login común', async ({ page, request }) => {
  const response = await request.post('/api/auth/dni-login', {
    data: { action: 'confirm', role: 'vendor', email: 'equipo@example.test', token: 'enlace-anterior' },
  });
  expect(response.status()).toBe(410);
  expect(await response.json()).not.toHaveProperty('customToken');
  for (const path of ['/admin/login/dni', '/vendedor/login/dni']) {
    await page.goto('about:blank');
    await page.goto(`${path}#enlace-anterior`);
    await expect(page).toHaveURL(/\/admin\/login#inicio$/);
    await expect(page.getByRole('link', { name: 'Ingresar con DNI' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Iniciar sesión' })).toBeVisible();
  }
});

test('la cuenta superadministradora entra a Administración después de verificar su correo', async ({ page }, testInfo) => {
  const uid = 'superadministrador-de-prueba';
  const email = 'tucsdigital@gmail.com';
  const now = Math.floor(Date.now() / 1000);
  const token = (claims: object) => [
    { typ: 'JWT' }, { sub: uid, auth_time: now, iat: now, exp: now + 3600, ...claims },
  ].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.fixture';
  const initialToken = token({});
  const adminToken = token({ baftAdmin: true, baftSuperAdmin: true });
  let verified = false;
  await page.route('https://identitytoolkit.googleapis.com/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('accounts:signInWithPassword')) {
      return route.fulfill({ json: { localId: uid, idToken: initialToken, refreshToken: 'fixture', expiresIn: '3600' } });
    }
    if (path.endsWith('accounts:lookup')) {
      return route.fulfill({ json: { users: [{ localId: uid, email, emailVerified: verified }] } });
    }
    if (path.endsWith('accounts:sendOobCode')) {
      expect(route.request().postDataJSON()).toMatchObject({ requestType: 'VERIFY_EMAIL', idToken: initialToken });
      return route.fulfill({ json: { email } });
    }
    return route.abort();
  });
  await page.route('https://securetoken.googleapis.com/**', (route) => route.fulfill({
    json: { access_token: adminToken, refresh_token: 'fixture', expires_in: '3600' },
  }));
  await page.route('**/api/auth/access', (route) => route.fulfill({
    json: { uid, admin: verified, vendor: false, superAdmin: verified, needsSuperAdminVerification: !verified, passwordChangeVendorId: null },
  }));
  await page.route('**/api/admin/reportes?*', (route) => route.fulfill({ status: 503, json: { error: 'Sin datos de prueba' } }));
  await page.goto('/admin/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill('Clave-de-prueba-123!');
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.getByRole('button', { name: 'Enviar enlace de verificación' }).click();
  await expect(page.getByText('Enlace de verificación enviado')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/login$/);

  verified = true;
  const refreshedToken = page.waitForResponse('https://securetoken.googleapis.com/**');
  await page.getByRole('button', { name: 'Ya verifiqué mi correo' }).click();
  expect((await refreshedToken).ok()).toBe(true);
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Menú de cuenta y accesos' }).click();
  await expect(page.getByRole('menuitem', { name: 'Nueva reserva' })).toHaveAttribute('href', '/admin/ventas/nueva');
  await expect(page.getByRole('menuitem', { name: 'Portal de vendedores' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await test.step('Correos verifica las reservas sin enviar y permite procesar urgentes con confirmación', async () => {
    let sends = 0;
    const saved: string[] = [];
    const contact = { customerEmail: '', customerPhone: '+54', manual: true, whatsappOnly: false, customerCountry: '', revision: '100:2' };
    await page.route('**/api/admin/reservas', route => {
      const { reservationId, updateContact } = route.request().postDataJSON();
      expect(route.request().method()).toBe('PATCH');
      expect(updateContact).toEqual({ revision: '100:2', customerPhone: '+54 9 11 5555 5500',
        whatsappOnly: reservationId === 'r1', customerEmail: reservationId === 'r1' ? '' : 'ana@example.test' });
      saved.push(reservationId);
      return route.fulfill({ json: { success: true } });
    });
    const today = argentinaDateKey();
    const scheduled = shiftDay(today, 1);
    const passenger = { name: 'María López', excursion: 'Glaciar Perito Moreno', phone: '+54 9 11 5555 5500',
      email: 'reservas@baftravel.com', channel: 'WhatsApp', origin: 'Manual', departure: shiftDay(today, 2) };
    const job = { id: 'test-voucher', reservationId: 'r3', reservationCode: '000151', type: 'cliente_voucher_48hs',
      subject: 'Voucher de tu excursión', to: passenger.email, revision: '101:5', attempts: 0, passenger,
      nextAttemptAt: `${scheduled}T11:00:00.000Z`, status: 'pending' };
    let handover: { at: string; by: string } | null = null;
    let rescheduled = false;
    const history = Array.from({ length: 30 }, (_, i) => ({ day: shiftDay(today, i - 29), count: (i * 7) % 10 + 1 }));
    const sent = { ...job, status: 'sent', sentAt: `${today}T12:00:00Z`, nextAttemptAt: null, receipt: { status: 'delivered', occurredAt: `${today}T12:00:01Z` } };
    await page.route('**/api/admin/emails?*', route => {
      const params = new URL(route.request().url()).searchParams;
      const range = params.get('range');
      if (range === 'sentAt') expect(params.get('from')).toBe(today);
      const jobs = range === 'sentAt' ? [sent] : range ? [job] : [job, ...['Carlos Ríos','Andrea Martín','Bruno Ramos','Sofía Rodríguez','Lucía González','Daniel García','Valeria Flores','Joaquín Vega'].map((name, i) => ({
        ...job, id: `sample-${i}`, reservationCode: `000${152 + i}`, passenger: { ...passenger, name, excursion: i % 2 ? 'Lago Argentino' : 'Todo Glaciares' },
        nextAttemptAt: `${shiftDay(scheduled, Math.floor(i / 3))}T11:00:00.000Z`, to: `pasajero${i}@example.test`,
      }))];
      return route.fulfill({ json: { jobs, sendingAvailable: true, nextCursor: null } });
    });
    await page.route('**/api/admin/reservas/r3/voucher', route => route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' }));
    await page.route('**/api/admin/emails/monitor*', route => {
      const request = route.request();
      if (request.method() === 'POST') {
        const body = request.postDataJSON();
        if (body.action === 'schedule') {
          expect(body).toEqual({ action: 'schedule', jobId: job.id, day: scheduled, time: '09:30', revision: '101:5' });
          rescheduled = true;
          job.nextAttemptAt = `${scheduled}T12:30:00.000Z`;
          return route.fulfill({ json: { ok: true } });
        }
        if (body.action === 'handover') {
          expect(body).toEqual({ action: 'handover', reservationId: 'r3', revision: '100:2' });
          handover = { by: 'Operador de prueba', at: new Date().toISOString() };
          return route.fulfill({ json: handover });
        }
        expect(request.postDataJSON()).toEqual({ action: 'dispatch' });
        sends++;
        return route.fulfill({ json: { sent: 1, skipped: 0, failed: 0 } });
      }
      const query = new URL(request.url()).searchParams;
      if (query.has('activity')) return route.fulfill({ json: history });
      if (query.has('job')) return route.fulfill({ json: { html: '<h1>Voucher de prueba</h1>',
        schedule: { first: `${scheduled}T11:00:00.000Z`, last: `${scheduled}T23:59:00.000Z` },
        contact: { ...contact, customerEmail: passenger.email, customerPhone: passenger.phone }, handover, history: [] } });
      if (query.has('reservation')) {
        expect(query.get('reservation')).toBe(saved.at(-1));
        return route.fulfill({ json: { scanned: 1, rows: [], cursor: null } });
      }
      if (query.has('review')) return route.fulfill({ json: query.has('cursor')
        ? { scanned: 1, rows: saved.includes('r1') ? [] : [{ id: 'r1', code: 'BAFT-123', issues: ['Sin confirmación'],
          contact, daysUntil: 1, date: '2027-01-10' }], cursor: null }
        : { scanned: 30, rows: saved.includes('r2') ? [] : [{ id: 'r2', code: 'BAFT-456', date: '2027-01-20', daysUntil: 11,
          issues: ['Email corporativo de BAFT como titular'], contact: { ...contact, customerEmail: 'reservas@baftravel.com',
            customerPhone: '+54 9 11 5555 5500' } }], cursor: 'previous' } });
      return route.fulfill({ json: { sender: 'reservas@baftravel.com', aligned: true, webhook: false, pending: 9,
        dispatch: { delayed: true, checkedAt: new Date(Date.now() - 3600000).toISOString() }, sendingAvailable: true,
        yesterday: 3, attention: saved.includes('r1') ? 0 : 1, next: job.nextAttemptAt,
        due: sends ? 0 : 1, delayed: 0, urgent: sends ? 0 : 1, failed: 0, sent: 4, delivered: 1, unconfirmed: 3, bounced: 0,
        complained: 0, suppressed: 0, deferred: 0, deliveryFailed: 0 } });
    });
    await page.getByRole('link', { name: 'Correos', exact: true }).click();
    const monitor = page.getByRole('region', { name: 'Control de comunicaciones' });
    await monitor.getByRole('button', { name: 'Revisar sistema' }).click({ timeout: 15_000 });
    await expect(monitor.getByText(/Sin webhook de Resend/)).toBeVisible();
    await expect(monitor.getByText(/Hace más de 15 minutos que no se registra actividad/)).toBeVisible();
    await expect(monitor.getByText(/0 correos con más de 15 minutos/)).toBeVisible();
    await monitor.getByRole('button', { name: 'Revisar sistema' }).click();
    await page.setViewportSize({ width: 1440, height: 1030 });
    const openVoucher = page.getByRole('button', { name: 'Ver detalle · Voucher · 000151' });
    await expect(openVoucher).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('bandeja.png') });
    await monitor.getByRole('button', { name: 'Vista compacta' }).click();
    await expect(monitor.getByRole('button', { name: /Aceptados hoy/ })).toBeHidden();
    await expect(monitor.getByRole('button', { name: /reserva para revisar/ })).toBeVisible();
    await monitor.getByRole('button', { name: 'Vista compacta' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => monitor.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(340);
    await page.screenshot({ path: testInfo.outputPath('bandeja-movil.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1440, height: 1030 });
    await page.getByRole('button', { name: 'Calendario', exact: true }).click();
    await page.getByRole('button', { name: 'Ver semana' }).click();
    if (new Date(`${today}T12:00Z`).getUTCDay() === 0) {
      await page.getByRole('region', { name: 'Calendario de envíos' }).getByRole('button', { name: 'Siguiente' }).click();
    }
    await page.getByRole('button', { name: /· 1 envío$/ }).click();
    await openVoucher.click();
    const drawer = page.getByRole('dialog', { name: /Voucher · 000151/ });
    await expect(drawer.frameLocator('iframe').getByText('Voucher de prueba')).toBeVisible();
    await drawer.getByRole('button', { name: 'PDF actual' }).click();
    await expect(drawer.getByRole('link', { name: 'Descargar voucher actual' })).toHaveAttribute('href', /^blob:/);
    await drawer.getByRole('button', { name: 'Reprogramar' }).click();
    await drawer.getByRole('combobox', { name: 'Hora argentina: hora' }).selectOption('07');
    await expect(drawer.getByRole('button', { name: 'Revisar horario' })).toBeDisabled();
    await drawer.getByRole('combobox', { name: 'Hora argentina: hora' }).selectOption('09');
    await drawer.getByRole('combobox', { name: 'Hora argentina: minutos' }).selectOption('30');
    await page.screenshot({ path: testInfo.outputPath('programacion.png') });
    await drawer.getByRole('button', { name: 'Revisar horario' }).click();
    expect(rescheduled).toBe(false);
    await page.getByRole('button', { name: 'Confirmar reprogramación' }).click();
    await expect(openVoucher).toContainText('09:30');
    await openVoucher.click();
    await drawer.getByRole('button', { name: 'Entregada por WhatsApp' }).click();
    expect(handover).toBeNull();
    await page.getByRole('button', { name: 'Confirmar entrega por WhatsApp' }).click();
    await expect(drawer).toHaveCount(0);
    await openVoucher.click();
    await expect(drawer.getByText(/Operador de prueba/)).toBeVisible();
    await drawer.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await page.getByRole('button', { name: 'Resumen', exact: true }).click();
    await page.getByRole('button', { name: '30 días' }).click();
    const bars = page.getByRole('button', { name: /· \d+ aceptados/ });
    await expect(bars).toHaveCount(30);
    await bars.last().click();
    await expect(openVoucher).toContainText('Entregado');
    await monitor.getByRole('button', { name: /Entregados hoy/ }).click();
    await expect(page.getByText('Entregado', { exact: true })).toHaveCount(2);
    await monitor.getByRole('button', { name: 'Revisar sistema' }).click();
    await monitor.getByRole('button', { name: 'Revisar reservas' }).click();
    const review = page.getByRole('dialog');
    await expect(review.getByText(/31 reservas revisadas/)).toBeVisible();
    await expect(review.getByRole('link', { name: 'Reserva BAFT-123' })).toHaveAttribute('href', '/admin/ventas/r1');
    await expect(review.getByRole('listitem').first()).toContainText('Alta · Mañana');
    await review.getByRole('button', { name: 'Hoy o mañana (1)' }).click();
    await expect(review.getByRole('link', { name: 'Pedir email por WhatsApp' })).toHaveCount(0);
    await review.getByRole('button', { name: 'Corregir contacto' }).click();
    await review.getByRole('checkbox', { name: /Cliente sin email/ }).check();
    await expect(review.getByRole('button', { name: 'Guardar contacto' })).toBeDisabled();
    await review.getByLabel('WhatsApp con código de país').fill('+54 9 11 5555 5500');
    await review.getByRole('button', { name: 'Guardar contacto' }).click();
    await expect(review.getByText(/31 reservas revisadas · 1 con observaciones/)).toBeVisible();
    await review.getByRole('button', { name: 'Email de BAFT (1)' }).click();
    await expect(review.getByRole('link', { name: 'Pedir email por WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa.me\/5491155555500\?text=/);
    await review.getByRole('button', { name: 'Corregir contacto' }).click();
    await review.getByLabel('Correo del titular').fill('ana@example.test');
    await review.getByRole('button', { name: 'Guardar y preparar envíos' }).click();
    await expect(review.getByText(/31 reservas revisadas · 0 con observaciones/)).toBeVisible();
    expect(saved).toEqual(['r1', 'r2']);
    await page.unroute('**/api/admin/reservas');
    await page.keyboard.press('Escape');
    const process = monitor.getByRole('button', { name: 'Procesar urgentes y pendientes' });
    await process.click();
    expect(sends).toBe(0);
    await page.getByRole('button', { name: 'Confirmar envío' }).click();
    await expect(process).toBeDisabled();
    await expect(review).toBeHidden();
    expect(sends).toBe(1);
    await page.unroute('**/api/admin/emails?*');
  });

  await test.step('Pagos muestra el impacto histórico antes de aplicar una corrección', async () => {
    const batch = { ids: ['r1'], revision: 'a'.repeat(64) };
    let applied = false;
    let releasePayments!: () => void;
    let pending = new Promise<void>(resolve => { releasePayments = resolve; });
    await page.route('**/api/admin/finanzas?currency=*', async (route) => {
      await pending;
      await route.fulfill({ json: {
        obligations: [], balances: [], totals: { payable: 0, receivable: 0, providers: 0 }, currency: 'ARS',
        reservations: [], counterparties: [], ledger: [], hotelCurrencyReview: [],
      } });
    });
    await page.route('**/api/admin/finanzas/recalculo*', (route) => {
      if (route.request().method() === 'POST') {
        expect(route.request().postDataJSON()).toEqual({ ...batch, scope: 'providers', replaceCustom: false, reason: 'Corrección de tarifas' });
        applied = true;
        return route.fulfill({ json: { applied: 1 } });
      }
      return route.fulfill({ json: { batch, cursor: null, scanned: 2, rows: [
        { id: 'r1:provider', reservationId: 'r1', code: 'BAFT-01', excursion: 'Glaciares', party: 'Proveedor Sur', date: '2026-11-05', currency: 'ARS', baftCommission: 2000,
          before: { amount: 10000, paid: 10000, payable: 0 }, after: { amount: 8000, paid: 10000, payable: 0, excess: 2000 } },
        { id: 'r2:currency', reservationId: 'r2', code: 'BAFT-02', excursion: 'Glaciares', party: 'Reserva', date: '', currency: '',
          review: 'Moneda de reserva inválida o ausente.' },
      ] } });
    });
    await page.getByRole('link', { name: 'Pagos', exact: true }).click();
    const skeleton = page.locator('.admin-payment-skeleton');
    const filters = page.getByRole('region', { name: 'Filtros', exact: true });
    const viewport = page.viewportSize();
    try {
      await expect(skeleton).toBeVisible({ timeout: 15_000 });
      await page.screenshot({ path: test.info().outputPath('pagos-carga.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
      await expect(skeleton.locator('.liquidation-totals > div')).toHaveCount(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
      await page.screenshot({ path: test.info().outputPath('pagos-carga-mobile.png'), fullPage: true });
    } finally {
      releasePayments();
      if (viewport) await page.setViewportSize(viewport);
    }
    await expect(filters).toBeVisible();
    pending = new Promise<void>(resolve => { releasePayments = resolve; });
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.locator('.admin-payment-refresh')).toBeVisible();
      await expect(filters).toBeVisible();
      await expect(skeleton).toHaveCount(0);
    } finally {
      releasePayments();
    }
    await expect(page.locator('.admin-payment-refresh')).toHaveCount(0);
    await test.step('Proveedores verifica todas las páginas antes de actualizar y refresca los saldos', async () => {
      const writes: string[][] = [];
      const first = Array.from({ length: 25 }, (_, i) => `old-${i}`);
      await page.route('**/api/admin/finanzas/servicios*', route => {
        if (route.request().method() === 'POST') {
          const { ids } = route.request().postDataJSON();
          writes.push(ids);
          return route.fulfill({ json: { completed: ids.length, skipped: 0, failed: 0 } });
        }
        return route.fulfill({ json: new URL(route.request().url()).searchParams.has('cursor')
          ? { scanned: 2, ids: ['recent'], upcoming: 1, invalid: 0, cursor: null }
          : { scanned: 100, ids: first, upcoming: 0, invalid: 3, cursor: 'next' } });
      });
      await page.getByRole('button', { name: 'Proveedores', exact: true }).click();
      await page.getByRole('button', { name: 'Verificar servicios pendientes' }).click();
      const review = page.getByRole('dialog', { name: 'Verificar servicios pendientes' });
      await expect(review.getByText('102', { exact: true })).toBeVisible();
      expect(writes).toHaveLength(0);
      const reload = page.waitForResponse('**/api/admin/finanzas?currency=ARS');
      await review.getByRole('button', { name: 'Actualizar 26 servicios' }).click();
      await expect(review.getByText(/Servicios actualizados: 26/)).toBeVisible();
      expect(writes).toEqual([first, ['recent']]);
      await reload;
      await review.getByRole('button', { name: 'Cerrar', exact: true }).click();
    });
    await page.getByRole('button', { name: 'Recalcular tarifas históricas' }).click();
    const dialog = page.getByRole('dialog', { name: 'Recalcular comisiones y costos históricos' });
    await expect(dialog.getByRole('combobox')).toHaveValue('providers');
    await dialog.getByRole('button', { name: 'Generar vista previa' }).click();
    await expect(dialog.getByText('Pago excedente', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Comisión de BAFT', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Moneda de reserva inválida o ausente.', { exact: false })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Aplicar a 1 reserva' })).toBeDisabled();
    expect(applied).toBe(false);
    await dialog.getByLabel('Motivo de la corrección').fill('Corrección de tarifas');
    await dialog.getByRole('button', { name: 'Aplicar a 1 reserva' }).click();
    await expect(dialog.getByText('Recálculo aplicado.', { exact: false })).toBeVisible();
    expect(applied).toBe(true);
  });

  await test.step('Ventas permite corregir BAFT por un hotel sin perder la seña', async () => {
    const initial = {
      version: 1, serviceExecuted: false, channel: 'front', sellerHotelId: '', sellerHotelName: '', commissionMethod: '',
      pickupType: 'other', pickupHotelId: '', pickupHotelName: '', pickupAddress: '', pickupTime: '',
      commissions: null, providers: [], costsComplete: false, notes: '', diet: '', automaticEmails: true,
    };
    let operations = initial;
    const reservation = { id: 'seller-fixture', reservationCode: 'BAFT-17', packageId: 'excursion', packageTitle: 'Glaciares',
      date: '2026-11-05', currency: 'ars', amountTotal: 100000, people: 1, customerName: 'Pasajero de prueba', status: 'reserved', createdByAdmin: true };
    let writes = 0;
    await page.route('**/api/admin/reservas/seller-fixture?payments=1', (route) => route.fulfill({ json: {
      reservation: { ...reservation, operations }, serviceDueAt: null, statusLink: null,
      payments: [{ id: 'deposit', amount: 40000, currency: 'ars', method: 'cash', movementType: 'payment', status: 'paid',
        collectedBy: 'baft', collectorConfirmed: true, createdAt: '2026-10-19T13:00:00Z' }],
    } }));
    await page.route('**/api/admin/counterparties', (route) => route.fulfill({ json: {
      counterparties: [{ kind: 'hotel', active: true, id: 'hotel-sur', name: 'Hotel Sur', address: 'Av. Lago' }],
    } }));
    await page.route('**/api/admin/reservation-operations?*', (route) => route.fulfill({ json: { providers: [], sellerHotelIds: ['hotel-sur'] } }));
    await page.route('**/api/admin/reservation-operations', (route) => {
      const body = route.request().postDataJSON();
      expect(body.operations).toMatchObject({ sellerHotelId: 'hotel-sur', commissionMethod: 'cash' });
      const { expected, collectors } = body.sellerCorrection;
      const paidHotel = collectors[0]?.collector === 'hotel';
      if (expected) {
        expect(expected).toBe('b'.repeat(64));
        expect(collectors).toEqual([{ id: 'deposit', collector: 'baft' }]);
        writes++;
        operations = { ...initial, sellerHotelId: 'hotel-sur', sellerHotelName: 'Hotel Sur', commissionMethod: 'cash' };
        return route.fulfill({ json: { operations } });
      }
      return route.fulfill({ json: { preview: {
        expected: 'b'.repeat(64), from: 'BAFT', to: 'Hotel Sur', hasHotel: true, currency: 'ARS', issue: null,
        payments: [{ id: 'deposit', amount: 40000, currency: 'ARS', date: '2026-10-19', before: 'baft', collector: paidHotel ? 'hotel' : 'baft' }],
        after: { commission: 10000, payable: paidHotel ? 0 : 10000, receivable: paidHotel ? 30000 : 0 },
      } } });
    });
    await page.goto('/admin/ventas/seller-fixture');
    await page.getByRole('tab', { name: 'Operación' }).click();
    await page.getByRole('button', { name: 'Editar reserva', exact: true }).click();
    await page.getByRole('button', { name: 'Hotel', exact: true }).click();
    const seller = page.getByRole('combobox', { name: 'Hotel que realizó la venta' });
    await seller.click();
    await page.getByRole('option', { name: /Hotel Sur/ }).click();
    await expect(page.getByLabel('Medio de pago de la reserva')).toHaveValue('cash');
    await page.getByRole('button', { name: 'Guardar', exact: true }).click();
    const correction = page.getByRole('dialog', { name: 'Cambiar quién realizó la venta' });
    const collector = correction.getByLabel('¿Quién cobró?');
    await expect(collector).toHaveValue('baft');
    await collector.selectOption('hotel');
    await expect(correction.getByText('300 ARS', { exact: true })).toBeVisible();
    await collector.selectOption('baft');
    await expect(correction.getByText('Hotel debe a BAFT', { exact: true }).locator('..')).toContainText('0 ARS');
    expect(writes).toBe(0);
    await correction.getByRole('button', { name: 'Confirmar cambio' }).click();
    await expect(correction).toHaveCount(0);
    await expect(page.locator('dl').filter({ hasText: 'Venta realizada por' }).getByText('Hotel Sur')).toBeVisible();
    await page.getByRole('tab', { name: 'Pagos' }).click();
    await expect(page.getByText(/Recibió BAFT/)).toBeVisible();
    expect(writes).toBe(1);
  });
});

for (const admin of [false, true]) {
test(admin ? 'la cuenta con ambos roles entra a Administración y cambia de portal desde su cuenta' : 'la cuenta vendedora entra directo a su portal', async ({ page }) => {
  const email = 'vendedor@example.test';
  const password = 'Clave-de-prueba-123!';
  const uid = 'vendedor-de-prueba';
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const fixtureToken = `${encode({ typ: 'JWT' })}.${encode({ sub: uid, auth_time: now, iat: now, exp: now + 3600, ...(admin ? { baftAdmin: true } : {}) })}.fixture`;
  let signIns = 0;
  let mustChangePassword = false;
  let releaseAccess: () => void = () => {};
  let releaseAudit: () => void = () => {};
  const accessReady = new Promise<void>((resolve) => { releaseAccess = resolve; });
  const auditReady = new Promise<void>((resolve) => { releaseAudit = resolve; });
  await page.route('https://identitytoolkit.googleapis.com/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('accounts:signInWithPassword')) {
      signIns++;
      expect(route.request().postDataJSON()).toMatchObject({ email, password });
      return route.fulfill({ json: { localId: uid, idToken: fixtureToken, refreshToken: 'fixture', expiresIn: '3600' } });
    }
    if (path.endsWith('accounts:lookup')) {
      return route.fulfill({ json: { users: [{ localId: uid, email, emailVerified: true }] } });
    }
    return route.abort();
  });
  await page.route('**/api/auth/access', async (route) => {
    await accessReady;
    await route.fulfill({
      json: { uid, admin, vendor: true, superAdmin: false, needsSuperAdminVerification: false, passwordChangeVendorId: mustChangePassword ? 'vendedor-demo' : null },
    });
  });
  await page.route('**/api/admin/auditoria/sesion', async (route) => {
    await auditReady;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/admin/reportes?*', (route) => route.fulfill({ status: 503, json: { error: 'Sin datos de prueba' } }));
  await page.route('**/api/vendor/me', (route) => route.fulfill({
    json: { vendor: { id: 'vendedor-demo', name: 'Vendedor Prueba', email, mustChangePassword, defaultCommission: null, allowedPackages: null } },
  }));
  await page.route('**/api/vendor/dashboard', (route) => route.fulfill({
    json: { totals: { reservations: 0, manual: 0, online: 0 }, links: { active: 0, total: 0 }, byStatus: {}, byCurrency: {}, topLinks: [], recent: [] },
  }));
  await page.goto('/admin/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  const accessRequest = page.waitForRequest('**/api/auth/access');
  const auditRequest = admin ? page.waitForRequest('**/api/admin/auditoria/sesion') : null;
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  try {
    await accessRequest;
    await expect(page.getByRole('heading')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toHaveCount(0);
  } finally {
    releaseAccess();
  }

  const openVendorPortal = async () => {
    await page.getByRole('button', { name: 'Menú de cuenta y accesos' }).click();
    await page.getByRole('menuitem', { name: 'Portal de vendedores' }).click();
  };
  if (auditRequest) {
    try {
      expect((await auditRequest).postDataJSON()).toEqual({ action: 'login' });
      await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
      await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    } finally {
      releaseAudit();
    }
    await openVendorPortal();
  }
  await expect(page).toHaveURL(/\/vendedor$/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Hola, Vendedor' })).toBeVisible();

  const adminPortal = page.getByRole('link', { name: 'Volver a Administración' });
  if (admin) {
    await adminPortal.click();
    await expect(page).toHaveURL(/\/admin$/);
    expect(signIns).toBe(1);

    const seller = { uid: 'otra-cuenta', name: 'Vendedora Demo', email: 'equipo@example.test',
      disabled: false, admin: false, vendor: true, vendorId: 'ficha-demo', protectedAdmin: false, superAdmin: false };
    const owner = { uid: 'cuenta-reservada', name: 'Cuenta propietaria', email: 'propietaria@example.test',
      disabled: false, admin: true, vendor: false, vendorId: null, protectedAdmin: true, superAdmin: true };
    await page.route('**/api/admin/usuarios?*', (route) => route.fulfill({ json: { accounts: [owner, seller], next: null } }));
    await page.route('**/api/admin/usuarios', (route) => {
      expect(route.request().method()).toBe('PATCH');
      expect(route.request().postDataJSON()).toEqual({ uid: seller.uid, admin: true, vendor: true });
      return route.fulfill({ json: { account: { ...seller, admin: true } } });
    });
    await page.goto('/admin/usuarios');
    const fields = page.getByRole('dialog');
    const ownerRow = page.getByRole('row').filter({ hasText: owner.email });
    await expect(ownerRow).toContainText('Superadministrador');
    await ownerRow.getByRole('button', { name: 'Editar roles' }).click();
    const ownerRole = fields.getByRole('checkbox', { name: 'Superadministrador' });
    await expect(ownerRole).toBeChecked();
    await expect(ownerRole).toBeDisabled();
    await page.keyboard.press('Escape');

    await page.getByRole('row').filter({ hasText: seller.email }).getByRole('button', { name: 'Editar roles' }).click();
    await fields.getByRole('checkbox', { name: 'Administrador absoluto' }).click();
    await expect(fields.getByRole('checkbox', { name: 'Vendedor', exact: true })).toBeChecked();
    await fields.getByRole('button', { name: 'Guardar roles' }).click();
    await expect(page.getByRole('row').filter({ hasText: seller.email })).toContainText('Administrador absoluto · Vendedor');

    mustChangePassword = true;
    await openVendorPortal();
    await expect(page).toHaveURL(/\/vendedor$/);
    await expect(page.getByRole('heading', { name: 'Actualizá tu contraseña' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Hola, Vendedor' })).toHaveCount(0);
  } else {
    await expect(adminPortal).toHaveCount(0);
  }
});
}

test('la consulta y edición de roles requieren una sesión', async ({ request }) => {
  expect((await request.get('/api/auth/access')).status()).toBe(401);
  const write = await request.patch('/api/admin/usuarios', { data: { uid: 'cuenta-prueba', admin: true, vendor: true } });
  expect([401, 403, 500]).toContain(write.status());
});

for (const remember of [false, true]) {
  test(`Administración comparte la sesión ${remember ? 'recordada' : 'temporal'} entre pestañas sin borrar el trabajo`, async ({ page, context }) => {
    test.setTimeout(75_000);
    const uid = 'admin-pestanas';
    const email = 'admin@example.test';
    const now = Math.floor(Date.now() / 1000);
    const token = [{ typ: 'JWT' }, { sub: uid, auth_time: now, iat: now, exp: now + 3600, baftAdmin: true }]
      .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.') + '.fixture';
    let signIns = 0;
    let accessReads = 0;
    let accessStatus = 200;
    let admin = true;
    let accessPending: Promise<void> | undefined;
    await context.route('https://identitytoolkit.googleapis.com/**', (route) => {
      const endpoint = new URL(route.request().url()).pathname;
      if (endpoint.endsWith('accounts:signInWithPassword')) {
        signIns++;
        return route.fulfill({ json: { localId: uid, idToken: token, refreshToken: 'fixture', expiresIn: '3600' } });
      }
      if (endpoint.endsWith('accounts:lookup')) {
        return route.fulfill({ json: { users: [{ localId: uid, email, emailVerified: true }] } });
      }
      return route.abort();
    });
    await context.route('https://firestore.googleapis.com/**', (route) => route.abort());
    await context.route('**/api/auth/access', async (route) => {
      accessReads++;
      expect(route.request().headers()['authorization']).toBe(`Bearer ${token}`);
      await accessPending;
      if (accessStatus !== 200) return route.fulfill({ status: accessStatus, json: { error: 'Consulta de acceso rechazada' } });
      return route.fulfill({ json: { uid, admin, vendor: false, superAdmin: false, needsSuperAdminVerification: false, passwordChangeVendorId: null } });
    });
    await context.route('**/api/admin/auditoria/sesion', (route) => route.fulfill({ json: { ok: true } }));
    await context.route('**/api/admin/reportes?*', (route) => route.fulfill({ status: 503, json: { error: 'Sin datos de prueba' } }));
    await context.route('**/api/admin/usuarios?*', (route) => route.fulfill({ json: { accounts: [], next: null } }));
    await context.route('**/api/admin/counterparties', (route) => route.fulfill({ json: { counterparties: [] } }));

    const signIn = async () => {
      await page.getByRole('textbox', { name: 'Email' }).fill(email);
      await page.getByLabel('Contraseña', { exact: true }).fill('Clave-de-prueba-123!');
      if (!remember) await page.getByRole('checkbox', { name: 'Recordarme' }).uncheck();
      await page.getByRole('button', { name: 'Iniciar sesión' }).click();
      await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 20_000 });
    };
    await page.goto('/admin/login');
    await signIn();
    const sidebar = page.getByRole('complementary', { name: 'Navegación de administración' });
    await sidebar.evaluate((element) => element.setAttribute('data-prueba-persistencia', 'presente'));
    await sidebar.getByRole('link', { name: 'Usuarios y roles', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Usuarios y roles' })).toBeVisible({ timeout: 15_000 });
    await expect(sidebar).toHaveAttribute('data-prueba-persistencia', 'presente');
    expect(accessReads).toBe(1);

    // Open the form directly so the legacy redirect cannot reload the draft during the popup check.
    await page.goto('/admin/paquetes/nuevo');
    const draft = page.locator('#titulo');
    await draft.fill('Excursión en edición');
    let releaseAccess: () => void = () => {};
    accessPending = new Promise<void>((resolve) => { releaseAccess = resolve; });
    const [dashboard] = await Promise.all([
      page.waitForEvent('popup'),
      sidebar.getByRole('link', { name: 'Abrir Dashboard en otra pestaña' }).click(),
    ]);
    try {
      await expect(dashboard.getByRole('complementary', { name: 'Navegación de administración' })).toBeVisible();
      await expect(dashboard.getByRole('status', { name: 'Cargando contenido' })).toBeVisible();
      await expect(dashboard.getByText(/Verificando autenticación/)).toHaveCount(0);
    } finally {
      accessPending = undefined;
      releaseAccess();
    }
    await expect(dashboard.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    await expect.poll(() => dashboard.evaluate(() => window.opener === null)).toBe(true);
    await dashboard.close();
    await expect(draft).toHaveValue('Excursión en edición');

    accessStatus = 503;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText(/No se pudieron actualizar tus permisos/)).toBeVisible();
    await expect(draft).toHaveValue('Excursión en edición');
    accessStatus = 200;
    await page.getByRole('button', { name: 'Reintentar', exact: true }).click();
    await expect(page.getByText(/No se pudieron actualizar tus permisos/)).toHaveCount(0);

    await sidebar.getByRole('button', { name: /Ir a una sección/ }).click();
    const search = page.getByRole('dialog', { name: 'Ir a una sección' });
    await search.getByRole('textbox', { name: 'Buscar sección' }).fill('usuarios');
    const [users] = await Promise.all([
      page.waitForEvent('popup'),
      search.getByRole('link', { name: 'Abrir Usuarios y roles en otra pestaña' }).click(),
    ]);
    await expect(users.getByRole('heading', { name: 'Usuarios y roles' })).toBeVisible();
    await expect(draft).toHaveValue('Excursión en edición');
    expect(signIns).toBe(1);

    const independent = await context.newPage();
    await independent.goto('/admin');
    if (remember) {
      await expect(independent.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
      await context.route('https://securetoken.googleapis.com/**', (route) => route.abort());
      admin = false;
      await independent.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(independent.getByRole('heading', { name: 'Acceso denegado' })).toBeVisible();
      await expect(independent.getByRole('heading', { name: 'Dashboard', exact: true })).toHaveCount(0);
      admin = true;
    } else {
      await expect(independent).toHaveURL(/\/admin\/login$/);
    }
    await independent.close();
    await expect(draft).toHaveValue('Excursión en edición');

    await users.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(users).toHaveURL(/\/admin\/login$/);
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole('button', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    if (!remember) {
      await signIn();
      accessStatus = 401;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(page).toHaveURL(/\/admin\/login$/);
      await expect(page.getByRole('button', { name: 'Iniciar sesión', exact: true })).toBeVisible();
    }
  });
}
