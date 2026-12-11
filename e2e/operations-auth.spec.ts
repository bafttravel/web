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
    await page.goto(`${path}#enlace-anterior`);
    await expect(page).toHaveURL(/\/admin\/login#inicio$/);
    await expect(page.getByRole('link', { name: 'Ingresar con DNI' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Iniciar sesión' })).toBeVisible();
  }
});

test('la cuenta superadministradora entra a Administración después de verificar su correo', async ({ page }) => {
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
  await expect(page.getByRole('link', { name: 'Ir al portal de vendedores' })).toHaveCount(0);
});

for (const admin of [false, true]) {
test(admin ? 'la cuenta con ambos roles entra a Administración y cambia de portal en un clic' : 'la cuenta vendedora entra directo a su portal', async ({ page }) => {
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

  const vendorPortal = page.getByRole('link', { name: 'Ir al portal de vendedores' });
  if (auditRequest) {
    try {
      expect((await auditRequest).postDataJSON()).toEqual({ action: 'login' });
      await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
      await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    } finally {
      releaseAudit();
    }
    await vendorPortal.click();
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
    await vendorPortal.click();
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
