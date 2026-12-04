import { test, expect } from '@playwright/test';

test('flujo sin fechas: muestra Reservar y arma href con pax', async ({ page }) => {
  await page.goto('/e2e/booking');

  const reserveLink = page.getByRole('link', { name: /Reservar/i }).first();
  await expect(reserveLink).toBeVisible();
  await expect(reserveLink).toHaveAttribute('href', /date=sin-fecha/);
  await expect(reserveLink).toHaveAttribute('href', /people=1/);

  const incChildren = page.getByRole('button', { name: 'Sumar Niños' });
  await incChildren.click();
  await incChildren.click();

  await expect(reserveLink).toHaveAttribute('href', /people=3/);
  await expect(reserveLink).toHaveAttribute('href', /pax=%7B/);

  for (let i = 0; i < 3; i += 1) {
    await incChildren.click();
  }

  await expect(incChildren).toBeDisabled();
  await expect(reserveLink).toHaveAttribute('href', /people=6/);
});

test('flujo con fechas: las compras no agotan fechas y se conserva el máximo por reserva', async ({ page }) => {
  await page.goto('/e2e/booking?mode=dates');

  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByText('Elegí tu fecha')).toBeVisible();

  const selectable = page.locator('button[aria-label^="Seleccionar "]');
  await expect(selectable).toHaveCount(2);

  await page.getByRole('button', { name: 'Cerrar' }).click();

  const incChildren = page.getByRole('button', { name: 'Sumar Niños' });
  for (let i = 0; i < 5; i += 1) {
    await incChildren.click();
  }
  await expect(incChildren).toBeDisabled();

  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(selectable).toHaveCount(2);
});

test('seguridad: bloquea origen no autorizado en MP preference', async ({ request }) => {
  const response = await request.post('/api/mercadopago/preference', {
    headers: {
      origin: 'https://evil.example',
    },
    data: {},
  });

  expect(response.status()).toBe(403);
});

test('el enlace de reserva abre el detalle sin formulario y actualiza la información al volver a abrirlo', async ({ page }) => {
  let status = 'reserved';
  let statusLabel = 'Reservado pendiente con seña';
  let people = 2;
  let balance = 8000;
  let seats: string[] = [];
  let extras: string[] = [];
  let releaseInitialResponse: () => void = () => {};
  const initialResponse = new Promise<void>((resolve) => { releaseInitialResponse = resolve; });
  await page.route('**/api/reservas/detalle', async (route) => {
    expect(route.request().method()).toBe('POST');
    const payload = route.request().postDataJSON();
    if (payload.voucher) {
      expect(payload).toEqual({ token: 'enlace-de-prueba', voucher: true });
      expect(status).toBe('completed');
      await route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' });
      return;
    }
    expect(payload).toEqual({ token: 'enlace-de-prueba' });
    await initialResponse;
    await route.fulfill({ json: { ok: true, reservation: {
      code: 'BAFT-001', status, statusLabel, title: 'Excursión de prueba', date: '2027-08-24',
      departureTime: '09:00', pickup: 'Hotel de prueba', pickupTime: '08:30',
      people, seats, extras, total: 10000, paid: 10000 - balance, balance,
      currency: 'ARS', voucherAvailable: status === 'completed',
    } } });
  });
  await page.goto('/consultar-reserva/detalle#enlace-de-prueba');
  const card = page.getByRole('article');
  try {
    await expect(card).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('status')).toHaveText('Consultando tu reserva…');
    await expect(card).toHaveCSS('border-top-left-radius', '36px');
    const skeleton = card.locator('[class*="skeleton"]').first();
    await expect(skeleton).toHaveCSS('animation-name', /shimmer/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(skeleton).toHaveCSS('animation-name', 'none');
  } finally {
    releaseInitialResponse();
  }
  await expect(page.getByRole('heading', { name: 'Tu reserva está registrada' })).toBeVisible();
  await expect(page.getByText('Excursión de prueba', { exact: true })).toBeVisible();
  await expect(card.locator('..')).toHaveCSS('background-image', /radial-gradient/);
  await expect(card.locator('header')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.getByRole('heading', { name: 'Tu salida' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pago', exact: true })).toBeVisible();
  await expect(page.getByText('Reservado pendiente con seña')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar voucher' })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByText('Butacas', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Adicionales', { exact: true })).toHaveCount(0);
  status = 'completed';
  statusLabel = 'Confirmada';
  people = 3;
  balance = 0;
  seats = ['A1', 'A2', 'A3'];
  extras = ['Navegación (por pasajero)', 'Lunch (por reserva)'];
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Tu reserva está confirmada' })).toBeVisible();
  await expect(page.getByText('Pasajeros', { exact: true }).locator('..')).toContainText('3');
  await expect(page.getByText('Butacas', { exact: true }).locator('..')).toContainText('A1, A2, A3');
  await expect(page.getByText('Adicionales', { exact: true }).locator('..').getByRole('listitem')).toHaveText(extras);
  await expect(page.getByText('Sin saldo pendiente')).toBeVisible();
  await expect(page.getByText('Sin saldo pendiente').locator('..')).toHaveCSS('background-color', 'rgb(230, 241, 233)');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(card).toHaveCSS('border-top-left-radius', '24px');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar voucher' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('voucher-BAFT.pdf');
  expect(await download.failure()).toBeNull();
});

test('la consulta desde WhatsApp muestra los adicionales y los horarios guardados', async ({ page }) => {
  await page.route('**/api/reservas/lookup', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: 'BAFT-001', email: 'pasajero@example.test' });
    await route.fulfill({ json: { ok: true, reservation: {
      code: 'BAFT-001', status: 'completed', packageTitle: 'Tour Perito Moreno', departureDate: '2027-08-24',
      departureTime: '09:00', pickup: 'Hotel de prueba', pickupTime: '08:30', people: 2, selectedSeats: ['A1', 'A2'],
      selectedExtras: [
        { label: 'Navegación', scope: 'per_person' }, { label: 'Lunch', scope: 'per_booking' }, { label: 'Guía' },
      ],
      customerMasked: { name: 'P***', email: 'p***@example.test' }, amountTotal: 10000, currency: 'ARS',
    } } });
  });
  await page.goto('/es/consultar-reserva?code=BAFT-001');
  await page.getByPlaceholder('tuemail@mail.com').fill('pasajero@example.test');
  await page.getByRole('button', { name: 'Consultar', exact: true }).click();
  const additionalServices = page.getByText('Adicionales', { exact: true }).locator('..').getByRole('listitem');
  await expect(additionalServices).toHaveText(['Navegación (por pasajero)', 'Lunch (por reserva)', 'Guía']);
  await expect(page.getByText('Horario de salida: 09:00')).toBeVisible();
  await expect(page.getByText('Horario de encuentro: 08:30')).toBeVisible();
  await expect(page.getByText('A1, A2', { exact: true })).toBeVisible();
});

test('el detalle privado rechaza solicitudes sin enlace', async ({ request }) => {
  const response = await request.post('/api/reservas/detalle', { data: { code: 'BAFT-001' } });
  expect(response.status()).toBe(404);
  expect(response.headers()['cache-control']).toContain('no-store');
  expect(await response.json()).toEqual({ ok: false });
});

for (const paymentMethod of ['mercadopago', 'wetravel']) {
  test(`el checkout valida los datos del titular antes de iniciar ${paymentMethod}`, async ({ request }) => {
    const response = await request.post('/api/mercadopago/preference', {
      data: { slug: 'excursion-prueba', people: 1, date: 'sin-fecha', paymentMethod },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).details).toHaveProperty('customerEmail');
  });
}
