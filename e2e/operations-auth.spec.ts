import { test, expect } from '@playwright/test';

test('new administrative reads never disclose business data without authentication', async ({ request }) => {
  for (const path of ['/api/admin/reportes', '/api/admin/finanzas', '/api/admin/finanzas/detalle?reserva=test', '/api/admin/counterparties', '/api/admin/package-operations?id=test', '/api/admin/emails?view=queue']) {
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
  for (const path of ['/api/admin/finanzas', '/api/admin/finanzas/pagos-proveedores', '/api/admin/finanzas/pagos-hoteles', '/api/admin/reservation-payments', '/api/admin/counterparties', '/api/admin/package-operations', '/api/admin/comprobantes', '/api/admin/emails']) {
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
