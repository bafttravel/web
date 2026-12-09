import { test, expect, type Locator } from '@playwright/test';
import { jsPDF } from 'jspdf';
import type { EmailQueueJob } from '../lib/admin/email-queue';
import type { ReservationCommunication } from '../lib/admin/reservation-communication';

async function chooseCatalog(input: Locator, query: string, option = query) {
  await input.fill(query);
  await input.page().getByRole('listbox').getByRole('option', { name: option }).click();
}

test('reservation attachment thumbnails render images and the first PDF page with a fallback for other files', async ({ page }) => {
  const pdf = new jsPDF();
  pdf.text('Comprobante de prueba', 20, 20);
  await page.route('**/api/admin/reservas/test/adjuntos/pdf/vista-previa', (route) => {
    expect(route.request().headers().authorization).toBe('Bearer test-only');
    return route.fulfill({ contentType: 'application/pdf', body: Buffer.from(pdf.output('arraybuffer')) });
  });
  await page.route('https://example.test/receipt.png', (route) => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64'),
  }));
  await page.goto('/e2e/admin-design?screen=uploads');
  const previews = page.getByRole('region', { name: 'Miniaturas de comprobantes' });
  await previews.scrollIntoViewIfNeeded();
  await expect(previews.getByRole('link', { name: /Voucher.pdf/ }).locator('canvas')).toHaveAttribute('data-rendered', 'true');
  await expect.poll(() => previews.getByRole('link', { name: /Foto.png/ }).locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(previews.getByRole('link', { name: /Planilla.xlsx/ })).toContainText('XLSX');
});

test('reservation PDF download uses the shared attachment renderer and a minimal reminder', async ({ page }, testInfo) => {
  await page.goto('/e2e/admin-design?screen=voucher');
  await expect(page.getByText(/Habitación|LEGACY-ROOM-SECRET/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Editar operación', exact: true }).click();
  await expect(page.getByLabel(/Habitación/i)).toHaveCount(0);
  await expect(page.getByText(/Habitación|LEGACY-ROOM-SECRET/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelar edición', exact: true }).click();
  await page.evaluate(() => { window.open = (url) => { document.documentElement.dataset.sharedVoucherUrl = String(url); return null; }; });
  await page.getByRole('button', { name: 'Abrir chat de WhatsApp', exact: true }).click();
  const shared = await page.evaluate(() => document.documentElement.dataset.sharedVoucherUrl || '');
  const whatsappUrl = new URL(shared);
  expect(whatsappUrl.origin).toBe('https://wa.me');
  expect(whatsappUrl.pathname).toBe('/12025550142');
  const whatsappMessage = whatsappUrl.searchParams.get('text');
  const summary = page.getByRole('link', { name: 'Ver resumen de la reserva' });
  await expect(summary).toHaveAttribute('href', '/r#DEMO5806LINKDEPRUEBAAA');
  await expect(summary).toHaveAttribute('target', '_blank');
  expect(whatsappMessage).toContain(await summary.evaluate((link: HTMLAnchorElement) => link.href));
  expect(whatsappMessage).toContain('¡Hola, María de Prueba x 2!');
  expect(whatsappMessage).toContain('*Medio de pago:* Transferencia');
  expect(whatsappMessage).toContain('Seguinos en nuestras redes sociales: *@baftravel*');
  expect(whatsappMessage).not.toContain('Mercado Pago');
  expect(whatsappMessage).toContain('Gracias por elegirnos para disfrutar de *Discovery C/T*');
  expect(whatsappMessage).toContain('*Punto de encuentro:* Hostería de Prueba — Avenida del Lago 100');
  expect(whatsappMessage).toContain('*Horario de salida:* 08:00\n*Horario de encuentro:* 07:30');
  expect(whatsappMessage).toContain('*Adicionales incluidos:*\n- Navegación (por pasajero)\n- Lunch (por reserva)');
  expect(whatsappMessage).toContain('/r#DEMO5806LINKDEPRUEBAAA');
  expect(whatsappMessage).not.toContain('/consultar-reserva/detalle#');
  expect(whatsappMessage).not.toContain('/consultar-reserva?code=');
  expect(whatsappMessage).not.toMatch(/Habitación|LEGACY-ROOM-SECRET/);
  const mail = page.frameLocator('iframe[title="Email de recordatorio con datos de prueba"]');
  await expect(mail.getByText('¡Hola! 😊', { exact: true })).toBeVisible();
  await expect(mail.getByText('Adjuntamos el voucher de tu excursión con los datos de la reserva.')).toBeVisible();
  await expect(mail.getByText(/A partir de:\s*07:30 \(salida: 08:00\)/)).toBeVisible();
  await expect(mail.getByText(/Navegación \(por pasajero\).*Lunch \(por reserva\)/)).toBeVisible();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar voucher PDF', exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('voucher-DEMO-5806.pdf');
  await download.saveAs(testInfo.outputPath('voucher_datos_de_prueba.pdf'));
  await expect(page.getByRole('button', { name: 'Descargar voucher PDF', exact: true })).toBeEnabled();
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('recordatorio_minimal_datos_de_prueba.png'), fullPage: true });
  const unauthenticated = await page.request.get('/api/admin/reservas/fixture-voucher/voucher');
  expect(unauthenticated.status()).not.toBe(200);
  await page.route('**/e2e/admin-design/voucher', (route) => route.fulfill({ status: 500, body: 'Error de prueba' }));
  await page.getByRole('button', { name: 'Descargar voucher PDF', exact: true }).click();
  await expect(page.getByText('No se pudo generar el voucher de prueba', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar voucher PDF', exact: true })).toBeEnabled();
});

test('el encabezado de ventas distingue los estados y muestra importes sin desbordar en celular', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=voucher');
  const header = page.locator('.admin-sale-header');
  const scenario = page.getByLabel('Estado de prueba');
  await expect(header.getByRole('heading', { name: 'Discovery C/T' })).toBeVisible();
  await expect(header.getByText('DEMO-5806')).toBeVisible();
  await expect(header.getByText('Total de la venta').locator('..')).toContainText('$200.000');
  await expect(header.getByText('Cobrado neto').locator('..')).toContainText('$1.000');
  await expect(header.getByText('Saldo pendiente', { exact: true }).locator('..')).toContainText('$199.000');
  await expect(header.getByText('Reservado pendiente con seña')).toHaveCSS('background-color', 'rgb(254, 243, 199)');
  await expect(header.getByText('Pago parcial')).toHaveCSS('background-color', 'rgb(254, 243, 199)');

  await scenario.selectOption({ label: 'Sin pago' });
  await expect(header.getByText('Reservado sin pago')).toHaveCSS('background-color', 'rgb(255, 237, 213)');
  await scenario.selectOption({ label: 'Confirmada' });
  await expect(header.getByText('Pagada')).toHaveCSS('background-color', 'rgb(220, 252, 231)');
  await scenario.selectOption({ label: 'Realizada' });
  await expect(header.getByText('Realizada')).toHaveCSS('background-color', 'rgb(4, 120, 87)');
  await scenario.selectOption({ label: 'Cancelada' });
  await expect(header.getByText('Cancelada')).toHaveCSS('background-color', 'rgb(254, 226, 226)');
  await expect(page.getByRole('button', { name: 'Ver resumen de la reserva' })).toBeDisabled();
  await expect(page.getByText('El enlace privado no está disponible para una reserva cancelada.')).toBeVisible();

  await scenario.selectOption({ label: 'Saldo a favor' });
  await expect(header.locator('[data-finance-status="overpaid"]')).toHaveCSS('background-color', 'rgb(219, 234, 254)');
  await expect(header.locator('[data-balance="credit"]')).toContainText('$500');
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(header.locator('[data-balance="credit"]')).toBeVisible();
  await expect.poll(() => header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(page.getByRole('link', { name: 'Ver resumen de la reserva' })).toBeVisible();
});

test('Comunicación consulta cada envío y se actualiza sin perder el formulario', async ({ page }) => {
  const checkedAt = '2027-01-15T16:00:00.000Z';
  const base: EmailQueueJob = {
    id: 'confirm-demo', status: 'sent', type: 'cliente_confirmacion_compra', subject: 'Estado de tu reserva',
    to: 'pasajero@example.test', reservationId: 'fixture-voucher', reservationCode: 'DEMO-5806',
    nextAttemptAt: null, sentAt: checkedAt, cancelledAt: null, updatedAt: checkedAt, createdAt: checkedAt,
    cancelledBy: null, attempts: 1, lastError: null, providerMessageId: 'resend-demo',
  };
  const rowDefaults = { previousSentAt: null, historicalSend: null, expectedRecipient: base.to, recipientChanged: false, blocked: null };
  const summary: ReservationCommunication = {
    checkedAt, sendingAvailable: true, refreshWhileVisible: true,
    rows: [
      { ...rowDefaults, kind: 'confirmation', job: base },
      { ...rowDefaults, kind: 'voucher', job: { ...base, id: 'voucher-demo', status: 'pending', type: 'cliente_voucher_48hs',
        nextAttemptAt: '2027-01-16T11:00:00.000Z', attempts: 0, sentAt: null, providerMessageId: null } },
      { ...rowDefaults, kind: 'internal', expectedRecipient: 'equipo@example.test', job: { ...base, id: 'team-demo',
        status: 'failed', type: 'admin_aviso', to: 'equipo@example.test', lastError: 'Error de conexión', sentAt: null, providerMessageId: null } },
    ],
  };
  const [confirmation, voucher] = summary.rows;
  const scheduledVoucher = voucher.job!;
  let unavailable = false;
  await page.route('**/api/admin/emails**', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ action: 'retry', jobId: 'team-demo' });
      summary.rows[2].job = { ...summary.rows[2].job!, status: 'pending', lastError: null, nextAttemptAt: checkedAt };
      return route.fulfill({ json: { ok: true, queued: true } });
    }
    expect(new URL(route.request().url()).searchParams.get('reservationId')).toBe('fixture-voucher');
    return unavailable ? route.fulfill({ status: 503, json: { error: 'No disponible' } }) : route.fulfill({ json: summary });
  });
  await page.route('**/api/admin/reservas', async (route) => {
    const body = route.request().postDataJSON();
    expect(route.request().method()).toBe('PATCH');
    expect(body).toMatchObject({ reservationId: 'fixture-voucher', sendEmailNow: true });
    if (body.enqueueCustomerConfirmationEmail) {
      confirmation.job = { ...base, id: 'confirm-new', providerMessageId: 'resend-new', to: confirmation.expectedRecipient!, receipt: undefined };
      confirmation.recipientChanged = false;
      return route.fulfill({ json: { emails: [{ sent: true }] } });
    }
    expect(body.enqueueCustomerVoucherEmail).toBe(true);
    voucher.job = scheduledVoucher;
    delete voucher.voucherScheduledFor;
    return route.fulfill({ json: { emails: [{ sent: false, deferred: true }] } });
  });
  await page.clock.install();
  await page.goto('/e2e/admin-design?screen=communication');
  const panel = page.getByRole('region', { name: 'Comunicación' });
  const row = (name: string) => panel.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(row('Confirmación')).toContainText('Aceptado por Resend:');
  await expect(row('Confirmación')).not.toContainText('Entregado');
  await expect(row('Voucher de la excursión')).toContainText('Programado');
  await expect(row('Voucher de la excursión')).toContainText('Para: pasajero@example.test');
  await expect(row('Aviso interno')).toContainText('Para: equipo@example.test');
  await row('Aviso interno').getByText('Ver motivo').click();
  await expect(row('Aviso interno').getByText('Error de conexión')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Ver historial' })).toHaveAttribute('href', '/admin/emails?reservationId=fixture-voucher&view=sent');
  const draft = page.getByLabel('Observaciones de la venta');
  await draft.fill('Comentario sin guardar');
  await row('Aviso interno').getByRole('button', { name: 'Reintentar' }).click();
  await expect(row('Aviso interno')).toContainText('En cola');
  await expect(draft).toHaveValue('Comentario sin guardar');
  base.receipt = { status: 'delivered', occurredAt: checkedAt, reason: null };
  await page.clock.fastForward(21_000);
  await expect(row('Confirmación')).toContainText('Entregado');
  unavailable = true;
  await panel.getByRole('button', { name: 'Actualizar comunicación' }).click();
  await expect(panel).toContainText('Se muestran los últimos datos consultados');
  await expect(row('Confirmación')).toContainText('Entregado');

  unavailable = false;
  confirmation.expectedRecipient = 'otro-pasajero@example.test';
  confirmation.recipientChanged = true;
  voucher.job = { ...scheduledVoucher, status: 'cancelled', cancelledAt: checkedAt, nextAttemptAt: null, lastError: 'Cancelado por el operador' };
  voucher.voucherScheduledFor = scheduledVoucher.nextAttemptAt!;
  await page.setViewportSize({ width: 320, height: 800 });
  await panel.getByRole('button', { name: 'Actualizar comunicación' }).click();
  await expect(row('Confirmación')).toContainText('Para: pasajero@example.test');
  await expect(row('Confirmación')).toContainText('Actual: otro-pasajero@example.test');
  await row('Confirmación').getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(row('Confirmación')).toContainText('Para: otro-pasajero@example.test');
  await expect(row('Confirmación')).not.toContainText('Entregado');
  await expect(row('Voucher de la excursión').getByText('Cancelado', { exact: true })).toBeVisible();
  await row('Voucher de la excursión').getByRole('button', { name: 'Programar voucher' }).click();
  await expect(row('Voucher de la excursión').getByText('Programado', { exact: true })).toBeVisible();
  await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(draft).toHaveValue('Comentario sin guardar');
});

test('la reserva manual permite elegir una excursión oculta habilitada y excluye borradores', async ({ page }) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [] } }));
  await page.route('**/api/admin/reservas', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({ packageId: 'fixture-internal', date: '2030-01-17' });
    await route.fulfill({ json: { id: 'internal-demo' } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  const excursion = page.getByRole('combobox', { name: 'Excursión', exact: true });
  await excursion.click();
  await expect(page.getByRole('option', { name: /Borrador de excursión/ })).toHaveCount(0);
  await page.getByRole('option', { name: /Excursión interna.*Solo uso interno/ }).click();
  await expect(excursion).toHaveValue('Excursión interna');
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('Nombre de prueba');
  await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Ejemplo');
  await page.getByRole('button', { name: 'Crear reserva', exact: true }).click();
  await expect(page).toHaveURL(/created=internal-demo$/);
});

test('manual creation opens and closes its single addon catalog with the right icon and no room field', async ({ page }, testInfo) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [] } }));
  await page.goto('/e2e/admin-design?screen=reservation-form');
  const open = page.getByRole('button', { name: 'Buscar adicionales', exact: true });
  await expect(open).toHaveCount(1);
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await expect(open.locator('svg.lucide-plus')).toHaveCount(1);
  await open.click();
  const close = page.getByRole('button', { name: 'Cerrar', exact: true });
  await expect(close).toHaveAttribute('aria-expanded', 'true');
  await expect(close.locator('svg.lucide-x')).toHaveCount(1);
  await expect(close.locator('svg.lucide-plus')).toHaveCount(0);
  await expect(page.locator('#reservation-addon-catalog')).toHaveCount(1);
  await expect(page.getByPlaceholder('Buscar por adicional o excursión…')).toBeVisible();
  await expect(page.getByText('Detalles opcionales:', { exact: false })).toHaveCount(0);
  await expect(page.getByText(/Habitación/i)).toHaveCount(0);
  await expect(page.getByLabel(/Habitación/i)).toHaveCount(0);
  await readyForScreenshot(page);
  await page.locator('#reservation-addon-catalog').locator('..').screenshot({ path: testInfo.outputPath('adicionales_abiertos_icono_cerrar.png') });
  await close.click();
  await expect(page.locator('#reservation-addon-catalog')).toHaveCount(0);
  await expect(open.locator('svg.lucide-plus')).toHaveCount(1);
  await expect(open).toHaveAttribute('aria-expanded', 'false');
});

test('manual reservation only offers providers of the selected excursion', async ({ page }) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [] } }));
  await page.route('**/api/admin/reservation-operations?*', (route) => {
    expect(route.request().headers().authorization).toBe('Bearer preview-test-token');
    const id = new URL(route.request().url()).searchParams.get('packageId');
    const providers = id === 'fixture-trekking'
      ? [{ id: 'ice', name: 'Navegación Sur' }, { id: 'snow', name: 'Patagonia Trek' }]
      : id === 'fixture-glaciers' ? [{ id: 'boat', name: 'Glaciares Aventura' }] : [];
    return route.fulfill({ json: { providers } });
  });
  await page.route('**/api/admin/reservas', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ packageId: 'fixture-trekking', operations: { providerId: 'snow' } });
    return route.fulfill({ json: { id: 'demo-proveedor' } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  const excursion = page.getByRole('combobox', { name: 'Excursión', exact: true });
  const provider = page.getByRole('combobox', { name: 'Proveedor de la excursión', exact: true });
  const summary = page.getByRole('complementary', { name: 'Resumen de la reserva' });
  await chooseCatalog(provider, 'Navegación Sur');
  await expect(summary).toContainText('Navegación Sur');
  await chooseCatalog(excursion, 'Todo Glaciares');
  await expect(provider).toHaveCount(0);
  await expect(page.getByText(/Se asigna automáticamente/)).toContainText('Glaciares Aventura');
  await chooseCatalog(excursion, 'Servicio a coordinar');
  await expect(page.getByText('No hay proveedores activos configurados para esta excursión.')).toBeVisible();
  await chooseCatalog(excursion, 'Minitrekking');
  await expect(summary).toContainText('Por seleccionar');
  await chooseCatalog(provider, 'Patagonia Trek');
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('Nombre de prueba');
  await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Ejemplo');
  await page.getByRole('button', { name: 'Crear reserva', exact: true }).click();
  await expect(page).toHaveURL(/created=demo-proveedor$/);
});

test('complete reservation form has semantic typography on desktop and mobile', async ({ page }) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [] } }));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/e2e/admin-design?screen=reservation-form');
    await expect(page.getByRole('heading', { name: 'Crear reserva manual' })).toHaveCSS('font-size', '24px');
    for (const name of ['01 · Excursión y salida', '02 · Titular y pasajeros', '03 · Venta y retiro', '04 · Pagos', '05 · Notas y comprobantes']) {
      await expect(page.getByRole('heading', { name, exact: true })).toHaveCSS('font-size', '18px');
      await expect(page.getByRole('heading', { name, exact: true })).toHaveCSS('text-transform', 'none');
    }
    await expect(page.getByText('Resumen', { exact: true }).last()).toHaveCSS('font-size', '18px');
    await expect(page.getByText('Revisá los datos antes de crear la reserva.', { exact: true })).toHaveCSS('font-size', '12px');
    await expect(page.locator('.admin-metric')).toHaveCSS('font-size', '28px');
    const labels = await page.locator('.admin-content label').evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontSize));
    expect(labels.length).toBeGreaterThan(10);
    expect([...new Set(labels)]).toEqual(['14px']);
    const unexpected = await page.locator('.admin-content').evaluate((root) => [...root.querySelectorAll('*')].filter((node) => node.children.length === 0 && node.textContent?.trim() && node.getBoundingClientRect().width > 0 && !node.closest('svg')).map((node) => ({ text: node.textContent?.slice(0, 60), size: getComputedStyle(node).fontSize })).filter(({ size }) => !['12px', '14px', '18px', '24px', '28px'].includes(size)));
    expect(unexpected).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('manual reservations attach files after saving and retry only the failed files', async ({ page }, testInfo) => {
  const reservationId = 'reserva-adjuntos-demo';
  let creations = 0;
  const attempts: string[] = [];
  const genericUploads: string[] = [];
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [] } }));
  await page.route('**/api/upload', async (route) => {
    genericUploads.push(route.request().method());
    await route.abort();
  });
  await page.route('**/api/admin/reservas', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).not.toHaveProperty('attachments');
    expect(route.request().postDataJSON()).toHaveProperty('initialStatus', 'pending');
    expect(route.request().postDataJSON()).not.toHaveProperty('initialPayment');
    creations++;
    await route.fulfill({ json: { id: reservationId } });
  });
  await page.route(`**/api/admin/reservas/${reservationId}/adjuntos`, async (route) => {
    expect(creations).toBe(1);
    expect(route.request().headers().authorization).toBe('Bearer preview-test-token');
    const filename = route.request().postData()?.match(/filename="([^"]+)"/)?.[1] ?? '';
    attempts.push(filename);
    const fail = filename === 'transferencia.pdf' && attempts.filter((name) => name === filename).length === 1;
    await route.fulfill(fail ? { status: 502, json: { error: 'No se pudo subir el archivo.' } } : { json: { ok: true } });
  });

  await page.goto('/e2e/admin-design?screen=reservation-form');
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('Nombre de prueba');
  await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Ejemplo');
  const picker = page.getByRole('group', { name: 'Adjuntar comprobantes y archivos', exact: true }).locator('input[type="file"]');
  await picker.setInputFiles(['seña.pdf', 'transferencia.pdf', 'borrar.pdf'].map((name) => ({
    name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nprueba'),
  })));
  await page.getByRole('button', { name: 'Quitar borrar.pdf', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Quitar seña.pdf', exact: true })).toBeVisible();
  expect(creations).toBe(0);
  expect(attempts).toEqual([]);

  await page.getByRole('button', { name: 'Crear reserva', exact: true }).click();
  await expect(page.getByText('Reserva creada', { exact: true })).toBeVisible();
  await expect(page.getByText('transferencia.pdf:', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Crear reserva', exact: true })).toHaveCount(0);
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('reserva_creada_con_adjunto_pendiente.png') });
  await page.getByRole('button', { name: 'Reintentar archivos pendientes', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`created=${reservationId}$`));
  expect(creations).toBe(1);
  expect(attempts).toEqual(['seña.pdf', 'transferencia.pdf', 'transferencia.pdf']);
  expect(genericUploads).toEqual([]);
});

test('manual reservation offers all initial states and requires a matching real collection', async ({ page }) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [] } }));
  const creations: Record<string, unknown>[] = [];
  await page.route('**/api/admin/reservas', async (route) => {
    creations.push(route.request().postDataJSON());
    await route.fulfill({ json: { id: 'estado-demo' } });
  });
  const excursionSection = page.locator('#reservation-excursion');
  const state = excursionSection.getByRole('combobox', { name: 'Estado inicial', exact: true });
  const paymentsSection = page.getByRole('region', { name: '04 · Pagos', exact: true });
  const payment = paymentsSection.getByRole('group', { name: 'Cobro inicial', exact: true });
  const create = page.getByRole('button', { name: 'Crear reserva', exact: true });
  for (const choice of ['reserved', 'completed', 'cancelled', 'courtesy']) {
    await page.goto('/e2e/admin-design?screen=reservation-form');
    await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('Nombre de prueba');
    await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Ejemplo');
    await expect(state).toHaveValue('pending');
    await expect(state.locator('option')).toHaveText(['Reservado sin pago', 'Reservado pendiente con seña', 'Confirmada', 'Cancelada']);
    await expect(paymentsSection).toContainText('La reserva se creará sin cobro inicial.');
    await expect(payment).toHaveCount(0);
    if (choice === 'courtesy') {
      await page.getByRole('combobox', { name: 'Excursión', exact: true }).click();
      await page.getByRole('option', { name: 'Excursión de cortesía', exact: true }).click();
      await state.selectOption('completed');
      await expect(payment).toHaveCount(0);
      await paymentsSection.getByRole('checkbox', { name: 'Registrar cortesía', exact: true }).check();
    } else if (choice !== 'cancelled') {
      await state.selectOption(choice);
      await expect(excursionSection.getByRole('group', { name: 'Cobro inicial', exact: true })).toHaveCount(0);
      await payment.getByRole('combobox', { name: 'Medio de cobro', exact: true }).selectOption('transfer');
      await expect(payment.getByRole('button', { name: 'Fecha del cobro', exact: true })).toBeVisible();
      const amount = payment.getByRole('spinbutton', { name: 'Importe recibido (ARS)', exact: true });
      await amount.fill(choice === 'reserved' ? '395000' : '20000');
      await create.click();
      await expect(page.getByText(choice === 'reserved' ? 'La seña debe ser menor al total de la reserva.' : 'Para confirmar la reserva, el cobro inicial debe cubrir el total.', { exact: true })).toBeVisible();
      await amount.fill(choice === 'reserved' ? '20000.50' : '395000');
    } else {
      await state.selectOption('reserved');
      await payment.getByRole('combobox', { name: 'Medio de cobro', exact: true }).selectOption('cash');
      await payment.getByRole('spinbutton', { name: 'Importe recibido (ARS)', exact: true }).fill('20000');
      await state.selectOption('cancelled');
      await expect(payment).toHaveCount(0);
      await expect(paymentsSection).toContainText('No se registrará un cobro al crear la reserva cancelada.');
    }
    await create.click();
    await expect(page).toHaveURL(/created=estado-demo$/);
  }
  expect(creations).toMatchObject([
    { initialStatus: 'reserved', initialPayment: { method: 'transfer', amount: 2000050, currency: 'ARS', occurredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } },
    { initialStatus: 'completed', initialPayment: { method: 'transfer', amount: 39500000, currency: 'ARS', occurredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } },
    { initialStatus: 'cancelled' },
    { initialStatus: 'completed', complimentary: true },
  ]);
  expect(creations[2]).not.toHaveProperty('initialPayment');
  expect(creations[3]).not.toHaveProperty('initialPayment');
});

test('complete manual editor keeps excursion dates, pickup time and one live summary together', async ({ page }, testInfo) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [] } }));
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  const summary = page.getByRole('complementary', { name: 'Resumen de la reserva', exact: true });
  await expect(summary).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: 'Resumen de venta y retiro' })).toHaveCount(0);
  await expect(page.getByLabel('Fecha de la excursión', { exact: true })).toHaveText('17/01/2030');
  await expect(page.getByRole('button', { name: 'Fecha de la excursión', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Estado inicial', exact: true })).toHaveValue('pending');
  for (const removed of ['Detalles opcionales: horario e indicaciones', 'Dieta / alergias', 'Indicaciones', 'Enviar confirmación y voucher al cliente', '04 · Cobro', '¿Se recibió dinero?', 'Registrá solamente el dinero que ya se recibió.', 'La reserva se crea sin cobro registrado. Podés cargarlo después.']) await expect(page.getByText(removed, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /^0[1-5] ·/ })).toHaveText([
    '01 · Excursión y salida', '02 · Titular y pasajeros', '03 · Venta y retiro', '04 · Pagos', '05 · Notas y comprobantes',
  ]);
  const paymentsLink = page.getByRole('navigation', { name: 'Secciones de la reserva' }).getByRole('link', { name: 'Pagos', exact: true });
  await expect(paymentsLink).toHaveAttribute('href', '#reservation-payment');
  await expect(page.getByRole('combobox', { name: 'Medio de cobro', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Hotel', exact: true }).first().click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel que realizó la venta', exact: true }), 'Hotel Lago Austral');
  await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('cash');
  await page.getByRole('button', { name: 'Hotel', exact: true }).last().click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true }), 'Patagonia Suites');
  await page.getByRole('combobox', { name: 'Horario de retiro: hora', exact: true }).selectOption('07');
  await page.getByRole('combobox', { name: 'Horario de retiro: minutos', exact: true }).selectOption('30');
  await expect(summary).toContainText('Hotel Lago Austral');
  await expect(summary).toContainText('07:30');
  await expect(summary).toContainText('17/01/2030');
  await page.getByRole('checkbox', { name: /Traslado a la excursión/ }).check();
  await expect(summary.locator('.admin-metric')).toContainText('475.000');
  await expect(summary.getByLabel('Estado del cobro')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Crear reserva', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Crear reserva', exact: true })).toHaveAttribute('form', 'manual-reservation-form');
  await page.getByRole('heading', { name: 'Crear reserva manual', exact: true }).click();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('reserva_manual_redisenada_desktop.png'), fullPage: true });
  const excursion = page.getByRole('combobox', { name: 'Excursión', exact: true });
  await excursion.click(); await page.getByRole('option', { name: 'Todo Glaciares', exact: true }).click();
  const date = page.getByRole('button', { name: 'Fecha de la excursión', exact: true });
  await expect(date).toHaveText('10/02/2030');
  await date.click();
  const calendar = page.getByRole('dialog', { name: 'Elegir fecha', exact: true });
  await expect(calendar.getByRole('button', { name: /11 de febrero de 2030/ })).toBeDisabled();
  await calendar.getByRole('button', { name: /12 de febrero de 2030/ }).click();
  await expect(summary).toContainText('12/02/2030');
  await expect(summary).toContainText('07:30');
  await excursion.click(); await page.getByRole('option', { name: 'Servicio a coordinar', exact: true }).click();
  await expect(page.getByLabel('Fecha de la excursión', { exact: true })).toHaveText('A coordinar');
  await expect(page.getByRole('button', { name: 'Fecha de la excursión', exact: true })).toHaveCount(0);
  await expect(page.getByText('La excursión no tiene salidas programadas.', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  await page.getByRole('combobox', { name: 'Horario de retiro: hora', exact: true }).selectOption('09');
  await page.getByRole('combobox', { name: 'Horario de retiro: minutos', exact: true }).selectOption('15');
  await expect(summary).toContainText('09:15');
  await page.getByRole('combobox', { name: 'Estado inicial', exact: true }).selectOption('reserved');
  await paymentsLink.click();
  await expect(page).toHaveURL(/#reservation-payment$/);
  await expect(page.getByRole('heading', { name: '04 · Pagos', exact: true })).toBeInViewport();
  await expect(page.getByRole('region', { name: '04 · Pagos', exact: true }).getByRole('button', { name: 'Fecha del cobro', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sí, registrar cobro', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('reserva_manual_redisenada_mobile.png'), fullPage: true });
});

test('secondary text retains hierarchy in directories, commissions and payment dialogs', async ({ page }) => {
  for (const screen of ['hotels', 'providers', 'commissions', 'finance']) {
    await page.goto(`/e2e/admin-design?screen=${screen}`);
    await expect(page.locator('.admin-content h1')).toHaveCSS('font-size', '24px');
    const captions = page.locator('.admin-content .text-xs');
    for (let i = 0; i < await captions.count(); i++) await expect(captions.nth(i)).toHaveCSS('font-size', '12px');
  }
  await page.getByRole('button', { name: 'Registrar pago a proveedor', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading')).toHaveCSS('font-size', '18px');
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Proveedor del pago', exact: true })).toHaveCSS('font-size', '14px');
});
import type { Page } from '@playwright/test';

async function readyForScreenshot(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.evaluate(() => {
    let element: HTMLElement | null = document.querySelector('.admin-workspace'); let opacity = 1;
    while (element) { opacity *= Number(getComputedStyle(element).opacity); element = element.parentElement; }
    return opacity;
  })).toBe(1);
}

test('Dashboard unifies analysis and supports compact navigation, filters and keyboard search', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/e2e/admin-design');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await expect(page.getByLabel('Indicadores del período')).toBeVisible();
  await expect(page.locator('.dash-metric').filter({ hasText: 'Margen operativo' })).toContainText('Sin costo de proveedor cargado: 1');
  await expect(page.getByText('Estadísticas y reportes', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Vistas del Dashboard' }).getByRole('button')).toHaveCount(5);
  await expect(page.locator('.dash-advanced')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Blog', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Proveedores', exact: true })).toBeVisible();
  await expect(page.locator('h1')).toHaveCSS('font-size', '24px');
  await expect(page.locator('.dash-panel h2').first()).toHaveCSS('font-size', '18px');
  await expect(page.locator('.dash-metric > strong').first()).toHaveCSS('font-size', '28px');
  await expect(page.locator('.dash-metric > small').first()).toHaveCSS('font-size', '12px');
  await expect(page.locator('.dash-panel').first()).toHaveCSS('border-top-width', '0px');
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_dashboard_desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Filtros', exact: false }).click();
  await expect(page.getByText('Nacionalidad', { exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Vistas del Dashboard' }).getByRole('button', { name: 'Pasajeros', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edad al viajar', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Contraer navegación' }).click();
  await expect(page.getByRole('button', { name: 'Expandir navegación' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('textbox', { name: 'Buscar sección' }).fill('blog');
  await expect(page.getByRole('navigation', { name: 'Resultados de navegación' }).getByRole('link')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Buscar sección' }).fill('hotel');
  await expect(page.getByRole('navigation', { name: 'Resultados de navegación' }).getByRole('link')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
});

test('email queue simplifies details and cancels individual, selected and reservation-scoped deliveries', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=emails');
  await expect(page.getByRole('heading', { name: 'Correos', exact: true })).toBeVisible();
  const states = page.getByRole('navigation', { name: 'Estados de correo' });
  const list = page.getByRole('region', { name: 'Listado de correos' });
  const rows = list.getByRole('listitem');
  const search = page.getByRole('searchbox', { name: 'Buscar por código de reserva o email' });
  const modal = page.getByRole('dialog');
  await expect(rows).toHaveCount(4);
  await expect(page.getByText('fixture-voucher', { exact: false })).toHaveCount(0);
  await expect(list.getByText('Programado', { exact: true })).toBeVisible();
  const sending = rows.filter({ hasText: 'Enviando' });
  await expect(sending.getByRole('button', { name: 'Cancelar envío' })).toHaveCount(0);

  const voucher = rows.filter({ hasText: 'Voucher y recordatorio de salida' });
  await voucher.getByRole('button', { name: 'Enviar ahora' }).click();
  await modal.getByRole('button', { name: 'Confirmar envío' }).click();
  await expect(modal).toBeHidden();
  await expect(voucher.getByText('Programado', { exact: true })).toBeVisible();

  await voucher.getByRole('button', { name: 'Cancelar envío' }).click();
  await modal.getByRole('button', { name: 'Volver' }).click();
  await expect(voucher).toBeVisible();
  await voucher.getByRole('button', { name: 'Cancelar envío' }).click();
  await modal.getByRole('button', { name: 'Confirmar cancelación' }).click();
  await expect(voucher).toHaveCount(0);

  await list.getByRole('button', { name: 'Seleccionar correos visibles' }).click();
  await list.getByRole('button', { name: 'Cancelar seleccionados (2)' }).click();
  await expect(modal.getByRole('heading', { name: 'Cancelar 2 envíos' })).toBeVisible();
  await modal.getByRole('button', { name: 'Confirmar cancelación' }).click();
  await expect(rows).toHaveCount(1);
  await expect(sending).toBeVisible();

  await states.getByRole('button', { name: 'Con problema' }).click();
  await search.fill('000087');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Reserva 000087' })).toBeVisible();
  await expect(rows.getByRole('button', { name: 'Reintentar' })).toBeVisible();
  await rows.getByRole('button', { name: 'Ver detalle' }).click();
  await expect(modal.getByText('Detalle técnico simulado')).toBeHidden();
  await modal.getByText('Información técnica').click();
  await expect(modal.getByText('Detalle técnico simulado')).toBeVisible();
  await modal.getByRole('button', { name: 'Cerrar', exact: true }).click();

  await page.getByRole('button', { name: 'Cancelar pendientes de la reserva (1)' }).click();
  await modal.getByRole('button', { name: 'Confirmar cancelación' }).click();
  await expect(rows).toHaveCount(0);
  await states.getByRole('button', { name: 'Cancelados' }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.getByRole('button', { name: /Cancelar envío|Enviar ahora|Reintentar/ })).toHaveCount(0);
  await states.getByRole('button', { name: 'Enviados' }).click();
  await search.fill('OTRA@EXAMPLE.TEST');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('button', { name: /Cancelar envío|Enviar ahora|Reintentar/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('hotel directory uses search and a focused editor rather than displacing the table', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=hotels');
  await expect(page.getByText('Hotel Lago Austral', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Buscar hoteles' })).toHaveCSS('padding-left', '38px');
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_hoteles_desktop.png'), fullPage: true });
  await page.getByRole('textbox', { name: 'Buscar hoteles' }).fill('Lago');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'Editar Hotel Lago Austral', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByLabel('Razón social', { exact: true })).toHaveValue('Hotel Lago Austral');
  await expect(page.getByLabel('Razón social', { exact: true })).toHaveCSS('font-size', '14px');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
});

test('payments show the familiar five tasks and focused dialogs', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=finance');
  await expect(page.getByRole('heading', { name: 'Pagos', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pagos', exact: true })).toHaveAttribute('href', '/admin/pagos');
  await expect(page.getByRole('navigation', { name: 'Secciones de pagos' }).getByRole('button')).toHaveCount(5);
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_pagos_desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Registrar pago a proveedor', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Proveedor del pago', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Concepto del movimiento', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('button', { name: 'Liquidaciones BAFT', exact: true }).click();
  const liquidation = page.getByRole('table');
  await expect(liquidation).toHaveCount(1);
  await expect(liquidation.getByRole('columnheader', { name: 'Importe Comisión', exact: true })).toBeVisible();
  await expect(liquidation.getByText(/DEMO-1000/).first()).toBeVisible();
  await expect(liquidation).not.toContainText('fixture-r');
  await expect(page.getByText('Gestión de saldos de hoteles', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Estado de saldos' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Exportar Liquidaciones BAFT', exact: true })).toBeVisible();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel', exact: true }), 'Hotel Lago Austral');
  await chooseCatalog(page.getByRole('combobox', { name: 'Excursión', exact: true }), 'Perito Moreno');
  await expect(liquidation.getByText(/DEMO-1000/)).toBeVisible();
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('liquidaciones_baftravel.png'), fullPage: true });
});

test('payment lists show the most recently created reservation or movement first', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const sections = page.getByRole('navigation', { name: 'Secciones de pagos' });
  const rows = page.getByRole('table').locator('tbody tr');
  for (const view of ['Pagos a proveedores', 'Pagos a hoteles', 'Pagos de hoteles a BAFT', 'Balance Hoteles', 'Liquidaciones BAFT']) {
    await sections.getByRole('button', { name: view, exact: true }).click();
    await expect(rows.first()).toContainText('DEMO-1002');
  }

  await sections.getByRole('button', { name: 'Pagos a proveedores', exact: true }).click();
  await page.getByRole('button', { name: 'Pagos realizados', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Movimiento cargado con fecha anterior');
  await expect(rows.last()).toContainText('Movimiento de prueba');
});

test('payment detail opens from every tab and highlights the movement selected in history', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const sections = page.getByRole('navigation', { name: 'Secciones de pagos' });
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista' });
  const dialog = page.getByRole('dialog', { name: 'Detalle financiero' });
  for (const view of ['Pagos a proveedores', 'Pagos a hoteles', 'Pagos de hoteles a BAFT', 'Balance Hoteles', 'Liquidaciones BAFT']) {
    await sections.getByRole('button', { name: view, exact: true }).click();
    await search.fill('DEMO-1001');
    const trigger = page.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1001', exact: true }).first();
    await trigger.click();
    await expect(dialog.getByRole('heading', { name: 'Reserva · DEMO-1001' })).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'Cobros del pasajero' })).toContainText('Recibió: BAFT');
    await expect(dialog.getByRole('region', { name: 'Proveedores', exact: true })).toContainText('Guías de la Patagonia');
    await expect(dialog.getByRole('region', { name: 'Hotel · Patagonia Suites' })).toContainText('Saldo por pagar al hotel');
    await expect(dialog.getByRole('link', { name: 'Abrir reserva' })).toHaveAttribute('href', '/admin/ventas/fixture-r1');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(search).toHaveValue('DEMO-1001');
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await sections.getByRole('button', { name: 'Pagos a proveedores', exact: true }).click();
  await page.getByRole('button', { name: 'Pagos realizados', exact: true }).click();
  await search.fill('DEMO-1001');
  await page.getByRole('button', { name: 'Ver detalle del movimiento de Navegaciones del Sur' }).click();
  await dialog.getByRole('button', { name: 'Ir al movimiento seleccionado' }).click();
  const selected = dialog.locator('[aria-current="true"]');
  await expect(selected).toBeFocused();
  await expect(selected).toContainText('Movimiento seleccionado');
  await expect(selected).toContainText('demo@example.test');
  await expect(selected.getByRole('link', { name: 'Ver comprobante' })).toHaveAttribute('href', 'https://example.test/comprobante.pdf');
  await expect(dialog.getByRole('button', { name: 'Cerrar' })).toBeInViewport();
  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await expect(dialog).toBeHidden();
  await expect(search).toHaveValue('DEMO-1001');
});

test('liquidation calculates commission from registered costs and explains missing costs', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Liquidaciones BAFT', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista' });
  const rows = page.getByRole('table').locator('tbody tr');
  await search.fill('DEMO-1001');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole('cell').nth(6)).toContainText('96.000,00');
  await expect(rows.last().getByRole('cell').nth(6)).toHaveText('—');

  await search.fill('DEMO-1031 costo de proveedor cargado');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole('cell').nth(6)).toHaveText('Sin costo de proveedor cargado');
});

test('payment lists search live and liquidation keeps matching reservations together', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=finance');
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista', exact: true });
  const rows = page.getByRole('table').locator('tbody tr');
  for (const { view, pending, history, code } of [
    { view: 'Pagos a proveedores', pending: 'NAVEGACIONES demo-1000', history: 'Pagos realizados', code: 'DEMO-1001 1000,00' },
    { view: 'Pagos a hoteles', pending: 'LAGO demo-1000', history: 'Pagos realizados', code: 'DEMO-1002 500' },
    { view: 'Pagos de hoteles a BAFT', pending: 'AUSTRAL demo-1000', history: 'Pagos recibidos', code: 'DEMO-1000 5.000,00' },
  ]) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await search.fill(pending);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('DEMO-1000');
    await page.getByRole('button', { name: history, exact: true }).click();
    await expect(search).toBeEmpty();
    await search.fill(`MOVIMIENTO ${code}`);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Movimiento de prueba');
  }

  await page.getByRole('button', { name: 'Balance Hoteles', exact: true }).click();
  const balance = page.locator('.admin-hotel-balance-metrics').getByText('Según filtros', { exact: true }).first().locator('..').locator('strong');
  const previousBalance = await balance.textContent();
  await search.fill('DEMO-1000');
  await expect(rows).toHaveCount(1);
  await expect(balance).not.toHaveText(previousBalance ?? '');
  await page.getByRole('button', { name: 'Limpiar búsqueda' }).click();
  await expect(search).toBeFocused();
  await expect(balance).toHaveText(previousBalance ?? '');

  await page.getByRole('button', { name: 'Liquidaciones BAFT', exact: true }).click();
  await search.fill('guias WHATSAPP');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Navegaciones del Sur');
  await expect(rows.last()).toContainText('Guías de la Patagonia');
  const metrics = page.locator('.admin-baftravel-metrics');
  await expect(metrics.getByText('Cantidad', { exact: true }).first().locator('..').locator('strong')).toHaveText('1');
  await expect(page.getByText('1 reserva encontrada', { exact: true })).toBeVisible();
  const cardColors = await metrics.locator(':scope > div').evaluateAll((cards) => cards.slice(0, 4).map((card) => getComputedStyle(card).backgroundColor));
  expect(new Set(cardColors).size).toBe(4);
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel', exact: true }), 'Hotel Lago Austral');
  await expect(rows).toHaveCount(0);
  await expect(page.getByText('No hay resultados que coincidan con la búsqueda y los filtros.', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('mobile navigation is hidden until requested and the Dashboard does not overflow', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design');
  await expect(page.getByLabel('Indicadores del período')).toBeVisible();
  await expect(page.getByRole('complementary')).not.toBeVisible();
  await expect(page.locator('h1')).toHaveCSS('font-size', '24px');
  await expect(page.getByRole('button', { name: 'Aplicar', exact: true })).toHaveCSS('font-size', '14px');
  expect(await page.locator('.dash-metric > strong').first().evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(40);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_dashboard_mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Abrir menú', exact: true }).click();
  await expect(page.getByRole('complementary')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary')).not.toBeVisible();
});

test('provider directory uses the new name throughout', async ({ page }, testInfo) => {
  await page.goto('/e2e/admin-design?screen=providers');
  await expect(page.getByRole('heading', { name: 'Proveedores', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Buscar proveedores' })).toBeVisible();
  await page.getByRole('button', { name: 'Nuevo proveedor', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).not.toContainText(/prestador|contraparte/i);
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_proveedores_dialog.png'), fullPage: true });
});

test('directories, finance and advanced filters remain contained on small screens', async ({ page }) => {
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 900 });
    for (const screen of ['hotels', 'providers', 'finance', 'dashboard']) {
      await page.goto(`/e2e/admin-design?screen=${screen}`);
      await expect(page.locator('h1')).toBeVisible();
      if (screen === 'dashboard') {
        await expect(page.getByLabel('Indicadores del período')).toBeVisible();
        await page.getByRole('button', { name: 'Filtros', exact: false }).click();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
});

test('legacy referral without commission currency still loads the Dashboard', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/e2e/admin-design?legacy=referral');
  await expect(page.getByLabel('Indicadores del período')).toBeVisible();
  await expect(page.getByText('No pudimos cargar el Dashboard.', { exact: true })).toHaveCount(0);
  await expect(page.locator('.dash-data-quality')).toContainText('costos o comisiones por completar');
  await expect(page.locator('.dash-metric').filter({ hasText: 'Margen operativo' }).locator('strong')).toHaveText('—');
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_dashboard_legacy_referral.png'), fullPage: true });
});

test('unidentified currencies display an explicit warning in Dashboard and Finance', async ({ page }) => {
  for (const screen of ['dashboard', 'finance']) {
    await page.goto(`/e2e/admin-design?screen=${screen}&legacy=currencies`);
    const warning = page.getByRole('alert').filter({ hasText: 'Hay registros sin una moneda válida' });
    await expect(warning).toContainText('Los totales pueden estar incompletos');
    await expect(warning).toContainText('reservas (1), cobros o devoluciones (1)');
    if (screen === 'dashboard') await expect(page.getByLabel('Indicadores del período')).toBeVisible();
    else await expect(page.locator('.admin-finance-metrics')).toBeVisible();
  }
});

test('commission table uses Argentine dates and visible Spanish status badges', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=commissions');
  const table = page.getByRole('table', { name: 'Reservas y comisiones de vendedores' });
  await expect(table.getByRole('columnheader', { name: 'Seleccionar', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Excursión', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Estado de comisión', exact: true })).toBeVisible();
  await expect(table.getByText('15/10/2026', { exact: true })).toHaveCount(2);
  await expect(table.getByText('07/10/2026', { exact: true })).toBeVisible();
  await expect(table.getByText('19/09/2026', { exact: true })).toBeVisible();
  await expect(table.getByText('Sin fecha', { exact: true })).toHaveCount(2);
  for (const label of ['Pendiente', 'Lista para pagar', 'Pagada', 'Cancelada']) {
    const badge = table.locator('[data-slot="badge"]').filter({ hasText: label });
    await expect(badge).toBeVisible();
    await expect(badge).toHaveCSS('border-top-width', '0px');
    await expect(badge).toHaveCSS('font-size', '12px');
    expect(await badge.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  }
  await expect(table.getByText('Sin informar', { exact: true })).toHaveCount(2);
  await expect(table.getByText('Por completar', { exact: true })).toBeVisible();
  await expect(table).not.toContainText(/accrued|pending|cancelled|NaN|Invalid Date/);
  const checkbox = table.getByRole('checkbox').first();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_comisiones_fechas_estados.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('Dashboard uses a Spanish range calendar and shows dates and time consistently', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design');
  await expect(page.getByLabel('Indicadores del período')).toBeVisible();
  await expect(page.locator('input[type="date"], input[type="datetime-local"], input[type="time"]')).toHaveCount(0);
  const trigger = page.getByRole('button', { name: 'Período del Dashboard' });
  await trigger.click();
  const calendar = page.getByRole('dialog', { name: 'Elegir período' });
  await expect(calendar).toBeVisible();
  await calendar.getByRole('combobox').nth(1).selectOption('2026');
  await calendar.getByRole('combobox').nth(0).selectOption('9');
  await calendar.getByRole('button', { name: /15 de octubre de 2026/ }).click();
  await calendar.getByRole('button', { name: /20 de octubre de 2026/ }).click();
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_dashboard_datepicker.png'), fullPage: true });
  await calendar.getByRole('button', { name: 'Usar fechas', exact: true }).click();
  await expect(trigger).toHaveText('15/10/2026 — 20/10/2026');
  await page.getByRole('button', { name: 'Aplicar', exact: true }).click();
  await expect(page.locator('.dash-data-footer')).toContainText('15/10/2026 — 20/10/2026');
  await expect(page.locator('.dash-data-footer')).not.toContainText(/a\.\s*m\.|p\.\s*m\.|AM|PM/);
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(calendar).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.click();
  await expect(calendar).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('shared datepicker preserves validation, allowed dates, form values and 24-hour time', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=datepickers');
  await page.getByRole('button', { name: 'Probar formulario', exact: true }).click();
  const calendar = page.getByRole('dialog', { name: 'Elegir fecha', exact: true });
  await expect(calendar).toBeVisible();
  await expect(page.getByLabel('Valores de prueba')).toHaveText('');
  await expect(calendar.getByRole('button', { name: /12 de octubre de 2026/ })).toBeDisabled();
  await expect(calendar.getByRole('button', { name: /21 de octubre de 2026/ })).toBeDisabled();
  await calendar.getByRole('button', { name: /15 de octubre de 2026/ }).click();
  await expect(page.getByRole('button', { name: 'Fecha obligatoria', exact: true })).toHaveText('15/10/2026');
  await page.getByRole('combobox', { name: 'Horario de retiro: hora', exact: true }).selectOption('23');
  await page.getByRole('combobox', { name: 'Horario de retiro: minutos', exact: true }).selectOption('45');
  await page.getByRole('button', { name: 'Probar formulario', exact: true }).click();
  await expect(page.getByLabel('Valores de prueba')).toHaveText('2026-10-15 23:45');
  await page.getByRole('button', { name: 'Restablecer', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fecha obligatoria', exact: true })).toHaveText('DD/MM/AAAA');
});

test('datepickers open inside financial dialogs without breaking focus or optional clearing', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Registrar pago a proveedor', exact: true }).click();
  await page.getByRole('button', { name: 'Fecha del movimiento', exact: true }).click();
  const calendar = page.getByRole('dialog', { name: 'Elegir fecha', exact: true });
  await expect(calendar).toBeVisible();
  await calendar.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fecha del movimiento', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
});

test('payment tasks constrain parties and reset forms without mixing payment concepts', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Registrar pago a proveedor', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Pago a proveedor', exact: true })).toBeVisible();
  const supplier = dialog.getByRole('combobox', { name: 'Proveedor del pago', exact: true });
  await supplier.click();
  await expect(page.getByRole('listbox').getByRole('option', { name: 'Hotel Lago Austral' })).toHaveCount(0);
  await chooseCatalog(supplier, 'Navegaciones del Sur');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Reserva del movimiento', exact: true }), 'demo-1001', 'DEMO-1001');
  const amount = dialog.getByRole('spinbutton', { name: 'Importe del movimiento', exact: true });
  await expect(amount).toHaveValue('31000');
  await expect(amount).toHaveAttribute('max', '31000');
  await amount.fill('40000');
  expect(await amount.evaluate((el) => (el as HTMLInputElement).validity.rangeOverflow)).toBe(true);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('button', { name: 'Pagos realizados', exact: true }).click();
  await expect(page.locator('tbody')).toContainText('Pago a proveedor');
  await expect(page.locator('tbody')).not.toContainText('Pago a hotel');
  await page.getByRole('button', { name: 'Pagos a hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Registrar pago a hotel', exact: true }).click();
  const hotel = dialog.getByRole('combobox', { name: 'Hotel del movimiento', exact: true });
  await expect(hotel).toHaveValue('');
  await hotel.click();
  await expect(page.getByRole('listbox').getByRole('option', { name: 'Navegaciones del Sur' })).toHaveCount(0);
  await expect(amount).toHaveValue('');
  await chooseCatalog(hotel, 'hosteria', 'Hostería del Bosque');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Reserva del movimiento', exact: true }), 'demo-1002', 'DEMO-1002');
  await expect(amount).toHaveValue('2620');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('button', { name: 'Pagos de hoteles a BAFT', exact: true }).click();
  await page.getByRole('button', { name: 'Registrar recepción del hotel', exact: true }).click();
  await chooseCatalog(hotel, 'Hotel Lago Austral');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Reserva del movimiento', exact: true }), 'demo-1000', 'DEMO-1000');
  await expect(amount).toHaveValue('43000');
  await expect(dialog.getByRole('button', { name: 'Confirmar recepción', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('button', { name: 'Pagos recibidos', exact: true }).click();
  await expect(page.locator('tbody')).toContainText('Pago de hotel a BAFT');
  await expect(page.locator('tbody')).not.toContainText('Pago a proveedor');
});

test('catalog input text stays clear of both icons inside payment dialogs', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/e2e/admin-design?screen=finance');
    await page.getByRole('button', { name: 'Pagos a hoteles', exact: true }).click();
    await page.getByRole('button', { name: 'Registrar pago a hotel', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const hotel = dialog.getByRole('combobox', { name: 'Hotel del movimiento', exact: true });
    const reservation = dialog.getByRole('combobox', { name: 'Reserva del movimiento', exact: true });

    await expect(hotel).toHaveValue('');
    for (const field of [hotel, reservation]) {
      await expect(field).toHaveCSS('padding-left', '36px');
      await expect(field).toHaveCSS('padding-right', '32px');
      await expect(field).toHaveCSS('text-overflow', 'ellipsis');
    }
    await chooseCatalog(hotel, 'hosteria', 'Hostería del Bosque');
    await reservation.fill('demo-1002');
    await expect(reservation).toHaveCSS('padding-left', '36px');
    await expect(reservation).toHaveCSS('padding-right', '32px');
    const option = page.getByRole('listbox').getByRole('option', { name: /DEMO-1002.*El Chaltén/ });
    await expect(option).toBeVisible();
    await option.click();
    await expect(reservation).toHaveValue(/DEMO-1002.*El Chaltén/);
    await expect(hotel).toHaveValue('Hostería del Bosque');
  }
});

test('hotel balances lead to the matching settlement and offsets stay with the same hotel', async ({ page }, testInfo) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const balanceTab = page.getByRole('button', { name: 'Balance Hoteles', exact: true });
  const row = page.getByRole('row').filter({ hasText: 'DEMO-1003' });
  await balanceTab.click();
  await row.getByRole('button', { name: 'Ver liquidación', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Liquidaciones BAFT', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Hotel', exact: true })).toHaveValue('Hotel Lago Austral');
  await expect(page.getByRole('button', { name: 'Compensar', exact: true })).toHaveCount(0);
  await balanceTab.click();
  await row.getByRole('button', { name: 'Compensar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Compensación con hotel', exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Hotel del movimiento', exact: true })).toHaveValue('Hotel Lago Austral');
  const pairedReservation = dialog.getByRole('combobox', { name: 'Reserva a compensar', exact: true });
  await pairedReservation.fill('demo-1001');
  await expect(page.getByText('No hay coincidencias.', { exact: true })).toBeVisible();
  await pairedReservation.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Medio del movimiento', exact: true })).toHaveCount(0);
  await expect(dialog).toContainText('sin movimiento de dinero');
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_pagos_liquidacion_dialog.png'), fullPage: true });
});

test('payment receipts are files only with Spanish controls and no editable URL', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Registrar pago a proveedor', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input[type="url"]')).toHaveCount(0);
  await expect(dialog).not.toContainText(/Enlace al comprobante|Choose File|No file chosen/);
  const input = dialog.locator('input[type="file"]');
  await expect(input).toHaveCSS('display', 'none');
  await expect(dialog.getByRole('button', { name: 'Seleccionar archivo', exact: true })).toBeVisible();
  await expect(dialog.getByText('PDF, JPG o PNG · Hasta 4 MB por archivo', { exact: true })).toBeVisible();
  const atLimit = Buffer.alloc(4 * 1024 * 1024, ' ');
  atLimit.write('%PDF-1.4\nComprobante de prueba');
  await input.setInputFiles({ name: 'pago_proveedor.pdf', mimeType: 'application/pdf', buffer: atLimit });
  await expect(dialog.getByText('pago_proveedor.pdf', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Seleccionado en vista de prueba, sin subir', { exact: true })).toBeVisible();
  await readyForScreenshot(page);
  await dialog.screenshot({ path: testInfo.outputPath('admin_comprobante_sin_enlace.png') });
  await dialog.getByRole('button', { name: 'Quitar pago_proveedor.pdf', exact: true }).click();
  await expect(dialog.getByText('pago_proveedor.pdf', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
});

test('dropzone validates formats and size, supports dragging, and shows progress, errors and retry in Spanish', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=uploads');
  const alert = page.locator('.admin-file-picker').getByRole('alert');
  const input = page.locator('input[type="file"][aria-label="Comprobante de prueba"]');
  await input.setInputFiles({ name: 'programa.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('invalid') });
  await expect(alert).toContainText('formato no está permitido');
  await input.setInputFiles({ name: 'grande.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(4 * 1024 * 1024 + 1) });
  await expect(alert).toContainText('máximo de 4 MB');
  await input.setInputFiles({ name: 'vacio.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) });
  await expect(alert).toContainText('vacío');
  await expect(page.getByRole('button', { name: 'Completar prueba', exact: true })).toBeDisabled();
  const zone = page.getByRole('group', { name: 'Comprobante de prueba', exact: true });
  await zone.evaluate((element) => { const data = new DataTransfer(); data.items.add(new File(['%PDF-1.4\nPrueba'], 'arrastrado.pdf', { type: 'application/pdf' })); element.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data })); });
  await expect(page.getByText('Subiendo comprobante de prueba…', { exact: true })).toBeVisible();
  await expect(zone.getByRole('button', { name: 'Seleccionar archivo', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Completar prueba', exact: true }).click();
  await expect(page.getByText('Adjunto de prueba, sin subir a ningún servidor', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Quitar arrastrado.pdf', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Simular un error', exact: true }).check();
  await input.setInputFiles({ name: 'reintento.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nPrueba') });
  await page.getByRole('button', { name: 'Completar prueba', exact: true }).click();
  await expect(alert).toContainText('No se pudo adjuntar');
  await page.getByRole('checkbox', { name: 'Simular un error', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Reintentar', exact: true }).click();
  await page.getByRole('button', { name: 'Completar prueba', exact: true }).click();
  await expect(page.getByText('Adjunto de prueba, sin subir a ningún servidor', { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test('file selection works with a keyboard and independent image pickers on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=uploads');
  const zone = page.getByRole('group', { name: 'Comprobante de prueba', exact: true });
  await zone.getByRole('button', { name: 'Seleccionar archivo', exact: true }).focus();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'comprobante_con_un_nombre_largo_para_comprobar_que_no_desborda.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nPrueba') });
  await page.getByRole('button', { name: 'Completar prueba', exact: true }).click();
  await expect(page.getByText('Adjunto de prueba, sin subir a ningún servidor', { exact: true })).toBeVisible();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlPAAAAAASUVORK5CYII=', 'base64');
  await page.locator('input[type="file"][aria-label="Seleccionar imágenes de tarjeta"]').setInputFiles({ name: 'tarjeta.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByAltText('Imagen 1', { exact: true })).toBeVisible();
  await expect(page.getByAltText('Imagen de portada', { exact: true })).toHaveCount(0);
  await page.locator('input[type="file"][aria-label="Seleccionar imagen de portada"]').setInputFiles({ name: 'portada.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByAltText('Imagen de portada', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('body')).not.toContainText(/Choose File|No file chosen/);
});

test('seller hotel search filters active hotels and commits only catalog choices on desktop and mobile', async ({ page }, testInfo) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/e2e/admin-design?screen=manual-reservation');
    await page.getByRole('button', { name: 'Hotel', exact: true }).first().click();
    const select = page.getByRole('combobox', { name: 'Hotel que realizó la venta', exact: true });
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue('');
    await expect(select).toHaveAttribute('required', '');
    const list = page.getByRole('listbox', { name: 'Hotel que realizó la venta' });
    await select.click();
    await expect(list.getByRole('option')).toHaveCount(11);
    await expect(list.getByRole('option', { name: 'Hotel inactivo de prueba' })).toHaveCount(0);
    await expect(list.getByRole('option', { name: 'Proveedor de prueba' })).toHaveCount(0);
    await select.fill('no existe');
    await expect(page.getByText('No hay coincidencias.', { exact: true })).toBeVisible();
    await select.press('Enter');
    expect(await select.evaluate((el) => (el as HTMLInputElement).checkValidity())).toBe(false);
    await select.fill('pruéba 9');
    await expect(list.getByRole('option')).toHaveCount(1);
    if (width === 1440) await select.press('Enter');
    else await list.getByRole('option').click();
    await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('cash');
    await select.focus();
    await expect(select).toBeFocused();
    await expect(select).toHaveValue('Hotel de prueba 9');
    await select.fill('Patagonia');
    await select.press('Escape');
    await expect(select).toHaveValue('Hotel de prueba 9');
    await expect(page.getByRole('complementary', { name: 'Resumen de venta y retiro' })).toContainText('Hotel de prueba 9');
    await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
    const output = page.getByLabel('Datos de reserva de prueba');
    await expect(output).toContainText('"sellerHotelId":"extra-8"');
    await expect(output).toContainText('"pickupHotelId":""');
    await expect(output).toContainText('"pickupAddress":""');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width === 1440) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await readyForScreenshot(page);
      await page.locator('#reservation-pickup').screenshot({ path: testInfo.outputPath('hotel_vendedor_selector_datos_de_prueba.png') });
    }
  }
});

test('hotel seller and pickup are independent without recording a collection or changing the sales channel', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/e2e/admin-design?screen=manual-reservation');
  const channel = page.getByRole('combobox', { name: 'Canal de venta', exact: true });
  await expect(channel.locator('option')).toHaveText(['Front', 'Web', 'WhatsApp', 'Amigo', 'Liberado']);
  await channel.selectOption('whatsapp');
  await page.getByRole('button', { name: 'Hotel', exact: true }).first().click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel que realizó la venta', exact: true }), 'Hotel Lago Austral');
  await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('transfer');
  await expect(channel).toHaveValue('whatsapp');
  await expect(page.getByRole('button', { name: 'En ese mismo hotel', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Otro', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true })).toHaveCount(0);
  const summary = page.getByRole('complementary', { name: 'Resumen de venta y retiro' });
  await expect(summary).toContainText('Hotel Lago Austral');
  await expect(page.getByRole('button', { name: 'Todavía no', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Medio de cobro', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sí, registrar cobro', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  const output = page.getByLabel('Datos de reserva de prueba');
  await expect(output).toContainText('"sellerHotelId":"hotel-0"');
  await expect(output).toContainText('"pickupHotelId":""');
  await expect(output).not.toContainText('"initialPayment"');
  await expect(output).toContainText('"channel":"whatsapp"');
  await page.getByRole('button', { name: 'Hotel', exact: true }).last().click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true }), 'Patagonia Suites');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_reserva_hotel_flujo.png'), fullPage: true });
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(output).toContainText('"sellerHotelId":"hotel-0"');
  await expect(output).toContainText('"pickupHotelId":"hotel-1"');
  await page.getByRole('button', { name: 'BAFT', exact: true }).first().click();
  await expect(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true })).toHaveValue('Patagonia Suites');
  await expect(page.getByRole('button', { name: 'Todavía no', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'En ese mismo hotel', exact: true })).toHaveCount(0);
  await expect(channel).toHaveValue('whatsapp');
});

test('manual reservation operations preserve optional details and mobile layout without recording collections', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=manual-reservation');
  await page.getByRole('combobox', { name: 'Canal de venta', exact: true }).selectOption('released');
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(page.getByLabel('Datos de reserva de prueba')).not.toContainText('"initialPayment"');
  await expect(page.getByLabel('Datos de reserva de prueba')).toContainText('"channel":"released"');
  await expect(page.getByRole('combobox', { name: 'Horario de retiro: hora', exact: true })).toBeVisible();
  await expect(page.getByText('Detalles opcionales:', { exact: false })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Horario de retiro: hora', exact: true }).selectOption('07');
  await page.getByRole('combobox', { name: 'Horario de retiro: minutos', exact: true }).selectOption('30');
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(page.getByLabel('Datos de reserva de prueba')).toContainText('"pickupTime":"07:30"');
  await expect(page.getByLabel('Datos de reserva de prueba')).toContainText('"automaticEmails":true');
  await expect(page.getByText('Servicio realizado', { exact: false })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('manual hotel pickup requires an independent selection and changing the seller never assigns it', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=manual-reservation');
  await page.getByRole('button', { name: 'Hotel', exact: true }).first().click();
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(page.getByLabel('Datos de reserva de prueba')).toHaveText('');
  await expect(page.getByRole('alert').filter({ hasText: 'Seleccioná el hotel vendedor' })).toBeVisible();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel que realizó la venta', exact: true }), 'Hotel Lago Austral');
  await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('cash');
  await expect(page.getByRole('textbox', { name: 'Buscar hotel vendedor', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(page.getByLabel('Datos de reserva de prueba')).toContainText('"sellerHotelId":"hotel-0"');
  const before = await page.getByLabel('Datos de reserva de prueba').textContent();
  await page.getByRole('button', { name: 'Hotel', exact: true }).last().click();
  await expect(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Seleccioná el hotel de retiro' })).toBeVisible();
  await expect(page.getByLabel('Datos de reserva de prueba')).toHaveText(before || '');
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel que realizó la venta', exact: true }), 'Patagonia Suites');
  await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('cash');
  await expect(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true })).toHaveValue('');
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel de retiro', exact: true }), 'Hotel Lago Austral');
  await expect(page.getByRole('combobox', { name: 'Medio de cobro', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
  await expect(page.getByLabel('Datos de reserva de prueba')).toContainText('"sellerHotelId":"hotel-1"');
  await expect(page.getByLabel('Datos de reserva de prueba')).toContainText('"pickupHotelId":"hotel-0"');
  await expect(page.getByLabel('Datos de reserva de prueba')).not.toContainText('"initialPayment"');
});

test('seller changes preserve a custom pickup address and time, and a hotel pickup can explicitly match the seller', async ({ page }, testInfo) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/e2e/admin-design?screen=manual-reservation');
    await page.getByRole('textbox', { name: 'Punto de encuentro', exact: false }).fill('Terminal de ómnibus');
    await page.getByRole('combobox', { name: 'Horario de retiro: hora', exact: true }).selectOption('09');
    await page.getByRole('combobox', { name: 'Horario de retiro: minutos', exact: true }).selectOption('15');
    await page.getByRole('button', { name: 'Hotel', exact: true }).first().click();
    const seller = page.getByRole('combobox', { name: 'Hotel que realizó la venta', exact: true });
    await chooseCatalog(seller, 'Hotel Lago Austral');
    await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('transfer');
    await chooseCatalog(seller, 'Patagonia Suites');
    await expect(page.getByRole('textbox', { name: 'Punto de encuentro', exact: false })).toHaveValue('Terminal de ómnibus');
    await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
    const output = page.getByLabel('Datos de reserva de prueba');
    await expect(output).toContainText('"pickupAddress":"Terminal de ómnibus"');
    await expect(output).toContainText('"pickupTime":"09:15"');
    await expect(output).toContainText('"pickupHotelId":""');
    await page.getByRole('button', { name: 'BAFT', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Punto de encuentro', exact: false })).toHaveValue('Terminal de ómnibus');
    await page.getByRole('button', { name: 'Hotel', exact: true }).last().click();
    const pickup = page.getByRole('combobox', { name: 'Hotel de retiro', exact: true });
    await chooseCatalog(pickup, 'Hotel Lago Austral');
    await page.getByRole('button', { name: 'Hotel', exact: true }).first().click();
    await chooseCatalog(seller, 'Patagonia Suites');
    await expect(pickup).toHaveValue('Hotel Lago Austral');
    if (width === 1440) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await readyForScreenshot(page);
      await page.locator('#reservation-pickup').screenshot({ path: testInfo.outputPath('hotel_vendedor_y_retiro_independientes.png') });
    }
    await chooseCatalog(seller, 'Hotel Lago Austral');
    await page.getByRole('combobox', { name: 'Medio de pago de la reserva', exact: true }).selectOption('transfer');
    await page.getByRole('button', { name: 'Hotel', exact: true }).last().click();
    await expect(pickup).toHaveValue('Hotel Lago Austral');
    await page.getByRole('button', { name: 'Probar reserva sin guardar', exact: true }).click();
    await expect(output).toContainText('"sellerHotelId":"hotel-0"');
    await expect(output).toContainText('"pickupHotelId":"hotel-0"');
    await expect(output).toContainText('"pickupTime":"09:15"');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
