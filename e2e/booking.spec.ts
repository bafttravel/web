import { test, expect } from '@playwright/test';
import type { ReservationPassengerSummary } from '../lib/reservas/passengers';
import type { ReservationMoneyDetails } from '../lib/sales/reservation-breakdown';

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
  let token = 'enlace-de-prueba';
  let status = 'reserved';
  let people = 2;
  let total = 10000;
  let balance = 8000;
  let complimentary = false;
  let departureTime = '09:00';
  let passengers: ReservationPassengerSummary[] = [];
  let moneyDetails: ReservationMoneyDetails | undefined;
  let seats: string[] = [];
  let extras: string[] = [];
  let releaseInitialResponse: () => void = () => {};
  const initialResponse = new Promise<void>((resolve) => { releaseInitialResponse = resolve; });
  await page.route('**/api/reservas/detalle', async (route) => {
    expect(route.request().method()).toBe('POST');
    const payload = route.request().postDataJSON();
    if (payload.voucher) {
      expect(payload).toEqual({ token, voucher: true });
      expect(status).toBe('completed');
      await route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' });
      return;
    }
    expect(payload).toEqual({ token });
    await initialResponse;
    await route.fulfill({ json: { ok: true, reservation: {
      code: 'BAFT-001', status, title: 'Excursión de prueba', dateFormatted: '24/08/2027', customerName: 'Ana de Prueba',
      departureTime, pickup: 'Hotel de prueba', pickupTime: '08:30',
      people, passengers, seats, extras, total, paid: total - balance, balance, complimentary, moneyDetails,
      currency: 'ARS', paymentMethods: ['Transferencia'], voucherAvailable: status === 'completed',
    } } });
  });
  await page.goto(`/consultar-reserva/detalle#${token}`);
  const card = page.getByRole('article');
  try {
    await expect(card).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('status')).toHaveText('Consultando tu reserva…');
    const skeleton = card.locator('[class*="skeleton"]').first();
    await expect(skeleton).toHaveCSS('animation-name', /shimmer/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(skeleton).toHaveCSS('animation-name', 'none');
  } finally {
    releaseInitialResponse();
  }
  await expect(page.getByRole('heading', { name: 'Excursión de prueba', level: 1 })).toBeVisible();
  await expect(card.locator('..')).toHaveCSS('background-image', 'none');
  await expect(page.getByText('Código de reserva').locator('..')).toContainText('#BAFT-001');
  const departure = page.getByRole('region', { name: 'Tu salida' });
  const departureFacts = departure.locator('dl');
  await expect(departureFacts).toHaveCount(1);
  await expect(departureFacts.getByText('Fecha', { exact: true }).locator('..')).toContainText('24/08/2027');
  await expect(departureFacts.getByText('Horario de salida').locator('..')).toContainText('09:00');
  await expect(departureFacts.getByText('Horario de encuentro').locator('..')).toContainText('08:30');
  await expect(departureFacts.getByText('Punto de encuentro').locator('..')).toContainText('Hotel de prueba');
  await expect(departure.locator('svg')).toHaveCount(3);
  const payment = page.getByRole('region', { name: 'Pago', exact: true });
  await expect(payment.getByText('Medio de pago').locator('..').getByRole('listitem')).toHaveText('Transferencia');
  const moneyTable = payment.getByRole('table', { name: 'Desglose de pago' });
  await expect(moneyTable.getByRole('row', { name: 'Saldo pendiente $ 80' })).toBeVisible();
  await expect(page.getByText('Con seña', { exact: true })).toBeVisible();
  await expect(page.getByText('A nombre de').locator('..')).toContainText('Ana de Prueba');
  await expect(page.getByText('Ver pasajeros', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Contactar por WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\//);
  await expect(page.getByRole('button', { name: 'Descargar voucher' })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByText('Butacas', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Adicionales incluidos', { exact: true })).toHaveCount(0);
  status = 'completed';
  people = 3;
  balance = 0;
  departureTime = '';
  passengers = [{ name: 'Julia de Prueba', category: 'adult' }, { name: 'Tomás de Prueba', category: 'minor' }];
  moneyDetails = {
    incomplete: false, rows: [
      { label: 'Importe base de la reserva', value: '$ 80', details: ['2 adultos × $ 30', '1 menor × $ 20'] },
      { label: 'Navegación (por pasajero) · 3 × $ 10', value: '$ 30' },
      { label: 'Lunch (por reserva)', value: '$ 10' },
      { label: 'Descuento', value: '-$ 20' },
      { label: 'Total', value: '$ 100', emphasis: 'total' },
      { label: 'Abonado neto', value: '$ 100' },
    ],
  };
  seats = ['A1', 'A2', 'A3'];
  extras = ['Navegación (por pasajero)', 'Lunch (por reserva)'];
  token = 'DEMO5806LINKDEPRUEBAAA';
  await page.goto(`/r#${token}`);
  await expect(page).toHaveURL(/\/consultar-reserva\/detalle#DEMO5806LINKDEPRUEBAAA$/);
  await expect(page.getByText('Confirmada', { exact: true })).toBeVisible();
  await expect(departure.getByText('Horario de salida')).toHaveCount(0);
  await expect(departure.getByText('Horario de encuentro').locator('..')).toContainText('08:30');
  await expect(page.getByText('Pasajeros', { exact: true }).locator('..')).toContainText('3');
  await expect(page.getByText('Butacas', { exact: true }).locator('..').getByRole('listitem')).toHaveText(seats);
  const baseRow = moneyTable.getByRole('row', { name: /Importe base de la reserva/ });
  await expect(baseRow.getByRole('rowheader').getByText('2 adultos × $ 30', { exact: true })).toBeVisible();
  await expect(baseRow.getByRole('rowheader').getByText('1 menor × $ 20', { exact: true })).toBeVisible();
  await expect(baseRow.getByRole('cell')).toHaveText('$ 80');
  const extraRow = moneyTable.getByRole('row', { name: /Navegación/ });
  await expect(extraRow.getByRole('rowheader')).toHaveText('Navegación (por pasajero) · 3 × $ 10');
  await expect(extraRow.getByRole('cell')).toHaveText('$ 30');
  await expect(moneyTable.getByRole('row', { name: 'Descuento -$ 20' })).toBeVisible();
  await expect(moneyTable.getByRole('cell', { name: '$ 100', exact: true })).toHaveCount(2);
  await expect(payment.getByText('Pago completado', { exact: true })).toBeVisible();
  const passengerToggle = page.getByText('Ver pasajeros', { exact: true });
  await expect(passengerToggle).toBeVisible();
  await expect(page.getByText('Julia de Prueba', { exact: true })).toBeHidden();
  await passengerToggle.press('Enter');
  await expect(page.getByText('Julia de Prueba', { exact: true }).locator('..')).toContainText('Adulto');
  await expect(page.getByText('Tomás de Prueba', { exact: true }).locator('..')).toContainText('Menor');
  await page.setViewportSize({ width: 320, height: 790 });
  await expect(payment).toHaveCSS('grid-column-start', 'auto');
  await expect(extraRow.getByRole('rowheader')).toHaveCSS('text-align', 'left');
  await expect(extraRow.getByRole('cell')).toHaveCSS('text-align', 'right');
  await expect(extraRow.getByRole('cell')).toHaveCSS('white-space', 'nowrap');
  const amountColumn = await moneyTable.getByRole('cell').evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().right));
  expect(new Set(amountColumn).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar voucher' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('voucher-BAFT.pdf');
  expect(await download.failure()).toBeNull();
  total = 0;
  complimentary = true;
  moneyDetails = undefined;
  await page.reload();
  await expect(payment.getByText('Cortesía', { exact: true })).toBeVisible();
  await expect(payment.getByText('Pago completado', { exact: true })).toHaveCount(0);
  status = 'cancelled';
  await page.reload();
  await expect(page.getByText('Cancelada', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar voucher' })).toHaveCount(0);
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
      moneyDetails: { incomplete: true, rows: [
        { label: 'Importe base de la reserva', value: '$ 100', details: ['2 pasajeros × $ 50'] },
        { label: 'Saldo pendiente', value: '$ 40,50', emphasis: 'due' },
      ] },
    } } });
  });
  await page.goto('/es/consultar-reserva?code=BAFT-001');
  await page.getByPlaceholder('tuemail@mail.com').fill('pasajero@example.test');
  await page.getByRole('button', { name: 'Consultar', exact: true }).click();
  const additionalServices = page.getByText('Adicionales', { exact: true }).locator('..').getByRole('listitem');
  await expect(additionalServices).toHaveText(['Navegación (por pasajero)', 'Lunch (por reserva)', 'Guía']);
  const departureFacts = page.getByRole('region', { name: 'Tu salida' }).locator('dl');
  await expect(departureFacts).toHaveCount(1);
  await expect(departureFacts.getByText('Fecha', { exact: true }).locator('..')).toContainText('24 de agosto de 2027');
  await expect(departureFacts.getByText('Horario de salida', { exact: true }).locator('..')).toContainText('09:00');
  await expect(departureFacts.getByText('Horario de encuentro', { exact: true }).locator('..')).toContainText('08:30');
  await expect(departureFacts.getByText('Punto de encuentro', { exact: true }).locator('..')).toContainText('Hotel de prueba');
  await expect(page.getByText('A1, A2', { exact: true })).toBeVisible();
  const moneyTable = page.getByRole('table', { name: 'Desglose de pago' });
  await expect(moneyTable.getByRole('rowheader', { name: /Importe base de la reserva/ })).toContainText('2 pasajeros × $ 50');
  await expect(moneyTable.getByRole('row', { name: 'Saldo pendiente $ 40,50' })).toBeVisible();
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
