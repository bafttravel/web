import { test, expect } from '@playwright/test';

test('new administrative reads never disclose business data without authentication', async ({ request }) => {
  for (const path of ['/api/admin/reportes', '/api/admin/finanzas', '/api/admin/finanzas/detalle?reserva=test', '/api/admin/counterparties', '/api/admin/package-operations?id=test', '/api/admin/emails?view=queue', '/api/admin/auditoria', '/api/admin/auditoria?archive=test']) {
    const response = await request.get(path);
    expect([401, 403, 500]).toContain(response.status());
    const body = await response.json();
    expect(body.error).toBeTruthy();
    expect(body).not.toHaveProperty('reservations');
    expect(body).not.toHaveProperty('reservation');
    expect(body).not.toHaveProperty('summary');
    expect(body).not.toHaveProperty('counterparties');
    expect(body).not.toHaveProperty('jobs');
  }
});
test('administrative writes reject unauthenticated requests before executing mutations', async ({ request }) => {
  for (const path of ['/api/admin/finanzas', '/api/admin/finanzas/pagos-proveedores', '/api/admin/finanzas/pagos-hoteles', '/api/admin/reservation-payments', '/api/admin/counterparties', '/api/admin/package-operations', '/api/admin/comprobantes', '/api/admin/emails', '/api/admin/auditoria', '/api/admin/auditoria/sesion', '/api/admin/catalogos']) {
    const response = await request.post(path, { data: {} });
    expect([401, 403, 500]).toContain(response.status());
    expect((await response.json()).error).toBeTruthy();
  }
  const response = await request.patch('/api/admin/reservation-operations', { data: {} });
  expect([401, 403, 500]).toContain(response.status());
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

test('el portal de vendedores recupera el acceso por email', async ({ page, request }) => {
  await page.route('**/api/vendor/password-reset', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ email: 'vendedor@example.test' });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/vendedor/login');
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

for (const { portal, role } of [{ portal: '/admin', role: 'auto' }, { portal: '/vendedor', role: 'vendor' }]) {
  test(`el login de ${role} solicita un enlace para ingresar con DNI`, async ({ page }) => {
    await page.route('**/api/auth/dni-login', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        action: 'request', role, email: 'equipo@example.test', dni: '00000000',
      });
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto(`${portal}/login`);
    await page.getByRole('link', { name: 'Ingresar con DNI' }).click();
    await page.getByRole('textbox', { name: 'Email de tu cuenta' }).fill('equipo@example.test');
    await page.getByLabel('DNI', { exact: true }).fill('00000000');
    await page.getByRole('button', { name: 'Enviar enlace' }).click();
    await expect(page.getByRole('heading', { name: 'Revisá tu correo' })).toBeVisible();
  });
}

test('el DNI por sí solo no restablece la contraseña del administrador', async ({ request }) => {
  const start = await request.post('/api/auth/password-recovery/start', { data: { role: 'admin', dni: '00000000' } });
  expect(start.status()).toBe(400);
  expect(await start.json()).not.toHaveProperty('challengeToken');
  const complete = await request.post('/api/auth/password-recovery/complete', { data: {} });
  expect(complete.status()).toBe(410);
});

test('el enlace de DNI espera la confirmación del correo y sale de la URL', async ({ page }) => {
  const token = `${'1'.repeat(64)}.${'2'.repeat(64)}`;
  await page.route('**/api/auth/dni-login', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      action: 'confirm', role: 'vendor', email: 'equipo@example.test', token,
    });
    return route.fulfill({ status: 400, json: { error: 'El enlace venció o ya fue usado.' } });
  });
  await page.goto(`/vendedor/login/dni#${token}`);
  await expect(page.getByRole('heading', { name: 'Confirmá tu ingreso' })).toBeVisible();
  await expect(page).toHaveURL(/\/vendedor\/login\/dni$/);
  await expect(page.getByLabel('DNI', { exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Email de tu cuenta' }).fill('equipo@example.test');
  await page.getByRole('button', { name: 'Confirmar ingreso' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'El enlace venció o ya fue usado.' })).toBeVisible();
});

test('un vendedor que confirma su DNI desde el login común llega directo a su portal', async ({ page }) => {
  const email = 'vendedor@example.test';
  const uid = 'vendedor-de-prueba';
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const fixtureToken = `${encode({ typ: 'JWT' })}.${encode({ sub: uid, iat: now, exp: now + 3600 })}.fixture`;
  await page.route('https://identitytoolkit.googleapis.com/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('accounts:signInWithCustomToken')) {
      return route.fulfill({ json: { localId: uid, idToken: fixtureToken, refreshToken: 'fixture', expiresIn: '3600' } });
    }
    if (path.endsWith('accounts:lookup')) {
      return route.fulfill({ json: { users: [{ localId: uid, email, emailVerified: true }] } });
    }
    return route.abort();
  });
  await page.route('**/api/vendor/me', (route) => route.fulfill({
    json: { vendor: { id: 'vendedor-demo', name: 'Vendedor Prueba', email, mustChangePassword: false, defaultCommission: null, allowedPackages: null } },
  }));
  await page.route('**/api/vendor/dashboard', (route) => route.fulfill({
    json: { totals: { reservations: 0, manual: 0, online: 0 }, links: { active: 0, total: 0 }, byStatus: {}, byCurrency: {}, topLinks: [], recent: [] },
  }));
  const linkToken = `${'1'.repeat(64)}.${'2'.repeat(64)}`;
  await page.route('**/api/auth/dni-login', (route) => {
    expect(route.request().postDataJSON()).toEqual({ action: 'confirm', role: 'auto', email, token: linkToken });
    return route.fulfill({ json: { role: 'vendor', customToken: 'fixture-custom-token' } });
  });
  await page.goto(`/admin/login/dni#${linkToken}`);
  await page.getByRole('textbox', { name: 'Email de tu cuenta' }).fill(email);
  await page.getByRole('button', { name: 'Confirmar ingreso' }).click();
  await expect(page).toHaveURL(/\/vendedor$/);
  await expect(page.getByRole('heading', { name: 'Hola, Vendedor' })).toBeVisible();
});
