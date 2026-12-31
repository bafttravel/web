import { test, expect, type Locator } from '@playwright/test';
import { jsPDF } from 'jspdf';
import ExcelJS from 'exceljs';
import type { EmailQueueJob } from '../lib/admin/email-queue';
import type { ReservationCommunication } from '../lib/admin/reservation-communication';
import { voucherFixture } from '../app/e2e/admin-design/voucher-fixture';

test('Ventas: listado operativo, filtros combinados, selección y exportación', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 980 });
  await page.goto('/e2e/admin-design?screen=sales');
  const table = page.getByRole('table', { name: 'Listado de ventas' });
  const rows = table.locator('tr[data-sale]');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('María de Prueba');
  await expect(table.getByRole('columnheader').first()).toHaveAttribute('aria-sort', 'descending');
  await expect(table).not.toContainText(/ARS|USD|BRL|EUR|\$/);
  await expect(page.getByRole('article', { name: 'Reservas' })).toHaveText('Reservas3');
  await expect(page.getByRole('article', { name: 'Pasajeros' })).toHaveText('Pasajeros6');
  await expect(page.getByRole('article', { name: 'Total vendido' })).toContainText(/ARS.*USD/);
  await rows.first().getByRole('button', { name: /Ver desglose/ }).click();
  const detail = table.getByRole('region', { name: 'Retiro y logística' });
  await expect(detail).toContainText('Avenida del Lago 100');
  await expect(detail).toContainText('Esperar en recepción');
  await expect(table.getByRole('region', { name: 'Información comercial' })).toContainText('Hotel Lago Austral');
  await expect(table).toContainText('Navegación (por pasajero) × 2');
  await expect(table).not.toContainText(/LEGACY-ROOM|ARS|USD|\$/);
  await rows.first().getByRole('button', { name: /Más acciones/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Editar operación' })).toHaveAttribute('href', '/admin/ventas/venta-0#editar-operacion');
  await page.getByRole('menuitem', { name: 'Cancelar reserva' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('000106');
  await page.getByRole('button', { name: 'Volver', exact: true }).click();
  await table.getByLabel('Seleccionar reservas filtradas').check();
  await expect(page.getByText('3 reservas seleccionadas')).toBeVisible();
  await expect(rows.last().getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Eliminar selección' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Auditoría');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Más filtros' }).click();
  await page.getByRole('combobox', { name: 'Hotel de retiro' }).click();
  await page.getByRole('option', { name: 'Hostería de Prueba' }).click();
  await page.getByRole('combobox', { name: 'Moneda' }).selectOption('USD');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('BAFT · venta directa');
  await expect(page.getByRole('article', { name: 'Total vendido' })).not.toContainText('ARS');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar a Excel' }).click();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await (await download).path());
  const sheet = workbook.getWorksheet('Ventas')!;
  expect(sheet.rowCount).toBe(2);
  expect(sheet.getCell('C2').value).toBe('000107');
  expect(sheet.getCell('J2').value).toBe('BAFT · venta directa');
  await page.getByRole('button', { name: 'Limpiar filtros' }).click();
  await page.getByRole('searchbox').fill('#109');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Realizada');
  await page.getByRole('button', { name: 'Limpiar búsqueda' }).click();
  await page.getByRole('button', { name: /Canceladas/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('article', { name: 'Total vendido' })).toContainText('—');
});

test('Ventas: carga continua, búsqueda y selección incluyen reservas fuera de pantalla', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=sales&legacy=large-batch');
  await expect(page.getByRole('article', { name: 'Reservas' })).toHaveText('Reservas125');
  await page.getByLabel('Seleccionar reservas filtradas').check();
  await expect(page.getByText('125 reservas seleccionadas')).toBeVisible();
  await page.getByText('Titular 59', { exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByLabel('Seleccionar reserva L-60', { exact: true })).toBeChecked();
  await page.getByRole('searchbox').fill('#L-124');
  await expect(page.locator('tr[data-sale]')).toHaveCount(1);
  await expect(page.getByLabel('Seleccionar reserva L-124')).not.toBeChecked();
});

test('Ventas: el atajo de edición abre Operación en modo editable', async ({ page }) => {
  await page.route('**/api/admin/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/fixture-voucher')) return route.fulfill({ json: { reservation: voucherFixture, payments: [], serviceDueAt: null, statusLink: null } });
    if (pathname.endsWith('/emails')) return route.fulfill({ json: { rows: [], sendingAvailable: false } });
    if (pathname.endsWith('/reservation-operations')) return route.fulfill({ json: { providers: [], sellerHotelIds: null } });
    return route.fulfill({ json: { reservations: [] } });
  });
  await page.goto('/e2e/admin-design?screen=detail#editar-operacion');
  await expect(page.getByRole('tab', { name: 'Operación' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Guardar', exact: true })).toBeVisible();
  await expect(page.locator('.rd-operations')).toContainText('Operación y retiro');
});

test('Ventas: tabla y desglose adaptables de escritorio a celular', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.goto('/e2e/admin-design?screen=sales');
  await page.getByRole('button', { name: 'Ver desglose de 000106' }).click();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 1280, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 980 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath(`ventas-${width}.png`), fullPage: true, animations: 'disabled' });
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.sales-table, .sales-row td, .sales-tabs button, .sales-breakdown section, .sales-status-trigger')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth]));
    expect.soft(overflow, `desborde a ${width}px`).toEqual([]);
  }
  await page.getByRole('button', { name: 'Ocultar desglose de 000106' }).click();
  await page.getByRole('button', { name: 'Más filtros' }).click();
  await page.getByLabel('Nombre del adicional').fill('navegacion');
  await expect(page.locator('tr[data-sale]')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('detalle de venta: navegación, cambios persistentes y conciliación sin duplicados', async ({page}, info) => {
  let reads = 0;
  let writes = 0;
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  const date = '2026-12-14T23:52:00Z';
  const reservation = {...voucherFixture, createdAt:date, customerCountry:'Argentina', customerComments:'Traslado coordinado.',
    operations:{...voucherFixture.operations!,pickupAddress:'',pickupTime:'08:00',providers:[{name:'Guía local'}]}};
  const payments = [{id:'test',source:'manual',status:'paid',method:'cash',amount:reservation.amountTotal,currency:'ARS',createdAt:date,recordedBy:'Administrador'}];
  await page.route('**/api/admin/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/fixture-voucher')) {
      reads++;
      return route.fulfill({json:{reservation,payments,serviceDueAt:null,statusLink:'/r#fixture'}});
    }
    if (url.pathname.endsWith('/history')) return route.fulfill({json:{reservations:[{...reservation,id:'other'}]}});
    if (url.pathname.endsWith('/emails')) return route.fulfill({json:{checkedAt:date,sendingAvailable:true,rows:['confirmation','voucher','internal'].map(kind => ({
      kind,job:{id:kind,status:'pending',to:'demo@example.test',createdAt:date,nextAttemptAt:kind === 'voucher' ? '2027-01-14T11:00:00Z' : date},
    }))}});
    if (url.pathname.endsWith('/reservation-operations') && route.request().method() === 'PATCH') {
      writes++;
      const body = route.request().postDataJSON();
      expect(body.operations.pickupTime).toBe('08:30');
      reservation.operations.pickupTime = body.operations.pickupTime;
      return route.fulfill({json:{operations:reservation.operations}});
    }
    return route.fulfill({json:{}});
  });
  await page.setViewportSize({width:1672,height:941});
  await page.goto('/e2e/admin-design?screen=detail');
  await expect(page.locator('.rd-timeline')).toContainText('En cola');
  const shot = async (name:string) => {
    await page.mouse.move(0,0);
    await page.evaluate(() => window.scrollTo(0,0));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({path:info.outputPath(name+'.png'),animations:'disabled',fullPage:true});
  };
  const tab = (name:string) => page.getByRole('tab',{name}).click();
  await shot('01-resumen');
  for (const [index, name] of ['Pasajeros','Operación','Pagos','Comunicaciones','Historial'].entries()) {
    await tab(name);
    await shot(`${index+2}-${name}`);
    if (name === 'Pagos') {
      await page.getByRole('button',{name:'Gestionar'}).click();
      await expect(page.getByText('Comprobantes de la reserva')).toBeVisible();
      await shot('05-documentos');
    }
  }
  expect(reads).toBe(1);
  await tab('Resumen');
  await page.getByRole('button',{name:'Editar reserva'}).click();
  await page.getByLabel('Horario: minutos').selectOption('30');
  await tab('Pasajeros');
  await tab('Resumen');
  await expect(page.getByText('08:00 → 08:30')).toBeVisible();
  await shot('08-edicion');
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  await expect(page.getByRole('button',{name:'Editar reserva'})).toBeVisible();
  expect(writes).toBe(1);
  expect(reads).toBe(2);
  await expect(page.locator('.rd-facts').first()).toContainText('08:30');
  for (const [width,height] of [[1920,1080],[1440,900],[1366,768],[1024,768],[390,844]]) {
    await page.setViewportSize({width,height});
    for (const name of ['Resumen','Pasajeros','Operación','Pagos','Comunicaciones','Historial']) {
      await tab(name);
      expect(await page.evaluate(() => document.documentElement.scrollWidth),name).toBeLessThanOrEqual(width);
      if(name === 'Resumen') await shot(`resumen-${width}`);
    }
  }
  expect(errors).toEqual([]);
});

test('detalle de venta: corrección manual y pago conservan borradores y esperan al servidor', async ({page}) => {
  let payments = [{id:'manual',source:'manual',status:'paid',method:'cash',amount:500000,currency:'ARS',createdAt:'2026-05-01T12:00:00Z'}];
  let received = 0;
  await page.route('**/api/admin/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/fixture-voucher')) return route.fulfill({json:{reservation:voucherFixture,payments,statusLink:null,serviceDueAt:null}});
    if (url.pathname.endsWith('/reservas') && route.request().method() === 'PATCH') {
      received++;
      const body = route.request().postDataJSON();
      expect(body.reservationId).toBe(voucherFixture.id);
      if (received === 1) {
        expect(body.correctPaymentEvent).toMatchObject({paymentId:'manual',amount:600000,reason:'Importe rectificado'});
        payments=[{...payments[0],status:'voided'},{...payments[0],id:'revised',amount:600000}];
      } else {
        expect(body.addPaymentEvent).toMatchObject({amount:120050,method:'transfer',currency:'ARS'});
        payments.push({...payments[0],id:'new',method:'transfer',status:'paid',amount:120050});
      }
      return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{rows:[],reservations:[],sendingAvailable:false}});
  });
  await page.goto('/e2e/admin-design?screen=detail');
  await page.getByRole('tab',{name:'Resumen'}).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('tab',{name:'Historial'})).toHaveAttribute('aria-selected','true');
  const tab = (name:string) => page.getByRole('tab',{name}).click();
  await tab('Pagos');
  await page.getByRole('button',{name:'Acciones de movimiento Pago'}).click();
  await page.getByRole('menuitem',{name:'Corregir movimiento'}).click();
  const amount = page.getByRole('dialog').getByLabel('Monto');
  await amount.fill('6000');
  await page.getByLabel('Motivo de la corrección').fill('Importe rectificado');
  await page.keyboard.press('Escape');
  await tab('Resumen');
  await tab('Pagos');
  await page.getByRole('button',{name:'Continuar movimiento'}).click();
  await expect(amount).toHaveValue('6000');
  await page.getByRole('button',{name:'Revisar cambios'}).click();
  expect(received).toBe(0);
  const save = page.getByRole('button',{name:'Guardar',exact:true});
  await save.click();
  await expect(page.locator('.rd-ledger')).toContainText('Anulado');
  await page.getByRole('button',{name:'Agregar movimiento'}).click();
  await amount.fill('1200,50');
  await page.getByRole('button',{name:'Revisar cambios'}).click();
  await save.click();
  await expect(page.locator('.rd-ledger')).toContainText('1.200,50');
  await expect(page.locator('.rd-hero .rd-money')).toContainText('7.200,50');
  expect(received).toBe(2);
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Detalles y acciones'}).click();
  await page.getByRole('button',{name:'Gestionar'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Comprobantes de la reserva'})).toBeVisible();
});

async function chooseCatalog(input: Locator, query: string, option = query) {
  await input.fill(query);
  await input.page().getByRole('listbox').getByRole('option', { name: option }).click();
}

test('detalle de venta: viaje con revisión, comprobantes, descarte y cancelación confirmada', async ({page}) => {
  const reservation = {...voucherFixture, attachments:[] as {id:string;name:string;url:string;type:string}[]};
  const changes:string[] = [];
  await page.route('**/api/admin/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/fixture-voucher')) return route.fulfill({json:{reservation,payments:[],statusLink:null,serviceDueAt:null}});
    if (url.pathname.endsWith('/adjuntos')) {
      changes.push('adjunto');
      reservation.attachments.push({id:'doc',name:'comprobante.png',url:'',type:'image/png'});
      return route.fulfill({json:{ok:true}});
    }
    if (url.pathname.endsWith('/reservas') && route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      expect(body.reservationId).toBe(reservation.id);
      if (body.itinerary) {
        expect(body.itinerary.adults).toBe(3);
        if (body.itinerary.preview) {
          changes.push('revisión');
          return route.fulfill({json:{itinerary:{revision:'original',currency:'ARS',defaultSeats:[],beforeTotal:20000000,total:30000000,beforeBalance:20000000,balance:30000000}}});
        }
        expect(body.itinerary.revision).toBe('original');
        reservation.people = 3;
        reservation.peopleAdults = 3;
        reservation.amountTotal = 30000000;
        changes.push('viaje');
      } else if (body.removeAttachments) {
        expect(body.removeAttachments).toEqual([{id:'doc'}]);
        reservation.attachments=[];
        changes.push('eliminar');
      } else {
        expect(body.status).toBe('cancelled');
        reservation.status='cancelled';
        changes.push('cancelación');
      }
      return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{rows:[],reservations:[],sendingAvailable:false}});
  });
  await page.goto('/e2e/admin-design?screen=detail');
  const tab = (name:string) => page.getByRole('tab',{name}).click();
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await button('Editar reserva').click();
  await page.locator('.rd-editor').getByText('2 personas').click();
  await page.getByLabel('Adultos').fill('3');
  await button('Revisar cambios').click();
  await expect(button('Guardar cambios del viaje')).toBeVisible();
  expect(changes).toEqual(['revisión']);
  await button('Guardar cambios del viaje').click();
  await expect(page.locator('.rd-meta')).toContainText('3 pasajeros');
  await tab('Pasajeros');
  await button('Editar reserva').click();
  await page.getByLabel('Nombre y apellido').fill('Otro titular');
  await button('Cancelar').click();
  await button('Descartar').click();
  await expect(page.locator('.rd-person')).toContainText(reservation.customerName);
  await tab('Pagos');
  await button('Gestionar').click();
  await page.locator('.admin-file-picker input[type=file]').setInputFiles({
    name:'comprobante.png', mimeType:'image/png', buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlPAAAAAASUVORK5CYII=','base64')
  });
  await button('Quitar comprobante.png').click();
  await button('Eliminar').click();
  await expect(page.getByText('Sin archivos.')).toBeVisible();
  await tab('Historial');
  await button('Marcar como cancelada').click();
  await button('Cancelar venta').click();
  expect(changes).toEqual(['revisión','viaje','adjunto','eliminar']);
  await button('Guardar').click();
  await expect(page.locator('.rd-badges')).toContainText('Cancelada');
  expect(changes.at(-1)).toBe('cancelación');
});

test('reservation operations preview replacement and use current supplier rates automatically', async ({ page }) => {
  await page.route('**/api/admin/reservation-operations?*', (route) => {
    expect(route.request().headers().authorization).toBe('Bearer test-only');
    return route.fulfill({ json: { sellerHotelIds: null, providers: [
      { id: 'fixture-guide', name: 'Guía local', rule: { type: 'per_person', value: 5250.25, currency: 'ARS' } },
      { id: 'fixture-other-guide', name: 'Guía del sur', rule: { type: 'per_booking', value: 16000, currency: 'ARS' } },
    ] } });
  });
  await page.goto('/e2e/admin-design?screen=voucher');
  await page.getByRole('button', { name: 'Editar operación', exact: true }).click();
  const field = page.getByRole('combobox', { name: 'Proveedor de la excursión' });
  await chooseCatalog(field, 'Guía del sur');
  const replacement = page.getByRole('group', { name: 'Tarifa · Guía del sur' });
  await expect(replacement).toContainText('16.000');
  await expect(replacement).toContainText('8.000');
  await page.getByRole('button', { name: 'Conservar la asignación actual' }).click();
  const assigned = page.getByRole('group', { name: 'Tarifa · Guía local' });
  await expect(assigned).toContainText('Comisión vigente:');
  await expect(assigned).toContainText('Costo del proveedor:');
  await expect(assigned.getByRole('button')).toHaveCount(0);
  await page.getByLabel('Estado de prueba').selectOption({ label: 'Realizada' });
  await expect(field).toBeDisabled();
  await expect(assigned).toContainText('Comisión vigente:');
  await page.getByLabel('Estado de prueba').selectOption({ label: 'Cancelada' });
  await expect(assigned.getByRole('button', { name: 'Editar tarifa para esta reserva' })).toHaveCount(0);
});

test('editing an existing reservation updates the seller list and keeps pickup independent', async ({ page }) => {
  let sellerHotelIds = ['fixture-seller-a'];
  const counterparties = [
    { id: 'fixture-hotel', kind: 'hotel', active: true, name: 'Hostería de Prueba', address: 'Avenida del Lago 100' },
    { id: 'fixture-seller-a', kind: 'hotel', active: true, name: 'Hotel Austral' },
    { id: 'fixture-seller-b', kind: 'hotel', active: true, name: 'Hotel Patagonia' },
  ];
  await page.route('**/api/admin/counterparties', (route) => route.fulfill({ json: { counterparties } }));
  await page.route('**/api/admin/reservation-operations?*', (route) => route.fulfill({ json: { providers: [], sellerHotelIds } }));
  await page.goto('/e2e/admin-design?screen=voucher');
  await page.getByRole('button', { name: 'Editar operación', exact: true }).click();
  const seller = page.getByRole('combobox', { name: 'Hotel que realizó la venta' });
  const pickup = page.getByRole('combobox', { name: 'Hotel de retiro' });
  await page.getByRole('group', { name: '¿Quién realizó la venta?' }).getByRole('button', { name: 'Hotel', exact: true }).click();
  await expect(pickup).toHaveValue('Hostería de Prueba');
  await expect(seller).toBeEnabled();
  await seller.click();
  await expect(page.getByRole('listbox', { name: 'Hotel que realizó la venta' }).getByRole('option')).toHaveText(['Hotel Austral']);
  await chooseCatalog(seller, 'Hotel Austral');
  sellerHotelIds = ['fixture-seller-b'];
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('El hotel elegido ya no está disponible para esta excursión.')).toBeVisible();
  await chooseCatalog(seller, 'Hotel Patagonia');
  await expect(seller).toHaveValue('Hotel Patagonia');
  await expect(pickup).toHaveValue('Hostería de Prueba');
  await expect(page.getByText('Avenida del Lago 100', { exact: true })).toBeVisible();
});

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
  expect(whatsappMessage).toContain('¡Hola, María de Prueba x 2!');
  expect(whatsappMessage).toContain('Medio de pago: Transferencia');
  expect(whatsappMessage).toContain('Seguinos en nuestras redes sociales: @baftravel');
  expect(whatsappMessage).not.toContain('Mercado Pago');
  expect(whatsappMessage).toMatch(/Te confirmamos tu excursión(?: para mañana)?: Discovery C\/T\./);
  expect(whatsappMessage).toContain('Horario de encuentro: 07:30\nPunto de encuentro: Hostería de Prueba — Avenida del Lago 100');
  expect(whatsappMessage).toContain('Estado del pago: Saldo pendiente');
  expect(whatsappMessage).toMatch(/BAFT STAFF$/);
  expect(whatsappMessage).not.toMatch(/Habitación|LEGACY-ROOM-SECRET|Horario de salida|Adicionales incluidos|Butacas|Detalle del importe|https?:\/\//);
  await page.getByLabel('Estado de prueba').selectOption({ label: 'Confirmada' });
  await page.getByRole('button', { name: 'Abrir chat de WhatsApp', exact: true }).click();
  const confirmed = await page.evaluate(() => document.documentElement.dataset.sharedVoucherUrl || '');
  expect(new URL(confirmed).searchParams.get('text')).toContain('Estado del pago: Pago completado');
  const mail = page.frameLocator('iframe[title="Email de recordatorio con datos de prueba"]');
  await expect(mail.getByRole('heading', { name: 'Voucher de tu excursión' })).toBeVisible();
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
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [], sellerHotelIds: null } }));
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
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [], sellerHotelIds: null, excursions: [], entries: [] } }));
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

test('Adicionales: cambiar proveedor en la reserva recalcula el mismo traslado y permite tarifa habitual', async ({ page }) => {
  await page.route('**/api/admin/**', route => route.fulfill({ json: { vendors: [], counterparties: [] } }));
  const providers = ['Guías', 'Navegaciones', 'Patagonia'].map(name => ({
    id: name, name, rule: { type: 'percent', value: 20, currency: 'ARS' },
  }));
  await page.route('**/api/admin/reservation-operations?*', route => route.fulfill({ json: {
    sellerHotelIds: null, providers, addonProviders: providers.slice(0, 2).map(({ id, name }, index) =>
      ({ addonId: 'transfer', providerId: id, name, percent: index ? 70 : 90 })),
  } }));
  await page.goto('/e2e/admin-design?screen=reservation-form');
  await page.getByRole('checkbox', { name: /Traslado a la excursión/ }).check();
  const provider = page.getByRole('combobox', { name: 'Proveedor de la excursión', exact: true });
  const summary = page.getByRole('complementary', { name: 'Resumen de la reserva' });
  await chooseCatalog(provider, 'Guías');
  await expect(summary).toContainText('Costo del proveedor: $388.000');
  await chooseCatalog(provider, 'Navegaciones');
  await expect(summary).toContainText('Costo del proveedor: $372.000');
  await chooseCatalog(provider, 'Patagonia');
  await expect(summary).toContainText('Costo del proveedor: $380.000');
  await expect(summary).toContainText('BAFT retiene: $95.000');
});

const externalServices = {
  entries: [{ packageId: 'fixture-internal', packageTitle: 'Excursión interna', addon: { id: 'transfer', title: 'Traslado a la excursión', price: 80000 } }],
  providers: [{ id: 'bus', name: 'Transporte Austral', active: true }, { id: 'taxi', name: 'Remises del Lago', active: true }],
  excursions: [{ id: 'fixture-internal', addonProviders: [
    { addonId: 'transfer', providerId: 'bus', independent: true, percent: 80 },
    { addonId: 'transfer', providerId: 'taxi', independent: true, percent: 70 },
  ] }],
};

const airportService = { id: 'airport', title: 'Traslado aeropuerto', price: 100000, scope: 'per_booking',
  active: true, favorite: true, currency: 'ARS', version: 1, providers: [{ providerId: 'bus', percent: 80 }] };

test('Adicionales: papelera desde la lista, selección filtrada completa y acciones masivas', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 950 });
  const requests: Array<{ action: string; targets: { id: string }[] }> = [];
  let globals = Array.from({ length: 31 }, (_, i) => ({ ...airportService, id: `lago-${i}`, title: `Lago ${i + 1}` }));
  await page.route('**/api/admin/reservation-addons*', route => {
    if (route.request().url().includes('history=1')) return route.fulfill({ json: { manual: [], uses: { 'global:lago-0': 2 } } });
    if (route.request().method() === 'PATCH') {
      expect(route.request().headers().authorization).toBe('Bearer preview-test-token');
      const data = route.request().postDataJSON();
      requests.push(data);
      globals = data.action === 'trash' ? [] : globals.map(t => ({ ...t, active: data.action === 'activate', version: t.version + 1 }));
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { ...externalServices, globals } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Eliminar Lago 1', exact: true }).click();
  await expect(dialog).toContainText('Usos en reservas: 2');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  expect(requests).toHaveLength(0);
  await page.getByLabel('Seleccionar Lago 1', { exact: true }).check();
  await page.getByRole('searchbox', { name: 'Buscar adicionales' }).fill('Lago');
  const all = page.getByLabel('Seleccionar todos los resultados');
  await expect(all).not.toBeChecked();
  // The unrelated local provider is also called “Remises del Lago”.
  await page.getByRole('button', { name: /Globales/ }).click();
  await expect(page.getByRole('article')).toHaveCount(30);
  await all.check();
  await expect(page.getByText('31 de 31 seleccionados')).toBeVisible();
  await page.screenshot({ path: info.outputPath('adicionales_seleccion.png') });
  for (const verb of ['Desactivar', 'Activar', 'Eliminar']) {
    await all.check();
    await page.getByRole('button', { name: verb, exact: true }).click();
    await dialog.getByRole('button', { name: verb === 'Eliminar' ? 'Mover a la papelera' : verb, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    if (verb !== 'Eliminar') await expect(page.getByRole('button', { name: `${verb === 'Desactivar' ? 'Activar' : 'Desactivar'} Lago 1`, exact: true })).toBeVisible();
  }
  await expect(page.getByText('Sin coincidencias')).toBeVisible();
  expect(requests.map(r => r.action)).toEqual(['deactivate', 'activate', 'trash']);
  for (const request of requests) {
    expect(request.targets).toHaveLength(31);
    expect(request.targets.every(t => t.id.startsWith('lago-'))).toBeTruthy();
  }
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await expect(page.getByRole('article')).toContainText('Traslado a la excursión');
});

test('Adicionales: papelera en móvil, elimina desde la edición, cancela sin perder cambios, restaura y purga', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const requests: unknown[] = [];
  const item = { title: 'Traslado a la excursión', packageId: 'fixture-internal', addonId: 'transfer', excursions: ['Excursión interna'],
    token: '83969aa2-565d-4dec-b423-a9b853df899a', key: 'pkg:fixture-internal:transfer', price: 80000, currency: 'ARS',
    deletedAt: '2030-06-10T14:21:00Z', deletedBy: 'admin@example.test', active: true };
  let state = 'live';
  let protectedSale = false;
  await page.route('**/api/admin/reservation-addons*', route => {
    if (route.request().url().includes('history=1')) return route.fulfill({ json: { manual: [], uses: protectedSale ? { [item.key]: 1 } : {} } });
    if (route.request().method() === 'PATCH') {
      const data = route.request().postDataJSON();
      requests.push(data);
      state = data.action === 'restore' ? 'live' : data.action;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { ...externalServices, entries: state === 'live' ? externalServices.entries : [], trash: state === 'trash' ? [item] : [] } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  const open = page.getByRole('button', { name: `Editar ${item.title}` });
  await open.click();
  await page.getByLabel('Nombre del servicio').fill('Borrador');
  const remove = page.getByRole('button', { name: 'Eliminar adicional', exact: true });
  await remove.click();
  const dialog = page.getByRole('dialog', { name: 'Eliminar adicional' });
  await expect(dialog).toContainText('se descartarán los cambios');
  await expect(dialog).toContainText(item.title);
  await expect(dialog.getByRole('button', { name: 'Mover a la papelera' })).toHaveCSS('background-color', 'rgb(184, 32, 64)');
  await page.screenshot({ path: info.outputPath('adicional_eliminar_movil.png') });
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByLabel('Nombre del servicio')).toHaveValue('Borrador');
  await remove.click();
  await dialog.getByRole('button', { name: 'Mover a la papelera' }).click();
  await expect(open).toHaveCount(0);
  expect(requests[0]).toMatchObject({ action: 'trash', targets: [{ local: { packageId: item.packageId, addonId: item.addonId, expected: expect.any(String) } }] });
  const trash = page.getByRole('button', { name: /^Papelera/ });
  await trash.click();
  await expect(page.getByRole('article')).toContainText(item.deletedBy);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: `Restaurar ${item.title}` }).click();
  await page.getByRole('button', { name: 'Restaurar adicional' }).click();
  await expect(page.getByText('La papelera está vacía')).toBeVisible();
  await page.getByRole('button', { name: 'Catálogo', exact: true }).click();
  await page.getByRole('button', { name: `Eliminar ${item.title}` }).click();
  await dialog.getByRole('button', { name: 'Mover a la papelera' }).click();
  await expect(open).toHaveCount(0);
  await trash.click();
  const purge = page.getByRole('button', { name: `Eliminar definitivamente ${item.title}` });
  protectedSale = true;
  await purge.click();
  await expect(page.getByRole('alert')).toContainText('Tiene usos registrados');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  protectedSale = false;
  await purge.click();
  const confirm = page.getByRole('button', { name: 'Eliminar definitivamente', exact: true });
  await expect(confirm).toBeDisabled();
  await page.getByLabel(/Escribí ELIMINAR/).fill('ELIMINAR');
  await confirm.click();
  await expect(page.getByText('La papelera está vacía')).toBeVisible();
  expect(requests[3]).toEqual({ action: 'purge', target: { packageId: item.packageId, addonId: item.addonId }, token: item.token });
});

test('Adicionales: papelera permite desvincular únicamente las excursiones elegidas y reintentar un conflicto', async ({ page }) => {
  const requests: unknown[] = [];
  const entries = ['Bosque', 'Glaciar'].map((packageTitle, i) => ({ packageId: `p${i}`, packageTitle,
    addon: { id: `link${i}`, title: airportService.title, price: 100000 } }));
  const excursions = entries.map(t => ({ id: t.packageId, addonLinks: [{ globalId: airportService.id, addonId: t.addon.id, version: 1 }] }));
  await page.route('**/api/admin/reservation-addons*', route => {
    if (route.request().url().includes('history=1')) return route.fulfill({ json: { manual: [], uses: {} } });
    if (route.request().method() === 'PATCH') {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) return route.fulfill({ status: 409, json: { error: 'Revisá los vínculos.' } });
      entries.pop(); excursions.pop();
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { entries, providers: externalServices.providers, excursions, globals: [airportService] } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  await page.getByRole('button', { name: `Eliminar ${airportService.title}` }).click();
  await page.getByLabel('Solo desvincular de excursiones').check();
  const confirm = page.getByRole('button', { name: 'Desvincular excursiones' });
  await expect(confirm).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Glaciar' }).check();
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Revisá los vínculos.');
  await confirm.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('article')).toContainText('Bosque');
  await expect(page.getByRole('article')).not.toContainText('Glaciar');
  expect(requests[1]).toMatchObject({ action: 'unlink', packageIds: ['p1'], targets: [{ id: 'airport', version: 1 }] });
  await page.getByRole('button', { name: `Editar ${airportService.title}` }).click();
  await page.getByRole('button', { name: 'Desvincular excursiones' }).click();
  await expect(page.getByRole('checkbox', { name: 'Bosque' })).toBeVisible();
});

test('Adicionales: catálogo global móvil, creación, edición, favoritos y conversión de un servicio existente', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const globals: typeof airportService[] = [];
  const saves: unknown[] = [];
  await page.route('**/api/admin/reservation-addons', route => {
    expect(route.request().headers().authorization).toBe('Bearer preview-test-token');
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      saves.push(data);
      const item = { ...data.service, id: data.id || `service-${saves.length}`, version: (data.version || 0) + 1 };
      if (data.id) globals[0] = item;
      else globals.push(item);
      return route.fulfill({ json: { service: item } });
    }
    return route.fulfill({ json: { ...externalServices, globals, excursions: externalServices.excursions.map(row => ({
      ...row, addonLinks: globals[1] ? [{ globalId: globals[1].id, addonId: 'transfer', version: 1 }] : [],
    })) } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  await expect(page.getByRole('article')).toContainText('Traslado a la excursión');
  await page.getByRole('button', { name: 'Nuevo adicional' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nombre del servicio').fill(airportService.title);
  await dialog.getByLabel('Precio de venta').fill('100000');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Agregar proveedor' }), 'Transporte Austral');
  await dialog.getByLabel('Porcentaje de Transporte Austral').fill('80');
  await expect(dialog).toContainText('Ganancia bruta BAFT: $20.000');
  await dialog.getByLabel('Favorito').check();
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  const edit = page.getByRole('button', { name: 'Editar Traslado aeropuerto' });
  await expect(edit).toBeVisible();
  await expect(page.getByRole('button', { name: 'Favorito: Traslado aeropuerto' })).toHaveAttribute('aria-pressed', 'true');
  await edit.click();
  await dialog.getByLabel('Porcentaje de Transporte Austral').fill('75.25');
  await expect(dialog.getByRole('button', { name: 'Guardar adicional' })).toBeDisabled();
  await dialog.getByLabel(/Confirmo la actualización/).check();
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect(page.getByRole('article').filter({ hasText: airportService.title })).toContainText('75.25%');
  await page.getByRole('button', { name: 'Convertir existente' }).click();
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Adicional de origen' }), 'interna', 'Traslado a la excursión');
  await expect(dialog.getByLabel('Porcentaje de Remises del Lago')).toHaveValue('70');
  await dialog.getByLabel(/Confirmo la actualización/).check();
  await dialog.getByRole('button', { name: 'Convertir y vincular' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('article').filter({ hasText: 'Traslado a la excursión' })).toContainText('Global');
  await expect(page.getByRole('article')).toHaveCount(2);
  expect(saves[0]).toMatchObject({ service: { favorite: true, title: airportService.title, price: 100000, scope: 'per_booking',
    providers: airportService.providers } });
  expect(saves[1]).toMatchObject({ id: 'service-1', version: 1 });
  expect(saves[2]).toMatchObject({ convert: { packageId: 'fixture-internal', addonId: 'transfer' } });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Adicionales: crea con imagen, vincula en lote y personaliza una excursión sin mezclar monedas', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  const writes: unknown[] = [];
  const packages = ['Glaciar', 'Navegación', 'En dólares', 'Completa'].map((title, i) => ({
    id: `p${i}`, title, count: i === 3 ? 20 : 0, currency: i === 2 ? 'USD' : 'ARS',
  }));
  await page.route('**/api/upload', route => route.fulfill({ json: { url: 'https://example.test/a.jpg', key: 'a.jpg' } }));
  await page.route('**/api/admin/reservation-addons', route => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      writes.push(data);
      return route.fulfill({ json: { service: { ...data.service, id: 'nuevo', version: 1 } } });
    }
    return route.fulfill({ json: { ...externalServices, packages, entries: [], globals: [] } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  await page.getByRole('button', { name: 'Nuevo adicional' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nombre del servicio').fill(airportService.title);
  await dialog.getByLabel('Descripción').fill('Desde el aeropuerto');
  await dialog.getByText('Agregar imagen').click();
  await dialog.locator('input[type=file]').setInputFiles({ name: 'foto.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlPAAAAAASUVORK5CYII=', 'base64') });
  await expect(dialog.getByRole('img', { name: 'Imagen del adicional' })).toBeVisible();
  await dialog.getByLabel('Precio de venta').fill('100000');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Agregar proveedor' }), 'Transporte Austral');
  await dialog.getByLabel('Porcentaje de Transporte Austral').fill('80');
  await dialog.getByRole('button', { name: /Todas las compatibles \(2\)/ }).click();
  await expect(dialog.getByLabel('Vincular En dólares')).toBeDisabled();
  await expect(dialog.getByLabel('Vincular Completa')).toBeDisabled();
  await expect(dialog.getByLabel('Vincular Navegación')).toBeChecked();
  await dialog.getByLabel('Buscar excursiones para vincular').fill('glaciar');
  await dialog.getByRole('button', { name: 'Condiciones de Glaciar' }).click();
  await dialog.getByRole('checkbox', { name: /Precio propio/ }).check();
  await dialog.getByLabel('Precio propio de la excursión').fill('90000');
  await dialog.getByRole('checkbox', { name: /Porcentaje propio de Transporte Austral/ }).check();
  await dialog.getByRole('spinbutton', { name: 'Porcentaje propio de Transporte Austral' }).fill('65');
  await expect(dialog).toContainText('Proveedor: $58.500');
  await dialog.getByText(/Las nuevas vinculaciones/).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('vincular_excursiones.png') });
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ service: { description: 'Desde el aeropuerto', image: 'https://example.test/a.jpg', imageKey: 'a.jpg' },
    assignments: [
      { packageId: 'p0', price: 90000, enabled: true, overrides: [{ providerId: 'bus', percent: 65 }] },
      { packageId: 'p1', enabled: true, overrides: [] },
    ] });
});

test('Adicionales: catálogo mixto, filtros, excepciones guardadas, edición local e historial manual', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  const writes: unknown[] = [];
  const links = [{ globalId: 'airport', addonId: 'airport-local', price: 120000, version: 1, overrides: [{ providerId: 'bus', percent: 65 }] }];
  const content = {
    ...externalServices, globals: [airportService],
    entries: [...externalServices.entries,
      { packageId: 'p2', packageTitle: 'Glaciar', addon: { id: 'airport-local', title: airportService.title, price: 120000 } },
      { packageId: 'p2', packageTitle: 'Glaciar', addon: { id: 'exclusive', title: 'Caminata', price: 25000, enabled: false, exclusive: true } }],
    excursions: [...externalServices.excursions, { id: 'p2', addonLinks: links }],
  };
  await page.route('**/api/admin/reservation-addons*', route => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      writes.push(data);
      return route.fulfill({ json: { service: { ...data.service, id: data.id || 'test', version: 2 } } });
    }
    if (route.request().url().includes('history=1')) return route.fulfill({ json: {
      uses: { 'global:airport': 12 }, manual: [{ reservationId: 'r1', index: 2, packageId: 'p2', packageTitle: 'Glaciar',
        title: 'Picnic', date: '2030-06-10', price: 22000, scope: 'per_person', currency: 'ARS', providers: [{ providerId: 'taxi', percent: 45 }] }],
    } });
    return route.fulfill({ json: content });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  const list = page.getByRole('article');
  await expect(list).toHaveCount(3);
  await page.getByRole('button', { name: 'Consultar usos históricos' }).click();
  await expect(list.filter({ hasText: airportService.title })).toContainText('12 usos');
  await page.screenshot({ path: info.outputPath('catalogo_adicionales.png') });
  await page.getByRole('button', { name: /Exclusivos/ }).click();
  await expect(list).toContainText('Caminata');
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await page.getByRole('button', { name: 'Filtros' }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Filtrar por excursión' }), 'Glaciar');
  await chooseCatalog(page.getByRole('combobox', { name: 'Filtrar por proveedor' }), 'Transporte Austral');
  await expect(list).toHaveCount(1);
  await expect(list).toContainText('BAFT $42.000');
  await expect(list).toContainText('Tarifa de la excursión');
  await page.getByRole('button', { name: 'Vincular Traslado aeropuerto' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Vincular Glaciar')).toBeDisabled();
  await dialog.getByRole('button', { name: 'Condiciones de Glaciar' }).click();
  await expect(dialog.getByLabel('Precio propio de la excursión')).toHaveValue('120000');
  await dialog.getByRole('spinbutton', { name: 'Porcentaje propio de Transporte Austral' }).fill('62.25');
  await expect(dialog.getByRole('button', { name: 'Guardar adicional' })).toBeDisabled();
  await dialog.getByLabel(/Confirmo la actualización/).check();
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({ assignments: [{ packageId: 'p2', expected: expect.any(String), price: 120000,
    overrides: [{ providerId: 'bus', percent: 62.25 }] }] });
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await page.getByRole('button', { name: 'Editar Caminata' }).click();
  await dialog.getByLabel('Activo', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1]).toMatchObject({ local: { packageId: 'p2', addonId: 'exclusive' }, service: { active: true, exclusive: true, independent: false } });
  await page.getByRole('button', { name: 'Duplicar Caminata' }).click();
  await dialog.getByLabel('Nombre del servicio').fill('Copia');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Descartar cambios' }).click();
  await page.getByRole('button', { name: 'Historial de manuales' }).click();
  await expect(list).toContainText('Picnic');
  await expect(page.getByRole('link', { name: 'Ver reserva', exact: true })).toHaveAttribute('href', '/admin/ventas/r1');
  await page.getByRole('button', { name: 'Crear global' }).click();
  await expect(dialog.getByLabel('Porcentaje de Remises del Lago')).toHaveValue('45');
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]).toEqual({ service: expect.objectContaining({ title: 'Picnic', price: 22000, scope: 'per_person' }) });
});

test('Adicionales: crea un global sin enviar ni perder el borrador de la excursión', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/admin/reservation-addons', route => {
    if (route.request().method() === 'POST') return route.fulfill({ json: { service: airportService } });
    return route.fulfill({ json: { ...externalServices, globals: [] } });
  });
  await page.goto('/e2e/admin-design?screen=excursion-create#adicionales-section');
  await page.getByRole('button', { name: 'Agregar adicional', exact: true }).click();
  await page.getByPlaceholder('Ej: Almuerzo en el refugio').fill('Servicio en borrador');
  await page.getByRole('button', { name: 'Crear adicional global' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nombre del servicio').fill(airportService.title);
  await dialog.getByLabel('Precio de venta').fill('100000');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Agregar proveedor' }), 'Transporte Austral');
  await dialog.getByLabel('Porcentaje de Transporte Austral').fill('80');
  await dialog.getByRole('button', { name: 'Crear y agregar' }).click();
  await expect(page.getByRole('button', { name: /Servicio en borrador/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Traslado aeropuerto/ })).toBeVisible();
  await expect(page.getByLabel('Resultado del formulario de prueba')).toBeEmpty();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Adicionales: permite unificar un local tras revisar diferencias y lo excluye de la selección masiva', async ({ page }) => {
  const writes: unknown[] = [];
  await page.route('**/api/admin/reservation-addons', route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { service: { ...airportService, version: 2 } } });
    }
    return route.fulfill({ json: { ...externalServices, globals: [airportService],
      entries: [{ packageId: 'p1', packageTitle: 'Pasarelas del glaciar', addon: { id: 'old', title: 'Traslado Aeropuerto', price: 90000 } }],
      excursions: [{ id: 'p1', addonProviders: [{ addonId: 'old', providerId: 'bus', percent: 65, independent: true }] }],
      packages: [{ id: 'p2', title: 'Navegación', currency: 'ARS', count: 0 }] } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  await page.getByRole('button', { name: 'Vincular Traslado aeropuerto' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Todas las compatibles (1)' }).click();
  await expect(dialog.getByLabel('Vincular Pasarelas del glaciar')).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Vincular el existente' }).click();
  await expect(dialog.getByLabel('Precio propio de la excursión')).toHaveValue('90000');
  await expect(dialog.getByRole('spinbutton', { name: 'Porcentaje propio de Transporte Austral' })).toHaveValue('65');
  await expect(dialog.getByRole('button', { name: 'Guardar adicional' })).toBeDisabled();
  await dialog.getByLabel(/Confirmo la actualización/).check();
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ id: 'airport', assignments: [{ packageId: 'p2' }, { packageId: 'p1', price: 90000,
    overrides: [{ providerId: 'bus', percent: 65 }], adopt: { addonId: 'old', expected: expect.any(String) } }] });
});

test('Adicionales: conserva un vínculo pendiente ante un error y permite reintentar en móvil', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: unknown[] = [];
  await page.route('**/api/admin/reservation-addons', route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) return route.fulfill({ status: 503, json: { error: 'No se pudo guardar. Reintentá.' } });
      return route.fulfill({ json: { service: { ...airportService, version: 2 } } });
    }
    return route.fulfill({ json: { ...externalServices, globals: [airportService], packages: [
      { id: 'glaciar', title: 'Pasarelas del glaciar', currency: 'ARS', count: 0, visible: true },
      { id: 'navegacion', title: 'Navegación por el lago Argentino', currency: 'ARS', count: 0, visible: true },
    ] } });
  });
  await page.goto('/e2e/admin-design?screen=addons');
  await page.getByRole('button', { name: 'Vincular Traslado aeropuerto' }).click();
  const dialog = page.getByRole('dialog');
  const option = dialog.getByLabel('Vincular Pasarelas del glaciar');
  await option.check();
  await dialog.getByRole('button', { name: 'Condiciones de Pasarelas del glaciar' }).click();
  await dialog.getByRole('checkbox', { name: /Precio propio/ }).check();
  await dialog.getByLabel('Precio propio de la excursión').fill('90000');
  await dialog.getByText(/Las nuevas vinculaciones/).scrollIntoViewIfNeeded();
  expect(await dialog.locator('form').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('adicional_movil.png') });
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Reintentá');
  await expect(option).toBeChecked();
  await dialog.getByRole('button', { name: 'Guardar adicional' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[1]).toMatchObject({ id: airportService.id, version: 1, assignments: [{ packageId: 'glaciar', price: 90000, enabled: true }] });
});

test('Adicionales: vincula un global y personaliza precio y porcentaje solo para la excursión', async ({ page }) => {
  await page.route('**/api/admin/reservation-addons', route => route.fulfill({ json: { ...externalServices, globals: [airportService] } }));
  await page.goto('/e2e/admin-design?screen=excursion-create#adicionales-section');
  await page.getByRole('button', { name: 'Vincular adicional global' }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Adicional global' }), 'austral', airportService.title);
  await page.getByRole('button', { name: airportService.title }).click();
  await page.getByRole('button', { name: 'Personalizar condiciones' }).click();
  await page.getByRole('checkbox', { name: 'Precio propio' }).check();
  await page.getByLabel('Precio propio de la excursión').fill('90000');
  await page.getByRole('checkbox', { name: /Porcentaje propio de Transporte Austral/ }).check();
  await page.getByRole('spinbutton', { name: 'Porcentaje propio de Transporte Austral' }).fill('70');
  await expect(page.getByText('Precio de esta excursión: $90.000')).toBeVisible();
  await expect(page.getByText('$63.000', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: /Porcentaje propio de Transporte Austral/ }).uncheck();
  await expect(page.getByText('$72.000', { exact: true })).toBeVisible();
  await expect(page.locator('.admin-operation-provider')).toHaveCount(0);
  await page.getByLabel('Precio propio de la excursión').clear();
  await page.getByRole('button', { name: 'Eliminar adicional', exact: true }).click();
  await page.getByRole('button', { name: 'Vincular adicional global' }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Adicional global' }), 'austral', airportService.title);
  await page.getByRole('button', { name: airportService.title }).click();
  await expect(page.getByText('Precio global: $100.000')).toBeVisible();
  await expect(page.getByText('$80.000', { exact: true })).toBeVisible();
});

test('Adicionales: frecuentes completa la tarifa global y guarda el manual junto con la reserva', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: unknown[] = [];
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: 'demo-global' } });
    }
    if (path.endsWith('/reservation-addons')) return route.fulfill({ json: { ...externalServices,
      globals: [airportService, { ...airportService, id: 'old', active: false }, { ...airportService, id: 'usd', currency: 'USD' }] } });
    if (path.endsWith('/reservation-operations')) return route.fulfill({ json: {
      providers: [{ id: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }], sellerHotelIds: null,
    } });
    return route.fulfill({ json: { vendors: [], counterparties: [] } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  await page.getByRole('button', { name: 'Buscar adicionales', exact: true }).click();
  await page.getByRole('button', { name: 'Frecuentes' }).click();
  await page.getByRole('button', { name: 'Sumar', exact: true }).click();
  await expect(page.getByText('Transporte Austral · Asignación automática')).toBeVisible();
  await expect(page.getByText('Transporte Austral (80%): $80.000 · BAFT')).toBeVisible();
  await page.getByRole('button', { name: /Agregar adicional manual/ }).click();
  await page.getByLabel('Nombre del servicio').fill('Entrada');
  await page.getByLabel('Precio unitario (ARS)').fill('45000');
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor de Entrada' }), 'Remises del Lago');
  await page.getByLabel('Guardar en el catálogo global para futuras reservas').check();
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('María');
  await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Prueba');
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Crear reserva', exact: true }).click();
  await expect(page).toHaveURL(/created=demo-global$/);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ manualExtras: [
    { catalogKey: 'global:airport', price: 100000, scope: 'per_booking', choice: { providerId: 'bus', expectedPercent: 80 } },
    { title: 'Entrada', saveGlobal: true, choice: { providerId: 'taxi', manualPercent: 100 } },
  ] });
});

test('Adicionales: cambiar la excursión aplica la excepción local sin duplicar el global', async ({ page }) => {
  const linked = { id: 'fixture-glaciers', addonLinks: [
    { addonId: 'local', globalId: 'airport', price: 90000, currency: 'ARS', active: true, version: 1 },
  ], addonProviders: [{ addonId: 'local', providerId: 'bus', independent: true, percent: 65, name: 'Transporte Austral' }] };
  await page.route('**/api/admin/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/reservation-addons')) return route.fulfill({ json: {
      providers: externalServices.providers, excursions: [linked], globals: [airportService],
      entries: [{ packageId: linked.id, packageTitle: 'Todo Glaciares', addon: {
        id: 'local', title: airportService.title, scope: 'per_booking', price: 90000, enabled: false,
      } }],
    } });
    if (url.pathname.endsWith('/reservation-operations')) return route.fulfill({ json: {
      sellerHotelIds: null, providers: [], addonProviders: url.searchParams.get('packageId') === linked.id ? linked.addonProviders : [],
    } });
    return route.fulfill({ json: { vendors: [], counterparties: [] } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  await page.getByRole('button', { name: 'Buscar adicionales', exact: true }).click();
  const results = page.locator('#reservation-addon-catalog');
  await results.getByPlaceholder('Buscar por adicional o excursión…').fill('glaciares austral');
  await results.getByRole('button', { name: 'Sumar', exact: true }).click();
  await expect(page.getByText('Transporte Austral (80%): $80.000 · BAFT')).toBeVisible();
  const excursion = page.getByRole('combobox', { name: 'Excursión', exact: true });
  await chooseCatalog(excursion, 'Todo Glaciares');
  await expect(page.getByText('Transporte Austral (65%): $58.500 · BAFT')).toBeVisible();
  await expect(results.getByRole('button', { name: 'Sumado' })).toBeDisabled();
  await expect(page.getByText('Servicios seleccionados (1) · $90.000')).toBeVisible();
  await chooseCatalog(excursion, 'Minitrekking');
  await expect(page.getByText('Transporte Austral (80%): $80.000 · BAFT')).toBeVisible();
});

test('Adicionales: una venta existente exige elegir entre proveedores globales y respeta la aplicación', async ({ page }) => {
  const reservation = { ...voucherFixture, selectedExtras: [], extrasTotalAmount: 0, baseSubtotalAmount: 20000000,
    operations: { ...voucherFixture.operations!, providers: [{ providerId: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }] } };
  const writes: unknown[] = [];
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/fixture-voucher')) return route.fulfill({ json: { reservation, payments: [], serviceDueAt: null } });
    if (path.endsWith('/reservation-addons')) return route.fulfill({ json: { ...externalServices, globals: [{ ...airportService,
      providers: [...airportService.providers, { providerId: 'taxi', percent: 75 }], scope: 'per_person' }] } });
    if (path.endsWith('/reservas') && route.request().method() === 'PATCH') writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { rows: [], reservations: [] } });
  });
  await page.goto('/e2e/admin-design?screen=detail');
  await page.getByRole('button', { name: 'Editar reserva' }).click();
  await page.getByRole('button', { name: 'Sumar adicional' }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Buscar adicional' }), 'aeropuerto', airportService.title);
  await expect(page.getByLabel('Aplicación')).toHaveValue('per_person');
  await expect(page.getByText('Elegí un proveedor para continuar.')).toBeVisible();
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor de Traslado aeropuerto' }), 'Remises del Lago');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirmar cambios' })).toBeVisible();
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Confirmar cambios' }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ addAddonExtra: { catalogKey: 'global:airport', price: 100000,
    scope: 'per_person', choice: { providerId: 'taxi', expectedPercent: 75 } } });
});

test('Adicionales: busca por proveedor habitual, origen y precio sin duplicar servicios locales', async ({ page }) => {
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/reservation-addons')) return route.fulfill({ json: {
      entries: [
        { packageId: 'fixture-trekking', packageTitle: 'Minitrekking', addon: { id: 'transfer', title: 'Traslado a la excursión', price: 80000 } },
        { packageId: 'other', packageTitle: 'Navegación', addon: { id: 'food', title: 'Almuerzo', price: 30000 } },
      ],
      providers: [{ id: 'boat', name: 'Barcos del Sur', active: true }],
      excursions: [{ id: 'other', providerIds: ['boat'] }],
    } });
    if (path.endsWith('/reservation-operations')) return route.fulfill({ json: {
      providers: [{ id: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }], sellerHotelIds: null,
    } });
    return route.fulfill({ json: { vendors: [], counterparties: [] } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  await page.getByRole('button', { name: 'Buscar adicionales', exact: true }).click();
  const search = page.getByPlaceholder('Buscar por adicional o excursión…');
  const results = page.locator('#reservation-addon-catalog');
  await search.fill('barcos navegacion 30.000');
  await expect(results).toContainText('Almuerzo');
  await expect(results).toContainText('Proveedor de la excursión · GPS');
  await search.fill('gps mini 80000');
  await results.getByRole('button', { name: 'Sumar', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: /Traslado a la excursión/ })).toBeChecked();
  await expect(results.getByRole('button', { name: 'Sumado' })).toBeDisabled();
  await expect(page.getByRole('complementary', { name: 'Resumen de la reserva' })).toContainText('Costo del proveedor: $356.250');
});

test('Adicionales: importa tarifas, busca por proveedor y guarda el servicio manual y el descuento', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let saved;
  let directoryReads = 0;
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/reservation-addons')) {
      directoryReads++;
      return route.fulfill({ json: externalServices });
    }
    if (path.endsWith('/reservation-operations')) return route.fulfill({ json: {
      providers: [{ id: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }], sellerHotelIds: null,
      addonProviders: [{ addonId: 'transfer', providerId: 'park', name: 'Parque', active: true, independent: true, percent: 100 }],
    } });
    if (path.endsWith('/reservas')) {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: { id: 'demo-independent' } });
    }
    return route.fulfill({ json: { vendors: [], counterparties: [] } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  await expect(page.getByText(/Se asigna automáticamente/)).toContainText('GPS');
  await page.getByRole('checkbox', { name: /Traslado a la excursión/ }).check();
  await expect(page.getByText(/Asignación automática/)).toContainText('Parque');
  await page.getByRole('button', { name: 'Buscar adicionales', exact: true }).click();
  await page.getByPlaceholder('Buscar por adicional o excursión…').fill('austral 80000');
  await page.getByRole('button', { name: 'Sumar', exact: true }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor de Traslado a la excursión' }), 'Remises del Lago');
  await page.getByRole('button', { name: /Agregar adicional manual/ }).click();
  await page.getByLabel('Nombre del servicio').fill('Entrada');
  await page.getByLabel('Precio unitario (ARS)').fill('45000');
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor de Entrada' }), 'Transporte Austral');
  await page.getByLabel('Porcentaje a pagar (%)').fill('50');
  await page.getByLabel('Descuento sobre la venta (ARS)').fill('60000');
  const summary = page.getByRole('complementary', { name: 'Resumen de la reserva' });
  await summary.getByText('Distribución financiera').click();
  await expect(summary).toContainText('Remises del Lago (70%): $50.400');
  await expect(summary).toContainText('Ganancia neta BAFT: $130.725');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('María');
  await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Prueba');
  await page.getByRole('button', { name: 'Crear reserva', exact: true }).click();
  await expect(page).toHaveURL(/created=demo-independent$/);
  expect(directoryReads).toBe(1);
  expect(saved).toMatchObject({ discount: 6000000, manualExtras: [
    { catalogKey: 'pkg:fixture-trekking:transfer', choice: { providerId: 'park', expectedPercent: 100 } },
    { catalogKey: 'catalog:fixture-internal:transfer', choice: { providerId: 'taxi', expectedPercent: 70 } },
    { title: 'Entrada', choice: { providerId: 'bus', manualPercent: 50 } },
  ] });
});

test('Adicionales: revisa el cambio de proveedor importado antes de guardar la venta', async ({ page }) => {
  const reservation = { ...voucherFixture, extrasTotalAmount: 8000000, baseSubtotalAmount: 12000000,
    selectedExtras: [{ code: 'manualExtra', source: 'catalog:fixture-internal:transfer', label: 'Traslado', amount: 8000000, scope: 'per_booking' }],
    operations: { ...voucherFixture.operations!, providers: [{ providerId: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }],
      addonProviders: [{ index: 0, addonId: 'transfer', label: 'Traslado', name: 'Transporte Austral', independent: true, percent: 80, providerId: 'bus' }] } };
  let saved;
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/fixture-voucher')) return route.fulfill({ json: { reservation, payments: [], serviceDueAt: null,
      serviceInfo: { ...externalServices, ledger: [], titles: { 'fixture-internal': 'Excursión interna' } } } });
    if (path.endsWith('/reservation-addons')) return route.fulfill({ json: externalServices });
    if (path.endsWith('/reservas') && route.request().method() === 'PATCH') {
      saved = route.request().postDataJSON();
      Object.assign(reservation.operations.addonProviders[0], { name: 'Remises del Lago', providerId: 'taxi', percent: 70 });
    }
    return route.fulfill({ json: { rows: [], reservations: [] } });
  });
  await page.goto('/e2e/admin-design?screen=detail');
  await expect(page.getByText(/Excursión interna · Transporte Austral/)).toBeVisible();
  await page.getByRole('button', { name: 'Editar reserva' }).click();
  await page.getByRole('button', { name: 'Editar adicional Traslado' }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor de Traslado' }), 'Remises del Lago');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('+$8.000');
  expect(saved).toBeUndefined();
  await dialog.getByRole('button', { name: 'Confirmar cambios' }).click();
  await expect(page.getByText(/Excursión interna · Remises del Lago/)).toBeVisible();
  expect(saved).toMatchObject({ updateAddonExtra: { amount: 8000000, choice: { providerId: 'taxi', expectedPercent: 70 } } });
});

test('Adicionales: un descuento muestra el saldo y el excedente del proveedor antes de confirmar', async ({ page }) => {
  const reservation = { ...voucherFixture, extrasTotalAmount: 8000000, baseSubtotalAmount: 12000000,
    selectedExtras: [{ code: 'manualExtra', source: 'catalog:fixture-internal:transfer', label: 'Traslado', amount: 8000000, scope: 'per_booking' }],
    operations: { ...voucherFixture.operations!, providers: [{ providerId: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }],
      addonProviders: [{ index: 0, addonId: 'transfer', label: 'Traslado', name: 'Transporte Austral', independent: true, percent: 80, providerId: 'bus' }] } };
  const payments: unknown[] = [];
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/fixture-voucher')) return route.fulfill({ json: { reservation, payments, serviceDueAt: null,
      serviceInfo: { ...externalServices, titles: {}, ledger: [
        { id: 'paid', kind: 'provider_payment', reservationId: reservation.id, currency: 'ARS', counterpartyId: 'bus', amount: 6000000 },
      ] } } });
    if (path.endsWith('/reservas') && route.request().method() === 'PATCH') {
      const { addPaymentEvent } = route.request().postDataJSON();
      payments.push({ id: 'discount', status: 'recorded', ...addPaymentEvent });
    }
    return route.fulfill({ json: { rows: [], reservations: [] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=detail');
  await expect(page.getByText('Pagado: $60.000 · Saldo: $4.000')).toBeVisible();
  await page.getByRole('tab', { name: 'Pagos' }).click();
  await page.getByRole('button', { name: 'Agregar movimiento' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('combobox', { name: 'Tipo' }).click();
  await page.getByRole('option', { name: 'Descuento' }).click();
  await editor.getByLabel('Monto').fill('20000');
  await editor.getByRole('button', { name: 'Revisar cambios' }).click();
  const save = page.getByRole('button', { name: 'Guardar', exact: true });
  await save.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Pagado: $60.000 · Excedente: $2.400');
  await expect(dialog).toContainText('$180.000');
  await dialog.getByRole('button', { name: 'Volver' }).click();
  expect(payments).toHaveLength(0);
  await save.click();
  await dialog.getByRole('button', { name: 'Confirmar cambios' }).click();
  await expect(page.locator('.rd-ledger')).toContainText('Descuento');
  expect(payments).toMatchObject([{ movementType: 'discount', amount: 2000000 }]);
});

test('Adicionales: suma un importado a una venta y protege el pago registrado', async ({ page }) => {
  const reservation = { ...voucherFixture, selectedExtras: [] as NonNullable<typeof voucherFixture.selectedExtras>,
    baseSubtotalAmount: 20000000, extrasTotalAmount: 0, operations: { ...voucherFixture.operations!,
      providers: [{ providerId: 'gps', name: 'GPS', rule: { type: 'percent', value: 25, currency: 'ARS' } }] } };
  let writes = 0;
  await page.route('**/api/admin/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/fixture-voucher')) return route.fulfill({ json: { reservation, payments: [], serviceDueAt: null,
      serviceInfo: { ...externalServices, titles: { 'fixture-internal': 'Excursión interna' }, ledger: writes ? [
        { id: 'paid', kind: 'provider_payment', reservationId: reservation.id, currency: 'ARS', counterpartyId: 'bus', amount: 1000000 },
      ] : [] } } });
    if (path.endsWith('/reservation-addons')) return route.fulfill({ json: externalServices });
    if (path.endsWith('/reservas') && route.request().method() === 'PATCH') {
      writes++;
      const { addAddonExtra: item } = route.request().postDataJSON();
      expect(item).toMatchObject({ catalogKey: 'catalog:fixture-internal:transfer', choice: { providerId: 'bus', expectedPercent: 80 } });
      reservation.amountTotal += 8000000;
      reservation.extrasTotalAmount = 8000000;
      reservation.selectedExtras.push({ label: item.title, amount: 8000000, scope: item.scope, source: item.catalogKey, code: 'manualExtra' });
      reservation.operations.addonProviders = [{ index: 0, addonId: 'transfer', label: item.title, name: 'Transporte Austral',
        independent: true, percent: 80, providerId: 'bus' }];
    }
    return route.fulfill({ json: { rows: [], reservations: [] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=detail');
  const edit = page.getByRole('button', { name: 'Editar reserva' });
  await edit.click();
  await page.getByRole('button', { name: 'Sumar adicional' }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Buscar adicional' }), 'austral', 'Traslado a la excursión');
  const provider = page.getByRole('combobox', { name: 'Proveedor de Traslado a la excursión' });
  await chooseCatalog(provider, 'Transporte Austral');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmar cambios' }).click();
  await expect(page.getByText(/Pagado: \$10\.000 · Saldo: \$54\.000/)).toBeVisible();
  await edit.click();
  await page.getByRole('button', { name: 'Editar adicional Traslado a la excursión' }).click();
  await chooseCatalog(provider, 'Remises del Lago');
  await expect(page.getByText(/Ya hay pagos a Transporte Austral/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(writes).toBe(1);
});

test('manual reservation only offers hotels and providers of the selected excursion', async ({ page }) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [] } }));
  await page.route('**/api/admin/reservation-operations?*', (route) => {
    expect(route.request().headers().authorization).toBe('Bearer preview-test-token');
    const id = new URL(route.request().url()).searchParams.get('packageId');
    const providers = id === 'fixture-trekking'
      ? [{ id: 'ice', name: 'Navegación Sur', rule: { type: 'percent', value: 20, currency: 'ARS' } }, { id: 'snow', name: 'Patagonia Trek' }]
      : id === 'fixture-glaciers' ? [{ id: 'boat', name: 'Glaciares Aventura' }] : [];
    const sellerHotelIds = id === 'fixture-trekking' ? ['hotel-1'] : id === 'fixture-glaciers' ? ['hotel-0'] : [];
    return route.fulfill({ json: { providers, sellerHotelIds } });
  });
  await page.route('**/api/admin/reservas', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ packageId: 'fixture-trekking', operations: { providerId: 'snow', sellerHotelId: 'hotel-1' } });
    return route.fulfill({ json: { id: 'demo-proveedor' } });
  });
  await page.goto('/e2e/admin-design?screen=reservation-form');
  const excursion = page.getByRole('combobox', { name: 'Excursión', exact: true });
  const provider = page.getByRole('combobox', { name: 'Proveedor de la excursión', exact: true });
  const seller = page.getByRole('combobox', { name: 'Hotel que realizó la venta' });
  const summary = page.getByRole('complementary', { name: 'Resumen de la reserva' });
  await chooseCatalog(provider, 'Navegación Sur');
  await expect(summary).toContainText('Navegación Sur');
  await expect(summary).toContainText('BAFT retiene: $79.000');
  await expect(summary).toContainText('Costo del proveedor: $316.000');
  await chooseCatalog(excursion, 'Todo Glaciares');
  await expect(provider).toHaveCount(0);
  await expect(page.getByText(/Se asigna automáticamente/)).toContainText('Glaciares Aventura');
  await page.getByRole('group', { name: '¿Quién realizó la venta?' }).getByRole('button', { name: 'Hotel', exact: true }).click();
  await chooseCatalog(seller, 'Hotel Lago Austral');
  await chooseCatalog(excursion, 'Servicio a coordinar');
  await expect(page.getByText('No hay proveedores activos configurados para esta excursión.')).toBeVisible();
  await expect(seller).toBeDisabled();
  await chooseCatalog(excursion, 'Minitrekking');
  await expect(summary).toContainText('Por seleccionar');
  await chooseCatalog(provider, 'Patagonia Trek');
  await chooseCatalog(seller, 'Patagonia Suites');
  await page.getByRole('combobox', { name: 'Medio de pago de la reserva' }).selectOption('cash');
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('Nombre de prueba');
  await page.getByRole('textbox', { name: 'Apellido', exact: true }).fill('Ejemplo');
  await page.getByRole('button', { name: 'Crear reserva', exact: true }).click();
  await expect(page).toHaveURL(/created=demo-proveedor$/);
});

test('complete reservation form has semantic typography on desktop and mobile', async ({ page }) => {
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [], sellerHotelIds: null } }));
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
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [], sellerHotelIds: null } }));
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
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [], sellerHotelIds: null } }));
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
  await page.route('**/api/admin/**', (route) => route.fulfill({ json: { vendors: [], counterparties: [], providers: [], sellerHotelIds: null } }));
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
  await excursion.click(); await page.getByRole('option', { name: 'Temporada anterior', exact: true }).click();
  await expect(page.getByLabel('Fecha de la excursión', { exact: true })).toHaveText('Sin salidas disponibles');
  await expect(page.getByRole('button', { name: 'Crear reserva', exact: true })).toBeDisabled();
  await excursion.click(); await page.getByRole('option', { name: 'Servicio a coordinar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Crear reserva', exact: true })).toBeEnabled();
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
  await providerRow(page).getByRole('button', { name: 'Pagar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Pago a proveedor' })).toHaveCSS('font-size', '18px');
  await expect(dialog.getByRole('heading', { name: 'Navegaciones del Sur' })).toHaveCSS('font-size', '18px');
  await expect(dialog.getByText(/Reserva #DEMO-1001/)).toHaveCSS('font-size', '14px');
  await expect(dialog.getByText(/2 pasajeros/)).toHaveCSS('font-size', '12px');
  await expect(dialog.getByRole('textbox', { name: 'Importe del movimiento' })).toHaveCSS('font-size', '28px');
});
import type { Page } from '@playwright/test';

function providerRow(page: Page, code = 'DEMO-1001', name = 'Navegaciones del Sur') {
  return page.getByRole('table', { name: 'Pagos a proveedores' }).getByRole('row').filter({ hasText: code }).filter({ hasText: name });
}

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
  const search = page.getByRole('searchbox', { name: /Buscar por reserva, pasajero/ });
  const modal = page.getByRole('dialog');
  await expect(rows).toHaveCount(4);
  await expect(page.getByText('fixture-voucher', { exact: false })).toHaveCount(0);
  await expect(list.getByText('Programado', { exact: true })).toBeVisible();
  const sending = rows.filter({ hasText: 'Enviando' });
  await sending.getByRole('button', { name: /Acciones de/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Cancelar envío' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  const voucher = rows.filter({ hasText: 'Voucher' });
  const action = async (name: string) => {
    await voucher.getByRole('button', { name: /Acciones de/ }).click();
    await page.getByRole('menuitem', { name }).click();
  };
  await action('Enviar ahora');
  await modal.getByRole('button', { name: 'Confirmar envío' }).click();
  await expect(modal).toBeHidden();
  await expect(voucher.getByText('Programado', { exact: true })).toBeVisible();

  await action('Cancelar envío');
  await modal.getByRole('button', { name: 'Volver' }).click();
  await expect(voucher).toBeVisible();
  await action('Cancelar envío');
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
  await expect(page.getByRole('heading', { name: 'Reserva 000087' })).toBeVisible();
  await rows.getByRole('button', { name: 'Ver detalle' }).click();
  await expect(modal.getByRole('button', { name: 'Reintentar' })).toBeVisible();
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
  await expect(rows).toHaveCount(1);
  await rows.getByRole('button', { name: /Acciones de/ }).click();
  await expect(page.getByRole('menuitem', { name: /Cancelar envío|Enviar ahora|Reintentar/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(rows.getByRole('button', { name: /Cancelar envío|Enviar ahora|Reintentar/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('email workspace filters by passenger, excursion and channel and keeps the selected grouping', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 930 });
  await page.goto('/e2e/admin-design?screen=emails');
  const rows = page.getByRole('region', { name: 'Listado de correos' }).getByRole('listitem');
  await expect(rows).toHaveCount(4);
  const search = page.getByRole('searchbox', { name: /Buscar por reserva, pasajero/ });
  await search.fill('maria lopez');
  await expect(rows).toHaveCount(3);
  await page.getByRole('button', { name: 'Filtros', exact: true }).click();
  await page.getByRole('combobox', { name: 'Comunicación', exact: true }).selectOption('Voucher');
  await expect(rows).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Canal de venta' }).selectOption('Web');
  await expect(rows).toHaveCount(0);
  await page.getByRole('button', { name: 'Limpiar filtros', exact: true }).click();
  await search.fill('glaciar');
  await page.getByRole('button', { name: 'Agrupar por reserva' }).click();
  await page.getByRole('button', { name: /Reserva 000088/ }).click();
  await expect(rows).toHaveCount(0);
  await page.getByRole('button', { name: /Reserva 000088/ }).click();
  await expect(rows).toHaveCount(3);
  await search.fill('');
  await page.getByRole('button', { name: 'Filtros', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('correos.png') });
  await page.getByRole('button', { name: /Ver detalle · Voucher/ }).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toBeVisible();
  await expect.poll(async () => (await panel.boundingBox())!.x).toBeGreaterThan(800);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Calendario' }).click();
  await page.getByRole('button', { name: 'Ver semana' }).click();
  await expect(page.getByRole('button', { name: /· \d+ envíos/ })).toHaveCount(7);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByRole('button', { name: 'Ver mes' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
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

test('pagos multimoneda: estados, agrupación y lotes respetan la moneda de cada reserva', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=currencies');
  const currency = page.getByLabel('Moneda de pagos');
  const table = page.getByRole('table');
  const state = page.getByRole('combobox', { name: 'Estado', exact: true });
  const usd = table.locator('tbody tr[data-currency="USD"]');
  const ars = table.locator('tbody tr[data-currency="ARS"]');
  await expect(currency).toHaveValue('all');
  await expect(table).toHaveCount(1);
  await expect(usd).toHaveCount(3);
  await expect(usd.filter({ hasText: 'ARS' })).toHaveCount(0);
  await expect(ars.filter({ hasText: 'USD' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Estados disponibles' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Ir al listado por moneda' })).toHaveCount(0);
  await expect(page.locator('.admin-payment-balances button')).toHaveCount(0);
  await expect(page.locator('.admin-payment-balances [data-tone="payable"] strong')).toHaveText([/ARS/, /USD/]);
  await usd.filter({ hasText: 'DEMO-1006' }).getByRole('checkbox').check();
  await expect(ars.filter({ hasText: 'DEMO-1002' }).getByRole('checkbox')).toBeDisabled();
  await table.locator('thead').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Pagar selección (2)' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.settlement-number')).toHaveText(/249\.900USD/);
  await expect(dialog).not.toContainText('ARS');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await usd.getByRole('button', { name: 'Pagar', exact: true }).first().click();
  await expect(dialog.locator('.settlement-number strong')).toHaveText('USD');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Por proveedor', exact: true }).click();
  await expect(usd).toHaveCount(1);
  await expect(table).toHaveCount(1);
  await usd.getByRole('button', { name: /Ver reservas de/ }).click();
  await expect(table.locator('.provider-child')).toHaveCount(3);
  await expect(table.locator('.provider-child[data-currency="ARS"]')).toHaveCount(0);
  await currency.selectOption('USD');
  await expect(ars).toHaveCount(0);
  await expect(state.locator('option[value="settled"]')).toHaveCount(0);
  await state.selectOption('review');
  await expect(state).toHaveValue('review');
  await expect(usd).toContainText('1 reserva');
  await page.getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(currency).toHaveValue('all');
  await expect(state).toHaveValue('all');
  await expect(usd).toHaveCount(3);
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Por reserva', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await usd.getByRole('button', { name: 'Pagar', exact: true }).first().click();
  await expect(dialog).toContainText('USD');
  await expect(dialog).not.toContainText('DEMO-1012');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  await usd.getByRole('button', { name: 'Compensar', exact: true }).click();
  await expect(dialog.locator('.settlement-number strong')).toHaveText('USD');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Reserva del movimiento' }), 'DEMO-1003');
  const other = dialog.getByRole('combobox', { name: 'Reserva a compensar' });
  await other.fill('DEMO-1012');
  await expect(page.getByText('No hay coincidencias.', { exact: true })).toBeVisible();
  await other.press('Escape');
  await chooseCatalog(other, 'DEMO-1006');
  await expect(dialog.getByRole('textbox', { name: 'Importe del movimiento' })).toHaveValue('17.400');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  for (const tab of ['Hoteles', 'Liquidaciones', 'Proveedores']) {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await expect(currency).toHaveValue('all');
    await expect(table).toHaveCount(1);
    await expect(usd).toHaveCount(3);
    await currency.selectOption('USD');
    await expect(ars).toHaveCount(0);
    await expect(usd).toHaveCount(3);
    await currency.selectOption('all');
    await expect(ars.first()).toBeVisible();
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(page.getByRole('combobox', { name: 'Orden', exact: true })).toBeVisible();
    }
    await page.getByRole('searchbox', { name: 'Buscar en la lista' }).fill('USD DEMO-1006');
    await expect(ars).toHaveCount(0);
    await expect(usd).toHaveCount(1);
  }
});

test('payment sorting applies across currencies and stays in sync with the mobile order selector', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1536, height: 1080 });
  await page.goto('/e2e/admin-design?screen=finance&legacy=currencies');
  const table = page.getByRole('table');
  const order = page.getByRole('combobox', { name: 'Orden', exact: true });
  const rows = table.locator('tbody > tr');
  const sort = (label: string) => table.getByRole('button', { name: `Ordenar por ${label}`, exact: true });
  for (const [tab, column, amount, count] of [
    ['Proveedores', 'Proveedor', 'Montos', 7], ['Hoteles', 'Hotel', 'Monto', 7], ['Liquidaciones', 'Reserva / pasajeros', 'Venta neta', 9],
  ] as const) {
    await page.getByRole('navigation', { name: 'Secciones de pagos' }).getByRole('button', { name: tab }).click();
    await expect(order).toHaveValue('default');
    await expect(rows.first()).toContainText('DEMO-1002');
    await expect(table.locator('th[aria-sort="descending"]')).toHaveText('Fecha de reserva');
    await expect(rows.first().locator('[data-label="Fecha de reserva"]')).toHaveText(/^\d{2}\/\d{2}\/\d{4}$/);
    await expect(rows.first().locator('[data-label="Reserva / pasajeros"] strong')).toHaveText('Pasajero de prueba 3');
    await expect(rows.first().locator('[data-label="Reserva / pasajeros"] p')).toHaveText(['DEMO-1002 · 2 pasajeros', 'Acompañante de prueba']);
    await expect(rows.first().locator('[data-label="Excursión / canal"] strong')).toHaveText('El Chaltén');
    await expect(rows.first().locator('[data-label="Excursión / canal"] p')).toHaveText('Web');
    await sort('Fecha de reserva').click();
    await expect(order).toHaveValue('created:asc');
    await expect(rows.first()).not.toContainText('DEMO-1002');
    await sort('Fecha de reserva').click();
    await expect(rows.first()).toContainText('DEMO-1002');
    await expect(table.locator('thead .payment-sort')).toHaveCount(count);
    const metric = page.locator('.admin-payment-balances strong, .liquidation-total-main strong').first();
    await expect(metric).toHaveCSS('font-size', '18px');
    await sort(column).click();
    await expect(table.locator('th[aria-sort="ascending"]')).toHaveText(column);
    const first = await rows.first().textContent();
    await sort(column).click();
    await expect(table.locator('th[aria-sort="descending"]')).toHaveText(column);
    expect(await rows.first().textContent()).not.toBe(first);
    await sort(amount).click();
    const values = () => table.locator(`td[data-label="${amount}"] strong:first-of-type`).evaluateAll(nodes =>
      nodes.map(node => node.textContent?.match(/(?:ARS|USD)\s*([\d.]+)/)?.[1]).filter(Boolean).map(value => Number(value!.replaceAll('.', ''))));
    const ascending = await values();
    expect(ascending.length).toBeGreaterThan(10);
    expect(ascending).toEqual([...ascending].sort((a, b) => a - b));
    await sort(amount).click();
    expect(await values()).toEqual([...ascending].reverse());
    if (tab === 'Proveedores') {
      await readyForScreenshot(page);
      await page.screenshot({ path: testInfo.outputPath('pagos_tabla_unica.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(metric).toHaveCSS('font-size', '18px');
    await order.selectOption('created:asc');
    await expect(table.locator('th[aria-sort="ascending"]')).toHaveText('Fecha de reserva');
    await order.selectOption('date:asc');
    await expect(table.locator('th[aria-sort="ascending"]')).toHaveText('Fecha de excursión');
    await page.getByLabel('Moneda de pagos').selectOption('USD');
    await expect(order).toHaveValue('date:asc');
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: 'Limpiar filtros' }).click();
    await expect(order).toHaveValue('default');
    await expect(rows.first()).toContainText('DEMO-1002');
    await page.setViewportSize({ width: 1536, height: 1080 });
  }
});

test('payments show three sections and focused dialogs', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=finance');
  await expect(page.getByRole('heading', { name: 'Pagos', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pagos', exact: true })).toHaveAttribute('href', '/admin/pagos');
  await expect(page.getByRole('button', { name: 'Evidencia de reservas eliminadas' })).toHaveCount(0);
  const sections = page.getByRole('navigation', { name: 'Secciones de pagos' });
  await expect(sections.getByRole('button')).toHaveText(['Proveedores', 'Hoteles', 'Liquidaciones']);
  await expect.poll(() => sections.locator('button > span').evaluateAll((labels) =>
    labels.every((label) => label.getBoundingClientRect().height <= 22),
  )).toBe(true);
  await sections.getByRole('button', { name: 'Hoteles' }).click();
  await expect(sections.getByRole('button', { name: 'Hoteles' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('table', { name: 'Saldos de hoteles por reserva' })).toBeVisible();
  const balances = page.getByRole('region', { name: 'Totales de las cuentas listadas' });
  await expect(balances.getByRole('heading')).toHaveText(['Por cobrar', 'Por pagar', 'Venta neta']);
  const balanceBackgrounds = await balances.locator(':scope > div').evaluateAll((cards) =>
    cards.map((card) => getComputedStyle(card).backgroundColor),
  );
  expect(new Set(balanceBackgrounds).size).toBe(3);
  await expect(balances.locator('[data-tone="total"] strong')).toHaveCSS('color', 'rgb(255, 255, 255)');
  const filters = page.getByRole('region', { name: 'Filtros', exact: true });
  await expect(filters).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(filters.getByRole('combobox', { name: 'Hotel', exact: true })).toHaveCSS('border-top-width', '1px');
  await expect(filters.getByRole('searchbox', { name: 'Buscar en la lista' })).toBeVisible();
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_pagos_desktop.png'), fullPage: true });
  await sections.getByRole('button', { name: 'Proveedores' }).click();
  await expect(page.getByRole('button', { name: 'Registrar pago a proveedor', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pagos realizados', exact: true })).toHaveCount(0);
  await providerRow(page).getByRole('button', { name: 'Pagar', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Navegaciones del Sur' })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Concepto del movimiento', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  const liquidation = page.getByRole('table');
  await expect(liquidation).toHaveCount(1);
  await expect(liquidation.getByRole('columnheader', { name: 'Resultado BAFT', exact: true })).toBeVisible();
  await expect(liquidation.getByText(/DEMO-1000/).first()).toBeVisible();
  await expect(liquidation).not.toContainText('fixture-r');
  await expect(page.getByText('Gestión de saldos de hoteles', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Estado de saldos' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Exportar a Excel', exact: true })).toBeVisible();
  await chooseCatalog(page.getByRole('combobox', { name: 'Hotel', exact: true }), 'Hotel Lago Austral');
  await chooseCatalog(page.getByRole('combobox', { name: 'Excursión', exact: true }), 'Perito Moreno');
  await expect(liquidation.getByText(/DEMO-1000/)).toBeVisible();
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('liquidaciones_baftravel.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await sections.scrollIntoViewIfNeeded();
  const sectionButtons = sections.getByRole('button');
  for (const button of await sectionButtons.all()) await expect(button).toBeInViewport({ ratio: 1 });
  const tops = await sectionButtons.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await sections.getByRole('button', { name: 'Proveedores' }).press('Enter');
  await expect(sections.getByRole('button', { name: 'Proveedores' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('table', { name: 'Pagos a proveedores' })).toBeVisible();
});

test('payment date filters use the excursion day in provider rows and hotel balances', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-10-15T15:00:00Z'));
  await page.goto('/e2e/admin-design?screen=finance');
  const filters = page.getByRole('region', { name: 'Filtros', exact: true });
  const from = filters.getByRole('button', { name: 'Fecha de excursión desde' });
  const to = filters.getByRole('button', { name: 'Fecha de excursión hasta' });
  const calendar = page.getByRole('dialog', { name: 'Elegir fecha' });
  const day = (n: number) => calendar.getByRole('button', { name: new RegExp(`\\b${n} de octubre de 2026`) });
  const chooseRange = async () => {
    await expect(from).toHaveText('DD/MM/AAAA');
    await expect(to).toHaveText('DD/MM/AAAA');
    await from.click();
    await day(1).click();
    await to.click();
    await day(1).click();
    await expect(from).toHaveText('01/10/2026');
    await expect(to).toHaveText('01/10/2026');
  };
  await chooseRange();
  const providers = page.getByRole('table', { name: 'Pagos a proveedores' });
  await expect(providers.locator('tbody tr')).toHaveCount(2);
  await expect(providers).toContainText('DEMO-1000');
  await expect(providers).toContainText('DEMO-1005');
  await expect(providers).not.toContainText('DEMO-1001');
  await filters.screenshot({ path: testInfo.outputPath('proveedores.png') });
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await chooseRange();
  await expect.poll(() => filters.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await filters.screenshot({ path: testInfo.outputPath('hoteles.png') });
  await filters.getByRole('button', { name: 'Por hotel' }).click();
  const hotel = page.locator('.admin-hotel-account-row').filter({ hasText: 'Hotel Lago Austral' });
  await hotel.getByRole('button', { name: 'Ver detalle', exact: true }).click();
  const reservations = page.getByRole('list', { name: 'Reservas del hotel' });
  await expect(reservations.getByRole('listitem')).toHaveCount(1);
  await expect(reservations).toContainText('DEMO-1000');
  await page.getByRole('button', { name: 'Ver liquidación', exact: true }).click();
  await expect(to).toHaveText('01/10/2026');
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(1);
});

test('payment lists show the most recently created reservation first', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const sections = page.getByRole('navigation', { name: 'Secciones de pagos' });
  const rows = page.getByRole('table').locator('tbody tr');
  for (const view of ['Proveedores', 'Liquidaciones']) {
    await sections.getByRole('button', { name: view, exact: true }).click();
    await expect(rows.first()).toContainText('DEMO-1002');
  }
  await sections.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  const hosteria = page.locator('.admin-hotel-account-row').filter({ hasText: 'Hostería del Bosque' });
  await hosteria.getByRole('button', { name: 'Ver detalle', exact: true }).click();
  const hotelDetail = page.getByRole('dialog', { name: 'Detalle financiero' });
  await expect(hotelDetail.getByRole('region', { name: 'Cuenta de Hostería del Bosque' }).getByRole('listitem').first()).toContainText('DEMO-1002');
  await hotelDetail.getByRole('button', { name: 'Cerrar', exact: true }).click();

  await sections.getByRole('button', { name: 'Proveedores', exact: true }).click();
  await expect(rows.first()).toContainText('DEMO-1002');
  await expect(rows.filter({ hasText: 'DEMO-1029' })).toContainText('Saldado');
});

test('payment detail opens from every tab and highlights the movement selected in history', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=finance');
  const sections = page.getByRole('navigation', { name: 'Secciones de pagos' });
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista' });
  const dialog = page.getByRole('dialog', { name: 'Detalle financiero' });
  for (const view of ['Proveedores', 'Hoteles', 'Liquidaciones']) {
    await sections.getByRole('button', { name: view, exact: true }).click();
    await search.fill('DEMO-1001');
    const hotelTrigger = view === 'Hoteles' ? page.getByRole('button', { name: 'Ver detalle', exact: true }) : null;
    if (hotelTrigger) {
      await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
      await hotelTrigger.click();
      await expect(dialog.getByRole('region', { name: 'Cuenta de Patagonia Suites' })).toBeVisible();
    }
    const trigger = page.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1001', exact: true }).first();
    await trigger.click();
    await expect(dialog.getByRole('heading', { name: 'Reserva · DEMO-1001' })).toBeVisible();
    const summary = dialog.getByRole('region', { name: 'Resumen económico' });
    await expect(summary.locator('.settlement-totals dd:first-of-type')).toHaveText([
      /\$\s*138\.000$/, /\$\s*121\.560$/, /\$\s*0$/, /\$\s*8\.540$/,
    ]);
    await expect(summary).toContainText('6,19% de la venta neta');
    await expect(summary).not.toContainText('Comisión bruta de BAFT');
    await expect(summary.locator('.settlement-bar span')).toHaveCount(4);
    if (view === 'Liquidaciones') await dialog.screenshot({ path: testInfo.outputPath('liquidacion-reserva.png') });
    await dialog.getByText('Cobros del pasajero', { exact: true }).click();
    await expect(dialog.getByRole('region', { name: 'Cobros del pasajero' })).toContainText('Recibió: BAFT');
    await expect(dialog.getByRole('region', { name: 'Proveedores', exact: true })).toContainText('Navegaciones del Sur');
    await expect(dialog.getByRole('region', { name: 'Proveedores', exact: true })).toContainText(/Comisión de BAFT\s*32\.000 ARS/);
    await expect(dialog.getByRole('region', { name: 'Proveedores', exact: true })).toContainText(/Saldo por pagar al proveedor\s*105\.000 ARS/);
    await expect(dialog.getByRole('region', { name: 'Hotel · Patagonia Suites' })).toContainText(/Saldo por pagar al hotel\s*16\.560 ARS/);
    await expect(dialog.getByRole('region', { name: 'Comisión de vendedor' })).toContainText(/Saldo por pagar al vendedor\s*0 ARS/);
    await expect(dialog.getByRole('link', { name: 'Abrir reserva' })).toHaveAttribute('href', '/admin/ventas/fixture-r1');
    if (hotelTrigger) {
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await dialog.getByRole('button', { name: 'Volver a la cuenta' }).click();
      await expect(dialog.getByRole('region', { name: 'Cuenta de Patagonia Suites' })).toBeVisible();
      await dialog.getByRole('listitem').filter({ hasText: 'DEMO-1001' }).getByRole('button', { name: 'Ver cobros del pasajero' }).click();
      await expect(dialog.getByText('Cobrado neto')).toBeInViewport();
      await dialog.getByRole('button', { name: 'Volver a la cuenta' }).click();
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(hotelTrigger ?? trigger).toBeFocused();
    await expect(search).toHaveValue('DEMO-1001');
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await sections.getByRole('button', { name: 'Proveedores', exact: true }).click();
  await search.fill('DEMO-1001');
  await providerRow(page).getByRole('button', { name: 'Ver detalle de la reserva DEMO-1001' }).click();
  await expect(dialog.getByText('6,19% de la venta neta')).toBeInViewport();
  expect(await dialog.locator('.finance-detail-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath('liquidacion-reserva-mobile.png') });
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
  await sections.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  await search.fill('DEMO-1031');
  await page.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1031' }).click();
  await expect(dialog.getByRole('region', { name: 'Resumen económico' })).toContainText(/\$\s*117\.440/);
  await expect(dialog.getByRole('region', { name: 'Proveedores', exact: true })).toHaveCount(0);
  await expect(dialog.getByText('Costo del proveedor')).toHaveCount(0);
  await expect(dialog.getByText('Parcial · faltan saldos')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await search.fill('DEMO-1002');
  await page.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1002' }).click();
  await expect(dialog.locator('.settlement-totals [data-part="loss"]')).toContainText(/-\$\s*12\.720/);
  await expect(dialog.locator('.settlement-bar')).toHaveCount(0);
});

test('Adicionales: configura proveedor al crear y valida el porcentaje', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=excursion-create#adicionales-section');
  await expect(page.getByRole('link', { name: 'Adicionales', exact: true })).toHaveAttribute('aria-current', 'location', { timeout: 30000 });
  await page.getByRole('button', { name: 'Agregar adicional', exact: true }).click();
  await page.getByRole('link', { name: 'Ir a Operación y costos' }).click();
  await page.getByRole('button', { name: 'Agregar proveedor', exact: true }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor', exact: true }), 'Guías de la Patagonia');
  const provider = page.getByLabel('Tarifa de Guías de la Patagonia');
  await expect(provider).toHaveValue('usual');
  await expect(page.getByLabel('Tarifa de Navegaciones del Sur')).toHaveCount(0);
  await provider.selectOption('custom');
  const percent = page.getByLabel('Porcentaje a pagar al proveedor (%)');
  await percent.fill('101');
  await expect(page.getByText(/Ingresá un porcentaje de 0 a 100/)).toBeVisible();
  await percent.fill('0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByText(/Ingresá un porcentaje de 0 a 100/)).toHaveCount(0);
  await provider.selectOption('usual');
  await expect(percent).toHaveCount(0);
  await expect(page.locator('.admin-operation-provider').getByRole('button', { name: 'Quitar', exact: true })).toBeEnabled();
});

test('Adicionales: configura proveedores independientes sin vincularlos a la excursión', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=excursion-create#adicionales-section');
  await expect(page.getByRole('link', { name: 'Adicionales', exact: true })).toHaveAttribute('aria-current', 'location', { timeout: 30000 });
  await page.getByRole('button', { name: 'Agregar adicional', exact: true }).click();
  await page.getByLabel('¿Quién presta este servicio?').selectOption('independent');
  const selector = page.getByRole('combobox', { name: 'Agregar proveedor independiente' });
  for (const name of ['Guías de la Patagonia', 'Navegaciones del Sur']) await chooseCatalog(selector, name);
  await page.getByRole('group', { name: 'Guías de la Patagonia' }).getByRole('spinbutton').fill('75.25');
  await expect(page.getByRole('group', { name: 'Navegaciones del Sur' }).getByRole('spinbutton')).toHaveValue('100');
  await expect(page.locator('.admin-operation-provider')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Adicionales: asigna distintos proveedores y porcentajes en una misma excursión', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/admin/counterparties') requests.push(request.url());
  });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/e2e/admin-design?screen=excursion-edit#editor-operations');
  await page.getByRole('button', { name: 'Editar paquete' }).click();
  const tabs = page.locator('.pk-tabs');
  for (const name of ['Guías de la Patagonia', 'Navegaciones del Sur']) {
    await page.getByRole('button', { name: 'Agregar proveedor', exact: true }).click();
    await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor', exact: true }).last(), name);
  }
  await tabs.getByRole('link', { name: 'Adicionales' }).click();
  for (const name of ['Traslado', 'Entrada']) {
    await page.getByRole('button', { name: 'Agregar adicional', exact: true }).click();
    await page.locator('#addon-title').fill(name);
    await page.getByLabel('Precio por reserva', { exact: false }).fill('1000');
  }
  const toggle = page.getByRole('button', { name: /Configurar proveedores por adicional/ });
  await toggle.click();
  const transfer = page.getByRole('region', { name: /1\. Traslado/ });
  const entry = page.getByRole('region', { name: /2\. Entrada/ });
  const guides = transfer.getByRole('group', { name: 'Guías de la Patagonia' });
  const boats = transfer.getByRole('group', { name: 'Navegaciones del Sur' });
  await guides.getByRole('combobox').selectOption('custom');
  await guides.getByRole('spinbutton').fill('80');
  await boats.getByRole('combobox').selectOption('custom');
  await boats.getByRole('spinbutton').fill('70');
  await entry.getByLabel('Tarifa de Navegaciones del Sur').selectOption('custom');
  await expect(toggle).toContainText('2 de 2');
  await tabs.getByRole('link', { name: 'Operación y costos' }).click();
  await expect(page.locator('.admin-operation-provider')).toHaveCount(2);
  await expect(page.locator('.admin-operation-provider').first()).toContainText('En uso: Traslado');
  await expect(page.locator('.admin-operation-provider').last()).toContainText('En uso: Traslado, Entrada');
  await page.setViewportSize({ width: 390, height: 844 });
  await tabs.getByRole('link', { name: 'Adicionales' }).click();
  await toggle.click();
  await expect(guides.getByRole('spinbutton')).toHaveValue('80');
  await expect(boats.getByRole('spinbutton')).toHaveValue('70');
  await expect(entry.getByRole('spinbutton')).toHaveValue('100');
  await entry.getByLabel('Tarifa de Navegaciones del Sur').selectOption('usual');
  await boats.getByRole('combobox').selectOption('usual');
  await expect(guides.getByRole('spinbutton')).toHaveValue('80');
  await expect(toggle).toContainText('1 de 2');
  expect(requests).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Adicionales: lote de tres proveedores para una misma reserva', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=addon-providers');
  await page.getByRole('searchbox', { name: 'Buscar en la lista' }).fill('DEMO-1006');
  const rows = page.getByRole('table').locator('tbody tr');
  await expect(rows).toHaveCount(3);
  for (const checkbox of await rows.getByRole('checkbox').all()) await checkbox.check();
  await page.getByRole('button', { name: 'Pagar selección (3)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Pago a proveedores', exact: true });
  await expect(dialog.locator('.settlement-number')).toHaveText(/188\.750ARS$/);
  await expect(dialog.getByRole('list', { name: 'Subtotales por proveedor' }).getByRole('listitem')).toHaveCount(3);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('Adicionales: configura el porcentaje del proveedor en la excursión', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/e2e/admin-design?screen=excursion-edit#adicionales-section');
  await page.getByRole('button', { name: 'Editar paquete', exact: true }).click();
  await page.locator('.pk-tabs').getByRole('link', { name: 'Operación y costos' }).click();
  await page.getByRole('button', { name: 'Agregar proveedor', exact: true }).click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor', exact: true }), 'Guías de la Patagonia');
  await page.locator('.pk-tabs').getByRole('link', { name: 'Adicionales' }).click();
  await page.getByRole('button', { name: 'Agregar adicional', exact: true }).click();
  await page.locator('#addon-title').fill('Traslado');
  await page.getByLabel('Precio por reserva', { exact: false }).fill('1000');
  await page.getByLabel('Tarifa de Guías de la Patagonia').selectOption('custom');
  await page.getByLabel('Porcentaje a pagar al proveedor (%)').fill('80');
  const panel = page.getByRole('region', { name: 'Configuración del proveedor' });
  await expect(panel).toContainText(/Proveedor · 80%.*800.*Ganancia BAFT · 20%.*200/);
  await panel.getByRole('link', { name: 'Ir a Operación y costos' }).click();
  const editor = page.locator('.admin-operation-provider');
  await expect(editor).toContainText('En uso: Traslado');
  await expect(editor.getByRole('combobox', { name: 'Proveedor', exact: true })).toBeDisabled();
  await expect(editor.getByRole('button', { name: 'Quitar', exact: true })).toBeDisabled();
});

test('Adicionales: el filtro de proveedores aísla los costos de cada servicio', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=addon-providers');
  const filter = page.getByRole('combobox', { name: 'Adicionales', exact: true });
  await filter.fill('Traslado');
  await page.getByRole('option', { name: 'Traslado', exact: true }).click();
  await filter.press('Escape');
  const rows = page.getByRole('table').locator('tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Guías de la Patagonia');
  await expect(rows.locator('[data-tone="payable"]')).toContainText(/80\.000/);
  await rows.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1006' }).click();
  const dialog = page.getByRole('dialog', { name: 'Detalle financiero' });
  await expect(dialog.locator('.settlement-shares [data-part="provider"] dd:last-child')).toHaveText([/63\.750/, /45\.000/, /80\.000/]);
  await expect(dialog.locator('.settlement-shares [data-part="result"]')).toContainText('41.250');
  await expect(dialog.getByRole('button', { name: 'Pagar al proveedor', exact: true })).toHaveCount(3);
});

test('Pagos filtra adicionales por nombre en las tres vistas y permite limpiar la selección', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=extras');
  for (const tab of ['Proveedores', 'Hoteles', 'Liquidaciones']) {
    if (tab !== 'Proveedores') await page.getByRole('button', { name: tab, exact: true }).click();
    const filter = page.getByRole('combobox', { name: 'Adicionales', exact: true });
    await filter.fill('trasl');
    await page.getByRole('option', { name: 'Traslado', exact: true }).click();
    await page.getByRole('option', { name: 'Entrada al parque', exact: true }).click();
    await filter.press('Escape');
    await expect(filter).toHaveValue('2 seleccionados');
    const rows = page.getByRole('table').locator('tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('DEMO-1006');
    await expect(rows).toContainText('+ Traslado');
    await expect(rows).toContainText('+ Entrada al parque');
    await page.getByRole('button', { name: 'Limpiar filtros' }).click();
    await expect(filter).toHaveValue('Todos');
  }
});

test('proveedores, hoteles, liquidaciones y detalle móvil concilian el 20% de la venta neta', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=extras');
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista' });
  const row = page.getByRole('table').locator('tbody tr');
  await search.fill('DEMO-1006');
  await expect(row.locator('.provider-amounts strong')).toContainText(/ARS\s*220\.000$/);
  await expect(row.locator('[data-tone="gain"]')).toContainText(/ARS\s*44\.000$/);
  await expect(row.locator('[data-tone="payable"]')).toContainText(/ARS\s*176\.000$/);
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por reserva', exact: true }).click();
  await search.fill('DEMO-1006');
  await expect(row.locator('[data-side="payable"] dd')).toHaveText(/ARS\s*17\.600$/);
  await expect(row.locator('[data-side="receivable"] dd')).toHaveText(/ARS\s*0$/);
  await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  await search.fill('DEMO-1006');
  await expect(row.locator('[data-label="Venta neta"]')).toHaveText(/^ARS\s*220\.000$/);
  await expect(row.locator('[data-label="Proveedores"] [data-tone="payable"]')).toContainText(/ARS\s*176\.000/);
  await expect(row.locator('[data-label="Resultado BAFT"] strong')).toHaveText(/ARS\s*26\.400$/);
  await expect(row.locator('[data-label="Resultado BAFT"]')).toContainText('12% neto');
  await expect(page.getByRole('article', { name: 'Resultado BAFT' }).locator('strong')).toHaveText(/ARS\s*26\.400$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await row.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1006' }).click();
  const summary = page.getByRole('region', { name: 'Resumen económico' });
  await expect(summary.locator('.settlement-totals dd:first-of-type')).toHaveText([
    /\$\s*220\.000$/, /\$\s*193\.600$/, /\$\s*0$/, /\$\s*26\.400$/,
  ]);
  await expect(summary.locator('.settlement-shares dd:first-of-type')).toHaveText(['', '', '', '100%', '80%', '20%', '8%', '']);
  await expect(summary.locator('.settlement-shares dd:last-child')).toHaveText([/\$\s*140\.000$/, /\$\s*35\.000$/, /\$\s*45\.000$/, /\$\s*220\.000$/, /-\$\s*176\.000$/, /\$\s*44\.000$/, /-\$\s*17\.600$/, /\$\s*26\.400$/]);
  await expect(summary.locator('[data-part="component"] dt')).toHaveText([/Importe base/, /Traslado/, /Entrada al parque/]);
  await expect(summary.locator('.settlement-bar span')).toHaveCount(3);
  expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('liquidation: plus del referido y operaciones desde desglose y detalle móvil', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=extras');
  await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Buscar en la lista' }).fill('DEMO-1004');
  await expect(page.locator('.liquidation-vendor-bonus')).toContainText(/44\.000.*8\.800.*52\.800/);
  await page.getByRole('button', { name: 'Ver desglose de la reserva DEMO-1004' }).click();
  const breakdown = page.locator('.liquidation-breakdown');
  const input = page.getByLabel('Importe del movimiento', { exact: true });
  for (const [label, value] of [['Pagar al proveedor', '352.000'], ['Cobrar al hotel', '396.000'], ['Compensar', '8.800'], ['Pagar saldo al hotel', '8.800'], ['Pagar al vendedor', '52.800']]) {
    await breakdown.getByRole('button', { name: label, exact: true }).click();
    await expect(input).toHaveValue(value);
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(breakdown).toBeVisible();
  }
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1004' }).click();
  const shares = page.locator('.settlement-shares');
  await expect(shares.locator('[data-part="bonus"] dd:last-child')).toHaveText(/-\$\s*8\.800$/);
  await expect(shares.locator('[data-part="bonus"] dd:last-child')).toHaveCSS('color', 'rgb(178, 35, 61)');
  const pay = page.getByRole('dialog').getByRole('button', { name: 'Pagar al vendedor' });
  await pay.click();
  await expect(input).toHaveValue('52.800');
  await input.fill('20.000');
  await expect(page.getByRole('dialog')).toContainText(/Saldo restante:.*32\.800/);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(pay).toBeInViewport();
  expect(await page.locator('.finance-detail-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('liquidation cards summarize the state, search and hotel selected in filters', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1080 });
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  const filters = page.getByRole('region', { name: 'Filtros', exact: true });
  const state = filters.getByRole('combobox', { name: 'Estado de liquidación' });
  const reset = filters.getByRole('button', { name: 'Limpiar filtros' });
  const totals = page.getByRole('region', { name: 'Saldos de las liquidaciones listadas' });
  const result = totals.getByRole('article', { name: 'Resultado BAFT' });
  const cards = totals.getByRole('article');
  const table = page.getByRole('table', { name: 'Liquidaciones BAFT' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(32);
  await expect(page.getByRole('heading', { name: /^(Reservas|Resultado BAFT|Canal WhatsApp|Canal Front)$/ })).toHaveCount(0);
  await expect(reset).toHaveCount(0);
  await expect(cards).toHaveCount(4);
  await expect(totals.getByRole('button')).toHaveCount(0);
  await expect(result.locator('strong')).toHaveCSS('font-size', '18px');
  await expect(result).toContainText('Parcial · 31 de 32 reservas');
  await expect(result.locator('strong')).toHaveText(/ARS\s*372\.500$/);
  const colors = await totals.locator('[data-tone]').evaluateAll(items => items.map(item => getComputedStyle(item).backgroundColor));
  expect(new Set(colors).size).toBe(4);
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('liquidaciones.png') });
  const review = totals.getByRole('article', { name: /Reservas por revisar/ });
  const reviewCount = Number(await review.locator('strong').textContent());
  expect(reviewCount).toBeGreaterThan(0);
  await state.selectOption('review');
  await expect(rows).toHaveCount(reviewCount);
  await expect(result.locator('strong')).toHaveText(/ARS\s*363\.960$/);
  await expect(result).toContainText('Parcial · 30 de 31 reservas');
  await expect(state).toHaveValue('review');
  await state.selectOption('all');
  await expect(state).toHaveValue('all');
  await expect(rows).toHaveCount(32);
  await state.selectOption('receivable');
  await expect(totals.getByRole('article', { name: /Por cobrar a hoteles/ })).toContainText('ARS');
  await state.selectOption('all');
  await chooseCatalog(filters.getByRole('combobox', { name: 'Hotel', exact: true }), 'Patagonia Suites');
  const search = filters.getByRole('searchbox');
  await search.fill('DEMO-1001');
  const payments = totals.getByRole('article', { name: /Por pagar ahora/ });
  await state.selectOption('payable');
  await expect(state).toHaveValue('payable');
  await expect(rows).toHaveCount(1);
  await expect(payments.locator('strong')).toHaveText(/ARS\s*121\.560/);
  await expect(result.locator('strong')).toHaveText(/ARS\s*8\.540$/);
  await expect(result).toContainText('1 reserva');
  await expect(result).not.toContainText('Parcial');
  await expect(payments.locator('b')).toHaveText([/ARS\s*105\.000/, /ARS\s*16\.560/, /ARS\s*0/]);
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 980 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const region of [filters, totals]) expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width === 390) await page.screenshot({ path: testInfo.outputPath('liquidaciones-mobile.png'), fullPage: true });
  }
  await reset.click();
  await expect(state).toHaveValue('all');
  await expect(search).toHaveValue('');
  await expect(rows).toHaveCount(32);
  await expect(reset).toHaveCount(0);
});

test('liquidation shows the hotel, providers and seller with correct amounts and recorded payments', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista' });
  const rows = page.getByRole('table').locator('tbody tr');
  await search.fill('DEMO-1001');
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('columnheader')).toHaveText(['Fecha de reserva', 'Fecha de excursión', 'Reserva / pasajeros', 'Excursión / canal', 'Venta neta', 'Proveedores', 'Hotel', 'Vendedor', 'Resultado BAFT', 'Acciones']);
  await expect(rows.locator('.admin-liquidation-amount strong')).toHaveText([/ARS\s*138\.000$/, /ARS\s*8\.540$/]);
  await expect(rows.locator('[data-label="Resultado BAFT"]')).toContainText('6,19% neto');
  await expect(rows.locator('td[data-label="Venta neta"] strong')).toHaveCSS('font-weight', '700');
  const providerCell = rows.locator('td[data-label="Proveedores"]');
  await expect(providerCell.locator('strong')).toHaveCSS('font-weight', '700');
  await expect(rows.locator('[data-label="Vendedor"] .liquidation-status')).toHaveCount(0);
  const due = providerCell.locator('[data-tone="payable"]');
  const gross = providerCell.locator('[data-tone="gain"]');
  await expect(providerCell.locator('.liquidation-status')).toHaveCount(0);
  await expect(due).toContainText(/Por pagar al proveedor: ARS\s*105\.000$/);
  await expect(due).toHaveCSS('color', 'rgb(189, 40, 61)');
  await expect(gross).toContainText(/Ganancia bruta BAFT: ARS\s*32\.000$/);
  await expect(gross).toHaveCSS('color', 'rgb(32, 91, 192)');
  await expect(rows.first()).toContainText('Patagonia Suites');
  const outgoing = rows.locator('[title^="Por pagar al hotel:"]');
  const incoming = rows.locator('[title^="Por cobrar al hotel:"]');
  await expect(outgoing).toContainText(/ARS\s*16\.560/);
  await expect(incoming).toContainText(/ARS\s*0$/);
  expect(await outgoing.evaluate(el => getComputedStyle(el).color)).not.toBe(await incoming.evaluate(el => getComputedStyle(el).color));
  await expect(rows.first()).toContainText('Vendedor de prueba');
  const details = page.getByRole('button', { name: 'Ver desglose de la reserva DEMO-1001' });
  await details.click();
  const hotel = page.getByRole('region', { name: 'Hotel de la reserva' });
  const vendor = page.getByRole('region', { name: 'Vendedor de la reserva' });
  const provider = page.getByRole('region', { name: 'Proveedores de la reserva' });
  await expect(hotel).toContainText('Transferencia · 12%');
  await expect(hotel.locator('.liquidation-amount')).toHaveText([/Por pagar al hotel: ARS\s*16\.560/, /Por cobrar al hotel: ARS\s*0$/]);
  await expect(hotel).not.toContainText(/Compensado|a favor|Retenido|Entregado/);
  await expect(provider).toContainText('16.000 ARS por pasajero');
  await expect(provider).toContainText('Pago parcial');
  await expect(provider.locator('article').first().locator('.liquidation-amount')).toHaveText([/Por pagar: ARS\s*105\.000/, /Pagado: ARS\s*1\.000/]);
  await expect(vendor).toContainText('5%');
  await expect(vendor.locator('.liquidation-status')).toBeVisible();
  await expect(vendor.locator('.liquidation-amount')).toHaveText([/Pagado: ARS\s*6\.900/]);
  await expect(vendor.locator('.liquidation-amount')).toHaveAttribute('title', /· \d{2}\/\d{2}\/\d{4}/);
  await page.getByRole('table').screenshot({ path: testInfo.outputPath('desglose.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.liquidation-breakdown').screenshot({ path: testInfo.outputPath('desglose_movil.png') });
  await page.getByRole('button', { name: 'Ocultar desglose de la reserva DEMO-1001' }).click();
  await search.fill('DEMO-1000');
  await page.getByRole('button', { name: 'Ver desglose de la reserva DEMO-1000' }).click();
  await expect(hotel.locator('.liquidation-status')).toHaveText('Por cobrar');
  await expect(hotel.locator('[data-tone="receivable"]')).toContainText(/ARS\s*43\.000/);

  await search.fill('DEMO-1030');
  await expect(due).toContainText(/ARS\s*88\.000$/);
  await expect(due).toHaveCSS('color', 'rgb(189, 40, 61)');
  await expect(gross).toContainText(/ARS\s*32\.000$/);
  await expect(providerCell.locator('.liquidation-status')).toHaveCount(0);
  await search.fill('DEMO-1029');
  await expect(due).toContainText(/ARS\s*0$/);
  await expect(gross).toContainText(/ARS\s*32\.000$/);
  await expect(providerCell.locator('.liquidation-status')).toHaveCount(0);
  await search.fill('DEMO-1031 sin proveedor');
  await expect(rows).toHaveCount(1);
  await expect(providerCell).toHaveText('Sin proveedor');
  await expect(rows.locator('td[data-label="Resultado BAFT"] strong')).toHaveText(/ARS\s*117\.440$/);
  const result = page.getByRole('article', { name: 'Resultado BAFT' });
  await expect(result.locator('strong')).toHaveText(/ARS\s*117\.440$/);
  await expect(result).not.toContainText('Parcial');
  await page.getByRole('button', { name: 'Ver desglose de la reserva DEMO-1031' }).click();
  await expect(provider).toContainText('Sin proveedor');
  await expect(provider.locator('.liquidation-status')).toHaveCount(0);
  await search.fill('DEMO-1007');
  await expect(providerCell).toContainText('Por revisar');
  await expect(gross).toHaveCount(0);
  await expect(providerCell.locator('.liquidation-status')).toHaveCount(0);
  await expect(result.locator('strong')).toHaveText('ARS · Por revisar');
  await expect(result).toContainText('1 reserva sin calcular');
});

test('payment lists search live and liquidation keeps matching reservations together', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=finance');
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista', exact: true });
  const rows = page.getByRole('table').locator('tbody tr');
  await search.fill('NAVEGACIONES demo-1000');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('DEMO-1000');
  await search.fill('MOVIMIENTO DEMO-1001 1000,00');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('[title="Ganancia bruta BAFT"]')).toContainText(/ARS\s*32\.000$/);
  await search.fill('DEMO-1001 32000 pendiente de pago');
  await expect(rows).toHaveCount(1);

  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  const balance = page.locator('.admin-hotel-balance-metrics > div').first().locator('strong');
  const previousBalance = await balance.textContent();
  await search.fill('lago.austral DEMO-1000');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Hotel Lago Austral');
  await expect(balance).not.toHaveText(previousBalance ?? '');
  await page.getByRole('button', { name: 'Limpiar búsqueda' }).click();
  await expect(search).toBeFocused();
  await expect(balance).toHaveText(previousBalance ?? '');

  await page.getByRole('button', { name: 'Liquidaciones', exact: true }).click();
  await search.fill('guias WHATSAPP');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Navegaciones del Sur');
  await expect(rows.first()).toContainText('Guías de la Patagonia');
  await expect(rows.first()).toContainText('Seleccioná un único proveedor');
  await expect(page.getByText('1 reserva encontrada', { exact: true })).toBeVisible();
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
    else {
      await expect(page.locator('.admin-finance-metrics')).toBeVisible();
      await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
      await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
      await page.locator('.admin-hotel-account-row[data-currency="ARS"]').filter({ hasText: 'Hotel Lago Austral' }).getByRole('button', { name: 'Ver detalle', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Detalle financiero' });
      await expect(dialog.getByRole('region', { name: 'Saldos de la cuenta' })).toContainText('Importe parcial · Por revisar');
      await expect(dialog.locator('[data-tone="net"] dd').first()).toHaveText('Por revisar');
      const missingCurrency = dialog.getByRole('listitem').filter({ hasText: 'DEMO-1000' });
      await expect(missingCurrency).toContainText('Sin moneda válida');
    }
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
  await providerRow(page).getByRole('button', { name: 'Pagar', exact: true }).click();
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
  await providerRow(page).getByRole('button', { name: 'Pagar', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Pago a proveedor', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Navegaciones del Sur' })).toBeVisible();
  await expect(dialog.locator('.settlement-card')).toContainText('Reserva #DEMO-1001 · Pasajero de prueba 2');
  await expect(dialog.locator('.settlement-avatar img')).toHaveAttribute('src', /\/images\/reservation-andes\.webp$/);
  await expect.poll(() => dialog.locator('.settlement-avatar img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const amount = dialog.getByRole('textbox', { name: 'Importe del movimiento', exact: true });
  await expect(amount).toHaveValue('105.000');
  const save = dialog.getByRole('button', { name: 'Registrar pago', exact: true });
  await amount.fill('106000');
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(save).toBeDisabled();
  await amount.fill('');
  await amount.pressSequentially('100000,50');
  await expect(amount).toHaveValue('100.000,50');
  await expect(dialog).toContainText(/Saldo restante: \$\s*4\.999,50/);
  await dialog.getByRole('button', { name: 'Usar saldo completo' }).click();
  await expect(amount).toHaveValue('105.000');
  await expect(save).toBeEnabled();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await providerRow(page).getByRole('button', { name: 'Ver detalle de la reserva DEMO-1001' }).click();
  await expect(dialog.getByRole('button', { name: 'Anular pago', exact: true })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  const hotelRow = (name: string) => page.locator('.admin-hotel-account-row').filter({ hasText: name });
  await hotelRow('Hostería del Bosque').getByRole('button', { name: 'Pagar', exact: true }).click();
  const hotelPayment = page.getByRole('dialog', { name: 'Pago a hotel', exact: true });
  await expect(hotelPayment).toContainText('Hostería del Bosque · ARS');
  await expect(hotelPayment.getByRole('checkbox', { name: 'Seleccionar DEMO-1000', exact: true })).toHaveCount(0);
  await hotelPayment.getByRole('checkbox', { name: 'Seleccionar DEMO-1002', exact: true }).check();
  await expect(hotelPayment.getByRole('textbox', { name: 'Importe de DEMO-1002', exact: true })).toHaveValue('2.620');
  await hotelPayment.getByRole('checkbox', { name: 'Seleccionar todas las visibles' }).check();
  await expect(hotelPayment.locator('li[data-selected="true"]')).toHaveCount(await hotelPayment.getByRole('listitem').count());
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  const lago = hotelRow('Hotel Lago Austral');
  await lago.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await expect(dialog).toContainText('Hotel Lago Austral · ARS');
  await dialog.getByRole('checkbox', { name: 'Seleccionar DEMO-1000', exact: true }).check();
  const receiptAmount = dialog.getByRole('textbox', { name: 'Importe de DEMO-1000', exact: true });
  await expect(receiptAmount).toHaveValue('43.000');
  await expect(dialog.getByRole('button', { name: 'Registrar cobro', exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Medio del movimiento' }).locator('option[value=card]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await lago.getByRole('button', { name: 'Ver detalle', exact: true }).click();
  const hotelDetail = page.getByRole('dialog', { name: 'Detalle financiero' });
  const account = hotelDetail.getByRole('region', { name: 'Cuenta de Hotel Lago Austral' });
  await account.getByRole('listitem').filter({ hasText: 'DEMO-1000' }).getByRole('button', { name: 'Registrar entrega del hotel', exact: true }).click();
  await expect(hotelDetail).toBeHidden();
  await expect(amount).toHaveValue('43.000');
  await expect(dialog.locator('.settlement-card')).toContainText('DEMO-1000');
  await expect(dialog.locator('.settlement-avatar')).toHaveText('HL');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(account).toBeVisible();
  await account.getByRole('button', { name: 'Historial', exact: true }).click();
  await expect(account).toContainText('Pago de hotel a BAFT');
  await expect(account).not.toContainText('Pago a proveedor');
  await account.getByRole('button', { name: 'Ver detalle de pago de hotel a baft' }).click();
  await expect(hotelDetail.getByRole('button', { name: 'Ir al movimiento seleccionado' })).toBeVisible();
  await hotelDetail.getByRole('button', { name: 'Volver a la cuenta' }).click();
  await expect(account.getByRole('button', { name: 'Historial', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('catalog input text stays clear of both icons inside payment dialogs', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/e2e/admin-design?screen=finance');
    await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
    await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator('.admin-hotel-account-row').filter({ hasText: 'Hotel Lago Austral' }).getByRole('button', { name: 'Compensar', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const hotel = dialog.locator('.settlement-card h3');
    const reservation = dialog.getByRole('combobox', { name: 'Reserva del movimiento', exact: true });

    await expect(hotel).toHaveText('Hotel Lago Austral');
    await expect(reservation).toHaveCSS('padding-left', '36px');
    await expect(reservation).toHaveCSS('padding-right', '32px');
    await expect(reservation).toHaveCSS('text-overflow', 'ellipsis');
    await reservation.fill('demo-1003');
    await expect(reservation).toHaveCSS('padding-left', '36px');
    await expect(reservation).toHaveCSS('padding-right', '32px');
    const option = page.getByRole('listbox').getByRole('option', { name: /DEMO-1003.*Safari náutico/ });
    await expect(option).toBeVisible();
    await option.click();
    await expect(reservation).toHaveValue(/DEMO-1003.*Safari náutico/);
    await expect(hotel).toHaveText('Hotel Lago Austral');
  }
});

test('hotel receipt selects filtered reservations, allows partial amounts, and expands to the entire hotel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  const excursion = page.getByRole('combobox', { name: 'Excursión', exact: true });
  await chooseCatalog(excursion, 'Perito Moreno');
  const hotel = page.locator('.admin-hotel-account-row').filter({ hasText: 'Hotel Lago Austral' });
  await hotel.getByRole('button', { name: 'Cobrar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cobro a hotel', exact: true });
  const choices = dialog.getByRole('list', { name: 'Reservas del movimiento' });
  const confirm = dialog.getByRole('button', { name: /^Registrar (\d+ )?cobros?$/ });
  await expect(confirm).toBeInViewport();
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(choices.getByRole('listitem')).toHaveCount(3);
  await expect(dialog.getByRole('combobox', { name: 'Medio del movimiento' })).toHaveValue('cash');
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'Seleccionar todas las visibles' }).check();
  const total = dialog.getByRole('complementary', { name: 'Resumen del cobro' });
  await expect(total).toContainText('3 reservas seleccionadas');
  await expect(total.locator('.settlement-number')).toHaveText(/\$\s*259\.000ARS$/);
  const amount = dialog.getByRole('textbox', { name: 'Importe de DEMO-1000', exact: true });
  await amount.fill('43001');
  await expect(confirm).toBeDisabled();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await amount.fill('42.999,50');
  await expect(confirm).toBeEnabled();
  await expect(total).toContainText('258.999,50');
  await dialog.getByRole('checkbox', { name: 'Ver todas las excursiones' }).check();
  await dialog.getByRole('searchbox', { name: 'Buscar reservas' }).fill('DEMO-1006');
  await expect(choices.getByRole('listitem')).toHaveCount(1);
  await dialog.getByRole('checkbox', { name: 'Seleccionar DEMO-1006', exact: true }).check();
  await expect(total).toContainText('4 reservas seleccionadas');
  await expect(dialog).toContainText('3 seleccionadas fuera de la vista');
  await dialog.getByRole('button', { name: 'Ver seleccionadas' }).click();
  await expect(choices.getByRole('listitem')).toHaveCount(4);
  await expect(amount).toHaveValue('42.999,50');
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(excursion).toHaveValue('Perito Moreno');
});

test('financial detail keeps hotel filters when returning and exposes commission and movement editors', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  const lago = page.locator('.admin-hotel-account-row').filter({ hasText: 'Hotel Lago Austral' });
  await lago.getByRole('button', { name: 'Ver detalle', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Detalle financiero' });
  const summary = dialog.getByRole('region', { name: 'Saldos de la cuenta' });
  await expect(summary).toContainText('El hotel le debe a BAFT');
  const query = dialog.getByRole('searchbox', { name: 'Buscar reservas' });
  await query.fill('DEMO-1000');
  const filter = dialog.getByLabel('Saldo', { exact: true });
  await filter.selectOption('receivable');
  await dialog.getByRole('button', { name: 'Ver detalle de la reserva DEMO-1000', exact: true }).click();
  await dialog.getByRole('button', { name: 'Editar comisión', exact: true }).click();
  await dialog.getByLabel('Medios para calcular la comisión').selectOption('split');
  await expect(dialog.getByLabel('Parte de la venta neta (%)').first()).toHaveValue('50');
  await expect(dialog.getByText(/Comisión vigente:/)).toHaveCount(2);
  await expect(dialog.getByLabel('Condición en transferencia', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Revisar cambios' })).toBeDisabled();
  await dialog.getByLabel('Motivo de la corrección').fill('Comisión corregida');
  await expect(dialog.getByRole('button', { name: 'Revisar cambios' })).toBeEnabled();
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancelar edición' }).click();
  await dialog.getByRole('button', { name: 'Volver a la cuenta' }).click();
  await expect(query).toHaveValue('DEMO-1000');
  await expect(filter).toHaveValue('receivable');
  await dialog.getByRole('button', { name: 'Historial' }).click();
  await dialog.getByRole('button', { name: 'Ver detalle de pago de hotel a baft' }).first().click();
  await dialog.getByRole('button', { name: 'Editar movimiento', exact: true }).first().click();
  await dialog.getByLabel('Distribución del pago').selectOption('percent');
  await expect(dialog.getByLabel('Porcentaje de Efectivo')).toHaveValue('50');
  await expect(dialog.getByLabel('Porcentaje de Transferencia')).toHaveValue('50');
});

test('payment grouping keeps filtered amounts and opens actions on the correct reservations', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/e2e/admin-design?screen=finance');
  const filters = page.getByRole('region', { name: 'Filtros', exact: true });
  const search = filters.getByRole('searchbox');
  const byReservation = filters.getByRole('button', { name: 'Por reserva', exact: true });
  const rows = page.getByRole('table').locator('tbody tr');
  const dialog = page.getByRole('dialog');
  await expect(byReservation).toHaveAttribute('aria-pressed', 'true');
  await expect(filters.getByRole('button', { name: 'Exportar a Excel' })).toBeVisible();
  await search.fill('DEMO-1001');
  await expect(rows).toHaveCount(1);
  const total = rows.locator('[data-label="Montos"] .provider-amounts > strong:first-child');
  await expect(total).toHaveAttribute('title', 'Total de la reserva');
  await expect(total).toHaveText(/ARS\s*138\.000$/);
  await expect(total).toHaveCSS('color', 'rgb(0, 0, 0)');
  const gain = rows.locator('[title="Ganancia bruta BAFT"]');
  const pending = rows.locator('[title="Por pagar"]');
  await expect(rows.locator('[data-label="Montos"]')).not.toContainText('Pagado');
  await expect(rows.locator('[data-label="Estado"]')).toHaveText('Pendiente de pago');
  await expect(gain).toContainText(/ARS\s*32\.000$/);
  await expect(gain).toHaveCSS('color', 'rgb(32, 91, 192)');
  await expect(total).toHaveCSS('font-weight', '700');
  await expect(pending).toContainText(/ARS\s*105\.000$/);
  await expect(pending).toHaveCSS('color', 'rgb(189, 40, 61)');
  await expect(rows.getByRole('button')).toHaveText(['', '']);
  await filters.getByRole('button', { name: 'Por proveedor' }).click();
  await expect(filters).toContainText('1 proveedor encontrado');
  await expect(total).toHaveAttribute('title', 'Total acumulado de las reservas');
  await expect(total).toHaveText(/ARS\s*138\.000$/);
  await expect(gain).toContainText(/ARS\s*32\.000$/);
  await filters.getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(byReservation).toHaveAttribute('aria-pressed', 'true');
  await filters.getByRole('button', { name: 'Por proveedor' }).click();
  await expect(rows).toHaveCount(2);
  await expect(filters).toContainText('2 proveedores encontrados');
  const groupedProvider = rows.filter({ hasText: 'Navegaciones del Sur' });
  await expect(groupedProvider.locator('[data-label="Estado"]')).toContainText('Aún no habilitado (1)');
  await expect(groupedProvider.locator('[data-label="Montos"]')).toContainText('Importe parcial');
  await expect(groupedProvider.locator('[data-tone="gain"]')).toContainText(/ARS\s*928\.000$/);
  await page.screenshot({ path: testInfo.outputPath('proveedores-agrupados.png') });
  await rows.getByRole('button', { name: 'Pagar a Navegaciones del Sur' }).click();
  await expect(dialog).toContainText('Navegaciones del Sur');
  await expect(dialog).not.toContainText('Guías de la Patagonia');
  await expect(dialog).not.toContainText('DEMO-1007');
  await expect(dialog).not.toContainText('DEMO-1030');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await rows.getByRole('button', { name: 'Ver reservas de Navegaciones del Sur' }).click();
  await providerRow(page).getByRole('checkbox').check();
  await rows.getByRole('button', { name: 'Pagar selección de Navegaciones del Sur (1)' }).click();
  await expect(dialog.locator('.batch-rows li[data-selected=true]')).toHaveCount(1);
  await expect(dialog.locator('.batch-rows li[data-selected=true]')).toContainText('DEMO-1001');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await byReservation.click();
  await expect(providerRow(page).getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await expect(byReservation).toHaveAttribute('aria-pressed', 'true');
  await filters.getByRole('button', { name: 'Por hotel' }).click();
  await search.fill('DEMO-1002');
  await expect(filters).toContainText('1 hotel encontrado');
  await expect(rows.locator('.admin-hotel-account-net')).toHaveAttribute('title', 'Total acumulado de las reservas');
  await byReservation.click();
  await expect(filters).toContainText('1 reserva encontrada');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('DEMO-1002');
  await expect(rows.locator('.admin-hotel-account-net')).toHaveAttribute('title', 'Total de la reserva');
  await expect(rows.locator('.admin-hotel-account-net')).not.toContainText('Venta neta');
  await expect(rows.locator('.admin-hotel-account-net strong')).toHaveText(/ARS\s*156\.000$/);
  await expect(page.locator('.admin-hotel-balance-metrics [data-tone="total"] strong')).toHaveText(/ARS\s*156\.000$/);
  await expect(rows.locator('[data-side="payable"] dd')).toHaveText(/ARS\s*2\.620$/);
  for (const action of ['Cobrar', 'Pagar']) {
    await rows.getByRole('button', { name: action }).click();
    await expect(dialog.locator('.settlement-card')).toContainText('DEMO-1002');
    await dialog.getByRole('button', { name: 'Editar selección de reservas' }).click();
    await expect(dialog.locator('li[data-selected="true"]')).toHaveCount(1);
    await expect(dialog.getByRole('checkbox', { name: 'Seleccionar DEMO-1002' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
  }
  await rows.getByRole('button', { name: 'Compensar' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Reserva del movimiento' })).toHaveValue(/DEMO-1002/);
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await rows.getByRole('button', { name: 'Ver detalle' }).click();
  await expect(dialog.getByRole('heading', { name: 'Reserva · DEMO-1002' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await readyForScreenshot(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator('.admin-sidebar')).toBeHidden();
  await expect(rows.locator('.admin-hotel-account-net strong')).toHaveText(/ARS\s*156\.000$/);
  await page.screenshot({ path: testInfo.outputPath('hotel-reserva-mobile.png'), fullPage: true, animations: 'disabled' });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await filters.getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(search).toHaveValue('');
  await expect(byReservation).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Proveedores', exact: true }).click();
  await search.fill('DEMO-1001');
  await expect(rows).toHaveCount(1);
  await readyForScreenshot(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('proveedor-reserva-mobile.png'), fullPage: true });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('provider payment table offers one selection and confirms amounts grouped by supplier', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const table = page.getByRole('table', { name: 'Pagos a proveedores' });
  await expect(page.getByRole('table')).toHaveCount(1);
  await expect(table.getByRole('columnheader')).toHaveText(['Fecha de reserva', 'Fecha de excursión', 'Reserva / pasajeros', 'Excursión / canal', 'Proveedor', 'Montos', 'Estado', 'Acciones']);
  const totals = page.getByRole('region', { name: 'Totales de proveedores listados' });
  await expect(totals.getByRole('heading')).toHaveText(['Por pagar ahora', 'Pagado', 'Sin realizar o por revisar']);
  await expect(totals).toContainText('1 sin realizar · 2 por revisar');
  await expect(providerRow(page, 'DEMO-1007').getByRole('checkbox')).toBeDisabled();
  await expect(providerRow(page, 'DEMO-1007').locator('[data-label="Estado"]')).toContainText('Por revisar');
  await expect(providerRow(page, 'DEMO-1029').locator('[data-label="Estado"]')).toHaveText('Saldado');
  await expect(providerRow(page, 'DEMO-1029').locator('[data-tone="gain"]')).toContainText(/ARS\s*32\.000$/);
  await expect(providerRow(page, 'DEMO-1029').locator('[title="Por pagar"]')).toContainText(/ARS\s*0$/);
  await expect(providerRow(page, 'DEMO-1029')).not.toContainText(',00');
  await expect(providerRow(page, 'DEMO-1029').getByRole('checkbox')).toBeDisabled();
  await expect(providerRow(page, 'DEMO-1030').locator('[data-label="Estado"]')).toHaveText('Aún no habilitado');
  await expect(providerRow(page, 'DEMO-1030').getByRole('checkbox')).toBeDisabled();
  await providerRow(page).getByRole('checkbox').check();
  await providerRow(page, 'DEMO-1002', 'Guías de la Patagonia').getByRole('checkbox').check();
  const paySelected = page.getByRole('button', { name: 'Pagar selección (2)' });
  await expect(paySelected.locator('svg')).toBeVisible();
  await expect(page.locator('.admin-provider-selection')).toContainText(/251\.000/);
  await paySelected.click();
  const dialog = page.getByRole('dialog', { name: 'Pago a proveedores', exact: true });
  await expect(dialog.locator('.settlement-number')).toHaveText(/251\.000ARS$/);
  const groups = dialog.getByRole('list', { name: 'Subtotales por proveedor' });
  await expect(groups.getByRole('heading', { name: 'Guías de la Patagonia' })).toBeVisible();
  await expect(groups.getByRole('heading', { name: 'Navegaciones del Sur' })).toBeVisible();
  await expect(groups).toContainText('105.000');
  await expect(groups).toContainText('146.000');
  await expect(groups).not.toContainText(',00');
  await expect(dialog.getByRole('button', { name: 'Editar selección de reservas' })).toHaveCount(0);
  await dialog.getByRole('textbox', { name: 'Importe de DEMO-1001' }).fill('100000');
  await expect(groups).toContainText('100.000');
  await expect(dialog.getByRole('button', { name: 'Cambiar', exact: true })).toHaveCount(0);
  await expect(dialog.locator('.settlement-number')).toHaveText(/246\.000ARS$/);
  await expect(dialog.getByRole('button', { name: 'Registrar 2 pagos' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Buscar en la lista' });
  const amounts = totals.locator('strong');
  await search.fill('DEMO-1002');
  await expect(page.getByRole('button', { name: 'Pagar selección', exact: false })).toHaveCount(0);
  await expect(amounts).toHaveText([/ARS\s*146\.000$/, /ARS\s*0$/, '0']);
  await search.fill('DEMO-1001');
  await expect(amounts).toHaveText([/ARS\s*105\.000$/, /ARS\s*1\.000$/, '0']);
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor', exact: true }), 'Navegaciones del Sur');
  await expect(amounts).toHaveText([/ARS\s*105\.000$/, /ARS\s*1\.000$/, '0']);
  await chooseCatalog(page.getByRole('combobox', { name: 'Excursión', exact: true }), 'El Chaltén');
  await expect(table.locator('tbody tr')).toHaveCount(0);
  await expect(totals).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Estado', exact: true }).locator('option')).toHaveCount(1);
  await chooseCatalog(page.getByRole('combobox', { name: 'Excursión', exact: true }), 'Todas');
  await search.clear();
  await page.getByRole('combobox', { name: 'Estado', exact: true }).selectOption('settled');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(amounts).toHaveText([/ARS\s*0$/, /ARS\s*178\.000$/, '0']);
  await page.getByRole('combobox', { name: 'Moneda de pagos' }).selectOption('USD');
  await expect(page.getByRole('combobox', { name: 'Proveedor', exact: true })).toHaveValue('Navegaciones del Sur');
  await expect(page.getByRole('combobox', { name: 'Estado', exact: true })).toHaveValue('all');
  await expect(table.locator('tbody tr')).toHaveCount(0);
  await expect(totals).toHaveCount(0);
});

test('hotel balances filter by hotel and excursion and the detail uses the same scope', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance');
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  const rows = page.locator('.admin-hotel-account-row');
  const hotelFilter = page.getByRole('combobox', { name: 'Hotel', exact: true });
  const excursionFilter = page.getByRole('combobox', { name: 'Excursión', exact: true });
  await chooseCatalog(hotelFilter, 'Hotel Lago Austral');
  await expect(rows).toHaveCount(1);
  const receivable = rows.first().locator('[data-side="receivable"] dd');
  const total = await receivable.innerText();
  await chooseCatalog(excursionFilter, 'El Chaltén');
  await expect(rows).toHaveCount(1);
  await expect(receivable).not.toHaveText(total);
  await expect(rows.first().locator('td[data-label="Excursión / canal"]')).toContainText('El Chaltén');
  await expect(rows.first().locator('td[data-label="Reserva / pasajeros"] strong')).toHaveText('3 reservas');
  await expect(rows.first().locator('td[data-label="Reserva / pasajeros"] p')).toHaveText('6 pasajeros');
  await expect(rows.first().locator('.admin-hotel-account-net strong')).toHaveText(/ARS\s*360\.000$/);
  await rows.first().getByRole('button', { name: 'Ver detalle', exact: true }).click();
  const detail = page.getByRole('dialog', { name: 'Detalle financiero' });
  await expect(detail.locator('[data-tone="receivable"] dd').first()).toHaveText(await receivable.innerText());
  await expect(detail.getByRole('list', { name: 'Reservas del hotel' })).toContainText('DEMO-1006');
  await expect(detail.getByRole('list', { name: 'Reservas del hotel' })).not.toContainText('DEMO-1000');
  await detail.getByRole('button', { name: 'Historial', exact: true }).click();
  await expect(detail.getByRole('region', { name: 'Historial', exact: true })).not.toContainText('DEMO-1000');
  await detail.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await chooseCatalog(excursionFilter, 'Todas');
  await expect(receivable).toHaveText(total);
});

test('hotel balances lead to the matching settlement and offsets stay with the same hotel', async ({ page }, testInfo) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const balanceTab = page.getByRole('button', { name: 'Hoteles', exact: true });
  const row = page.locator('.admin-hotel-account-row').filter({ hasText: 'Hotel Lago Austral' });
  await balanceTab.click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  const table = page.getByRole('table', { name: 'Saldos por hotel' });
  await expect(table.locator('.admin-hotel-account-row')).toHaveCount(3);
  await expect(table.getByRole('columnheader')).toHaveText(['Fecha de reserva', 'Fecha de excursión', 'Reserva / pasajeros', 'Excursión / canal', 'Hotel', 'Monto', 'Estado', 'Acciones']);
  await expect(row.locator('td[data-label="Fecha de excursión"]')).toContainText(/\d{2}\/\d{2}\/\d{4} – \d{2}\/\d{2}\/\d{4}/);
  await expect(row.locator('td[data-label="Excursión / canal"]')).toContainText('4 excursiones');
  await expect(row.locator('td[data-label="Monto"]')).toContainText('Por cobrar');
  await expect(row.locator('td[data-label="Monto"]')).toContainText('Por pagar');
  for (const label of ['Cobrar', 'Pagar', 'Compensar', 'Ver detalle']) {
    const action = row.getByRole('button', { name: label, exact: true });
    await expect(action).toHaveAttribute('title', label);
    await expect(action.locator('svg')).toBeVisible();
    await expect(action).toHaveText('');
  }
  const colors = await row.getByRole('button').evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).color));
  expect(new Set(colors).size).toBe(4);
  await expect(row).toContainText('Ambos tienen saldo pendiente');
  await expect(page.getByRole('combobox', { name: 'Estado', exact: true }).locator('option[value="settled"]')).toHaveCount(0);
  await expect(table).not.toContainText('Estancia del Sur');
  const hotelDetail = page.getByRole('dialog', { name: 'Detalle financiero' });
  await page.getByRole('combobox', { name: 'Estado', exact: true }).selectOption('pending');
  await expect(row.locator('.admin-hotel-account-net strong')).toHaveText(/ARS\s*1\.590\.000$/);
  await row.getByRole('button', { name: 'Ver detalle', exact: true }).click();
  const summary = hotelDetail.getByRole('region', { name: 'Saldos de la cuenta' });
  await expect(summary.locator('[data-tone="net"] dd').first()).toHaveText(/ARS\s*436\.000$/);
  await expect(summary).toContainText('A favor de BAFT');
  await expect(page.locator('.admin-hotel-accounts tbody tr')).toHaveCount(3);
  await expect(hotelDetail.getByRole('button', { name: 'Copiar alias de Hotel Lago Austral' })).toBeVisible();
  await readyForScreenshot(page);
  await hotelDetail.screenshot({ path: testInfo.outputPath('admin_pagos_detalle_hotel.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(hotelDetail.getByRole('button', { name: 'Cerrar', exact: true })).toBeInViewport();
  await expect.poll(() => hotelDetail.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await hotelDetail.getByRole('button', { name: 'Ver liquidación', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Liquidaciones BAFT', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Hotel', exact: true })).toHaveValue('Hotel Lago Austral');
  await expect(page.getByRole('button', { name: 'Compensar', exact: true })).toHaveCount(0);
  await balanceTab.click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  await row.getByRole('button', { name: 'Compensar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Compensación con hotel', exact: true })).toBeVisible();
  await expect(dialog.locator('.settlement-card h3')).toHaveText('Hotel Lago Austral');
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Reserva del movimiento', exact: true }), 'demo-1003', 'DEMO-1003');
  const pairedReservation = dialog.getByRole('combobox', { name: 'Reserva a compensar', exact: true });
  await pairedReservation.fill('demo-1001');
  await expect(page.getByText('No hay coincidencias.', { exact: true })).toBeVisible();
  await pairedReservation.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Medio del movimiento', exact: true })).toHaveCount(0);
  await expect(dialog).toContainText('sin movimiento de dinero');
  await chooseCatalog(pairedReservation, 'demo-1000', 'DEMO-1000');
  await expect(dialog.getByRole('textbox', { name: 'Importe del movimiento' })).toHaveValue('17.400');
  await readyForScreenshot(page);
  await page.screenshot({ path: testInfo.outputPath('admin_pagos_liquidacion_dialog.png'), fullPage: true });
});

test('batch payment expands an individual payment, preserves partial amounts and resets on supplier change', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/e2e/admin-design?screen=finance');
  await providerRow(page).getByRole('button', { name: 'Pagar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Importe del movimiento').fill('90.000,25');
  await dialog.getByRole('button', { name: 'Editar selección de reservas' }).click();
  const list = dialog.getByRole('list', { name: 'Reservas del movimiento' });
  const summary = dialog.getByRole('complementary', { name: 'Resumen del pago' });
  const amount = dialog.getByLabel('Importe de DEMO-1001');
  const submit = dialog.getByRole('button', { name: /^Registrar/ });
  const search = dialog.getByRole('searchbox');
  await expect(amount).toHaveValue('90.000,25');
  await expect(summary).toContainText('14.999,75');
  await expect(dialog.getByRole('checkbox', { name: 'Seleccionar todas las visibles' })).toHaveJSProperty('indeterminate', true);
  await search.fill('#DEMO-1004 acompañante');
  await list.getByRole('checkbox').check();
  await expect(summary).toContainText('2 reservas seleccionadas');
  await expect(dialog).toContainText('1 seleccionada fuera de la vista');
  await search.clear();
  await expect(amount).toHaveValue('90.000,25');
  await list.getByRole('button', { name: 'Usar saldo completo' }).click();
  await expect(amount).toHaveValue('105.000');
  await expect(summary).not.toContainText('Saldo restante');
  await list.getByRole('checkbox', { name: 'Seleccionar DEMO-1005' }).check();
  await list.getByRole('checkbox', { name: 'Seleccionar DEMO-1006' }).check();
  await expect(summary).toContainText('4 reservas seleccionadas');
  await readyForScreenshot(page);
  await dialog.screenshot({ path: testInfo.outputPath('proveedor-lote.png'), animations: 'disabled' });
  for (const width of [1440, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 960 : 744 });
    await expect(submit).toBeInViewport({ ratio: 1 });
    for (const area of [dialog, dialog.locator('.settlement-scroll'), list, summary]) {
      expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth), `Ancho ${width}`).toBe(true);
    }
    if (width >= 900) {
      expect((await list.boundingBox())!.x + (await list.boundingBox())!.width).toBeLessThan((await summary.boundingBox())!.x);
      await expect(summary.locator('.settlement-number')).toBeInViewport();
    } else await expect(dialog.locator('.batch-mobile-total')).toBeInViewport();
    if (width === 390) await dialog.screenshot({ path: testInfo.outputPath('proveedor-lote-movil.png') });
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await summary.getByRole('combobox', { name: 'Medio del movimiento' }).selectOption('combined');
  await expect(summary.getByLabel('Importe de Transferencia')).toHaveValue('265.500');
  await expect(submit).toBeEnabled();
  await amount.fill('100000');
  await expect(submit).toBeDisabled();
  await expect(summary).toContainText(/Excedente: \$\s*5\.000/);
  await summary.getByLabel('Distribución del pago').selectOption('percent');
  await summary.getByLabel('Porcentaje de Transferencia').fill('75');
  await summary.getByLabel('Porcentaje de Efectivo').fill('25');
  await amount.fill('80.000,05');
  await expect(submit).toBeEnabled();
  await summary.getByRole('button', { name: 'Agregar nota' }).click();
  await summary.getByLabel('Nota', { exact: true }).fill('Nota de Navegaciones');
  await summary.getByRole('button', { name: 'Adjuntar comprobante' }).click();
  await expect(summary.locator('.settlement-number')).toBeInViewport({ ratio: 1 });
  await expect(summary.locator('.admin-file-label')).toBeInViewport();
  await summary.locator('input[type=file]').setInputFiles({ name: 'recibo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(summary.getByRole('link', { name: 'Ver comprobante' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cambiar', exact: true }).click();
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Cambiar proveedor' }), 'Guías de la Patagonia');
  await expect(dialog.locator('.settlement-card')).toContainText('Guías de la Patagonia');
  await expect(list).not.toContainText('DEMO-1001');
  await expect(summary).toContainText('0 reservas seleccionadas');
  await expect(summary.getByRole('button', { name: 'Agregar nota' })).toBeVisible();
  await expect(summary.getByRole('button', { name: 'Adjuntar comprobante' })).toBeVisible();
  await expect(summary.getByRole('combobox', { name: 'Medio del movimiento' })).toHaveValue('transfer');
  await expect(submit).toBeDisabled();
  await list.getByRole('checkbox', { name: 'Seleccionar DEMO-1002' }).check();
  await expect(summary.locator('.settlement-number')).toContainText('146.000');
  await expect(submit).toBeEnabled();
});

test('batch payments cap reservations at 50 for suppliers or 250 for a hotel including hidden rows', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=large-batch');
  await page.getByRole('button', { name: 'Por proveedor', exact: true }).click();
  await page.getByRole('button', { name: 'Pagar a Navegaciones del Sur' }).click();
  const dialog = page.getByRole('dialog');
  const list = dialog.getByRole('list', { name: 'Reservas del movimiento' });
  for (const limit of [50, 250]) {
    if (limit === 250) {
      await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
      await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
      await page.locator('.admin-hotel-account-row').filter({ hasText: 'Hotel Lago Austral' })
        .getByRole('button', { name: 'Cobrar', exact: true }).click();
    }
    const submit = dialog.getByRole('button', { name: /^Registrar/ });
    await expect(submit).toBeDisabled();
    await dialog.getByRole('searchbox').fill('DEMO-1006');
    await list.getByRole('checkbox').check();
    await dialog.getByRole('searchbox').fill('LOTE-');
    await expect(list.getByRole('listitem')).toHaveCount(251);
    await dialog.getByRole('checkbox', { name: 'Seleccionar todas las visibles' }).click();
    await expect(dialog).toContainText(`${limit} reservas seleccionadas`);
    await expect(list.locator('input:checked')).toHaveCount(limit - 1);
    await expect(list.getByRole('checkbox').last()).toBeDisabled();
    await expect(submit).toBeEnabled();
    await list.getByRole('checkbox').first().uncheck();
    await list.getByRole('checkbox').last().check();
    await dialog.getByRole('checkbox', { name: 'Desmarcar todas las visibles' }).click();
    await expect(dialog).toContainText('1 reserva seleccionada');
    await dialog.getByRole('button', { name: 'Ver seleccionadas' }).click();
    await expect(list).toContainText('DEMO-1006');
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
  }
});

test('batch hotel payments switch account, alias and reservations within one currency', async ({ page }, testInfo) => {
  await page.goto('/e2e/admin-design?screen=finance&legacy=currencies');
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.getByRole('button', { name: 'Por hotel', exact: true }).click();
  await page.locator('.admin-hotel-account-row[data-currency="ARS"]').filter({ hasText: 'Hostería del Bosque' }).getByRole('button', { name: 'Pagar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Pago a hotel' });
  const list = dialog.getByRole('list', { name: 'Reservas del movimiento' });
  await list.getByRole('checkbox', { name: 'Seleccionar DEMO-1002' }).check();
  await dialog.getByRole('button', { name: 'Cambiar', exact: true }).click();
  await chooseCatalog(dialog.getByRole('combobox', { name: 'Cambiar hotel' }), 'Hotel Lago Austral');
  await expect(dialog.getByRole('button', { name: 'Copiar alias de Hotel Lago Austral' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Registrar pago' })).toBeDisabled();
  await expect(list).not.toContainText('DEMO-1002');
  await expect(list).not.toContainText('DEMO-1006');
  await dialog.getByRole('checkbox', { name: 'Seleccionar todas las visibles' }).check();
  await expect(dialog.locator('.settlement-number strong')).toHaveText('ARS');
  await expect(dialog.getByRole('button', { name: /^Registrar/ })).toBeEnabled();
  await dialog.screenshot({ path: testInfo.outputPath('hotel-lote.png'), animations: 'disabled' });
});

test('payment modal keeps combined methods, notes and confirmation accessible on small screens', async ({ page }, testInfo) => {
  await page.goto('/e2e/admin-design?screen=finance');
  const trigger = providerRow(page).getByRole('button', { name: 'Pagar', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Registrar pago', exact: true });
  await readyForScreenshot(page);
  await dialog.screenshot({ path: testInfo.outputPath('payment-desktop.png') });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 680 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('combobox', { name: 'Medio del movimiento' })).toHaveCSS('font-size', '14px');
    await expect.poll(() => dialog.locator('.settlement-method').evaluate(el => el.clientWidth)).toBeGreaterThan(200);
    await expect.poll(() => dialog.locator('.settlement-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.screenshot({ path: testInfo.outputPath(`payment-${width}.png`) });
  }
  await dialog.getByRole('combobox', { name: 'Medio del movimiento' }).selectOption('combined');
  await expect(confirm).toBeEnabled();
  await dialog.getByLabel('Distribución del pago').selectOption('percent');
  await dialog.getByLabel('Porcentaje de Transferencia').fill('70');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Porcentaje de Efectivo').fill('30');
  await expect(confirm).toBeEnabled();
  await expect(dialog).toContainText(/73\.500/);
  await dialog.getByRole('button', { name: 'Agregar nota' }).click();
  await dialog.getByRole('textbox', { name: 'Nota' }).fill('Pago combinado');
  await dialog.getByRole('button', { name: 'Editar nota' }).click();
  await dialog.getByRole('button', { name: 'Editar nota' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Nota' })).toHaveValue('Pago combinado');
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await expect.poll(() => dialog.locator('.settlement-scroll').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Hoteles', exact: true }).click();
  await page.locator('.admin-hotel-account-row').filter({ hasText: 'DEMO-1003' }).getByRole('button', { name: 'Pagar', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Copiar alias de Hotel Lago Austral' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Pago a hotel' })).toBeVisible();
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await dialog.screenshot({ path: testInfo.outputPath('hotel-mobile.png'), animations: 'disabled' });
});

test('payment receipts are files only with Spanish controls and no editable URL', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/e2e/admin-design?screen=finance');
  await providerRow(page).getByRole('button', { name: 'Pagar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input[type="url"]')).toHaveCount(0);
  await expect(dialog).not.toContainText(/Enlace al comprobante|Choose File|No file chosen/);
  await dialog.getByRole('button', { name: 'Adjuntar comprobante' }).click();
  const input = dialog.locator('input[type="file"]');
  await expect(input).toHaveCSS('display', 'none');
  await expect(dialog.getByRole('button', { name: 'Seleccionar archivo', exact: true })).toBeVisible();
  await expect(dialog.getByText('PDF, JPG o PNG · Hasta 4 MB por archivo', { exact: true })).toBeVisible();
  const atLimit = Buffer.alloc(4 * 1024 * 1024, ' ');
  atLimit.write('%PDF-1.4\nComprobante de prueba');
  await input.setInputFiles({ name: 'pago_proveedor.pdf', mimeType: 'application/pdf', buffer: atLimit });
  await expect(dialog.getByText('pago_proveedor.pdf', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Ver comprobante' })).toHaveAttribute('href', /^blob:/);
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

test('excursion package: deep links, seven panels, mobile inspector and draft cancellation',async({page},info)=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});
  await page.setViewportSize({width:1672,height:941});
  await page.goto('/e2e/admin-design?screen=excursion-edit#adicionales-section');
  const nav=page.getByRole('navigation',{name:'Secciones de la excursión'});
  const tab=(name:string)=>nav.getByRole('link',{name,exact:true});
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await expect(tab('Adicionales')).toHaveAttribute('aria-current','location');
  await tab('Contenido').click();
  await page.goBack();
  await expect(tab('Adicionales')).toHaveAttribute('aria-current','location');
  await page.goForward();
  await page.reload();
  await expect(tab('Contenido')).toHaveAttribute('aria-current','location');
  for(const [index,name] of ['Información','Contenido','Fechas y salidas','Adicionales','Operación y costos','Publicación','Imágenes'].entries()){
    await tab(name).click();
    await expect(page.locator('.pk-panel')).toHaveAttribute('aria-label',name);
    await page.screenshot({path:info.outputPath(`${index+1}.png`),fullPage:true});
    await expect(page.locator('.pk-panel')).toHaveCount(1);
    if(name==='Publicación') await expect(page.getByRole('columnheader',{name:'Clave'})).toHaveCount(0);
    for(const width of [1366,390,1672]){
      await page.setViewportSize({width,height:width===390?844:941});
      if(name==='Operación y costos'){
        const row=page.locator('.admin-hotel-row').first();
        if(width===390) await expect(row.getByRole('button',{name:'Ver comisiones'})).toBeVisible();
        else {
          await expect(row.locator('.admin-hotel-expand')).toBeHidden();
          await expect(row.locator('.admin-hotel-rates-cell')).toBeVisible();
          expect(await row.evaluate(el=>el.children[1].getBoundingClientRect().left>=el.children[0].getBoundingClientRect().right)).toBe(true);
        }
      }
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth),{message:name+' '+width}).toBeLessThanOrEqual(width);
      if(width===390)await page.screenshot({path:info.outputPath(`mobile-${index+1}.png`),fullPage:true});
    }
  }
  await tab('Adicionales').click();
  await button('Editar paquete').click();
  await page.getByLabel('Buscar adicional').fill('texto');
  await expect(button('Guardar')).toHaveCount(0);
  await button('Agregar adicional').click();
  await page.locator('#addon-title').fill('Traslado de prueba');
  await page.getByLabel('Precio por reserva',{exact:false}).fill('1000');
  await page.screenshot({path:info.outputPath('8.png'),fullPage:true});
  await tab('Información').click();
  await page.locator('#titulo').fill('Otro nombre');
  await page.setViewportSize({width:390,height:844});
  await tab('Adicionales').click();
  await page.getByRole('button',{name:/Traslado de prueba/}).click();
  await expect(page.getByRole('dialog').locator('#addon-title')).toHaveValue('Traslado de prueba');
  await page.keyboard.press('Escape');
  page.once('dialog',d=>d.accept());
  await button('Cancelar').click();
  await expect(button('Editar paquete')).toBeVisible();
  await expect(page.getByText('Traslado de prueba')).toHaveCount(0);
  await expect(page.locator('.pk-banner h1')).toHaveText('Pasarelas del glaciar');
  expect(errors).toEqual([]);
});

test('salidas configuradas: tarifas por mes, historial, cambios individuales y recuperación móvil', async ({page},info)=>{
  await page.goto('/e2e/admin-design?screen=excursion-edit&departures=season#salidas-section');
  const list=page.locator('#configured-departures');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const items=list.locator('.dep-item');
  await expect(items).toHaveCount(265);
  await expect(list.getByRole('checkbox')).toHaveCount(0);
  await button('Editar paquete').click();
  await button('Anteriores').click();
  await expect(items).toHaveCount(1);
  await expect(items.getByRole('button')).toHaveCount(0);
  await list.getByLabel('Mes y año').selectOption('2035-01');
  await expect(items).toHaveCount(31);
  await list.getByRole('checkbox',{name:/Seleccionar enero/}).check();
  await expect(page.locator('.pk-dates button[data-marked=true]')).toHaveCount(31);
  await list.evaluate(element=>element.scrollIntoView({block:'start'}));
  await page.screenshot({path:info.outputPath('salidas.png')});
  await button('Cambiar tarifa').click();
  const drawer=page.locator('.dep-drawer');
  await expect(drawer.locator('option[value=fixed]')).toHaveJSProperty('disabled',true);
  await drawer.getByLabel('Porcentaje (%)').fill('10');
  await expect(drawer.getByText('→ ARS 434.500')).toHaveCount(30);
  await expect(drawer.getByText('→ USD 110')).toHaveCount(1);
  await button('Aplicar al borrador').click();
  await expect(items.first()).toContainText('ARS 434.500');
  await button('Deshacer').click();
  await expect(items.first()).toContainText('ARS 395.000');
  await list.locator('.dep-more summary').click();
  await button('Lunes').click();
  await list.getByRole('button',{name:/Ver \d+ salidas/}).click();
  await expect(items).toHaveCount(5);
  await list.getByLabel('Seleccionar todas las salidas filtradas').check();
  await button('Cambiar tarifa').click();
  await drawer.getByRole('combobox').selectOption('subtract');
  await drawer.getByLabel('Importe (ARS)').fill('395000');
  await expect(button('Aplicar al borrador')).toBeDisabled();
  await drawer.getByLabel('Importe (ARS)').fill('5000');
  await button('Aplicar al borrador').click();
  await expect(items.filter({hasText:'ARS 390.000'})).toHaveCount(5);
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await items.first().evaluate(element=>element.scrollIntoView({block:'center'}));
  await page.screenshot({path:info.outputPath('salidas-mobile.png')});
  await items.first().getByRole('button',{name:/Editar salida/}).click();
  const calendar=page.getByRole('dialog',{name:'Elegir fecha'});
  await button('Ida').click();
  await calendar.getByRole('button',{name:/\b2 de enero de 2035/}).click();
  await expect(drawer.getByRole('alert')).toContainText('Ya existe una salida');
  await expect(button('Aplicar al borrador')).toBeDisabled();
  await button('Ida').click();
  await calendar.getByRole('button',{name:/\b1 de enero de 2035/}).click();
  await drawer.getByLabel('Ciudad de salida').fill('Villa Carlos Paz');
  await button('Aplicar al borrador').click();
  await expect(items.first()).toContainText('Villa Carlos Paz');
  await items.first().getByRole('button',{name:/Eliminar salida/}).click();
  await button('Eliminar 1 salida').click();
  await expect(items).toHaveCount(4);
  await list.locator('.dep-removed summary').click();
  await button('Recuperar').click();
  await expect(items).toHaveCount(5);
  await expect(items.first()).toContainText('Villa Carlos Paz');
  page.once('dialog', dialog=>dialog.accept());
  await button('Cancelar').click();
  await expect(items).toHaveCount(265);
  await expect(items.filter({hasText:'ARS 390.000'})).toHaveCount(0);
});

test('tarifas multimoneda: simula excepciones, evita solapamientos y conserva el borrador', async ({ page }) => {
  await page.goto('/e2e/admin-design?screen=excursion-edit');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Editar paquete').click();
  await page.locator('.pk-tabs').getByRole('link', { name: 'Operación y costos' }).click();
  await button('Agregar proveedor').click();
  await chooseCatalog(page.getByRole('combobox', { name: 'Proveedor', exact: true }), 'Navegaciones', 'Navegaciones del Sur');
  const editor = page.locator('.admin-operation-provider');
  await editor.getByLabel('Comisión de BAFT: tipo').selectOption('percent');
  await editor.getByLabel('Comisión de BAFT: valor').fill('18');
  await button('Todas las monedas').click();
  await button('Agregar tarifa por moneda').click();
  await editor.getByLabel('Tarifa específica 1: valor').fill('20');
  await button('Agregar tarifa por moneda').click();
  await editor.getByLabel('Tarifa específica 2: valor').fill('15');
  await expect(editor.getByRole('group', { name: 'Tarifa específica 2: monedas' }).getByRole('button', { name: 'ARS' })).toBeDisabled();
  await editor.locator('summary').click();
  const simulation = editor.locator('details');
  await expect(simulation).toContainText('Costo proveedor: 800 ARS');
  await simulation.getByRole('combobox').selectOption('USD');
  await expect(simulation).toContainText('Costo proveedor: 850 USD');
  await simulation.getByRole('combobox').selectOption('EUR');
  await expect(simulation).toContainText('Costo proveedor: 820 EUR');
  await editor.getByRole('group', { name: 'Comisión de BAFT: monedas' }).getByRole('button', { name: 'BRL' }).click();
  await expect(simulation).toContainText('Por revisar');
  await page.setViewportSize({ width: 320, height: 900 });
  await expect.poll(() => editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.locator('.pk-tabs').getByRole('link', { name: 'Contenido', exact: true }).click();
  await page.locator('.pk-tabs').getByRole('link', { name: 'Operación y costos' }).click();
  await expect(editor.getByLabel('Tarifa específica 2: valor')).toHaveValue('15');
});

test('excursion package: draft keeps departures, content, costs, categories, files and addon limit',async({page})=>{
  await page.goto('/e2e/admin-design?screen=excursion-edit#salidas-section');
  const tab=(name:string)=>page.locator('.pk-tabs').getByRole('link',{name,exact:true}).click();
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('Editar paquete').click();
  await button('Mes siguiente').click();
  await page.locator('.grid-cols-7 button').first().click();
  await page.locator('#salidas-precio').fill('55000');
  await tab('Contenido');
  await button('Agregar paso').click();
  await page.getByLabel('Título del paso 1').fill('Punto de encuentro');
  await button('Condiciones').click();
  await page.getByLabel('Texto de la condición 1',{exact:true}).fill('Condición revisada');
  await tab('Fechas y salidas');
  await button('Agregar fechas').click();
  await expect(page.getByText('ARS 55.000')).toBeVisible();
  await tab('Información');
  await page.locator('#precio').fill('95000');
  await tab('Fechas y salidas');
  await expect(page.getByText('ARS 55.000')).toBeVisible();
  await tab('Operación y costos');
  await button('Agregar proveedor').click();
  await chooseCatalog(page.getByRole('combobox',{name:'Proveedor',exact:true}),'Navegaciones','Navegaciones del Sur');
  await page.getByLabel('Comisión de BAFT: valor').fill('1200');
  await tab('Publicación');
  await button('Agregar categoría').click();
  await expect(page.getByLabel(/Clave de categoría/)).toHaveCount(0);
  await page.getByLabel('Nombre de categoría 3').fill('Jóvenes');
  await tab('Contenido');
  await expect(page.getByLabel('Texto de la condición 1',{exact:true})).toHaveValue('Condición revisada');
  await expect(page.getByRole('button',{name:/Punto de encuentro/})).toBeVisible();
  await tab('Publicación');
  await expect(page.getByLabel('Nombre de categoría 3')).toHaveValue('Jóvenes');
  await tab('Operación y costos');
  await expect(page.getByLabel('Comisión de BAFT: valor')).toHaveValue('1200');
  await tab('Imágenes');
  const file={name:'foto.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlPAAAAAASUVORK5CYII=','base64')};
  await page.locator('.pk-panel input[type=file]').last().setInputFiles([file,{...file,name:'otra.png'}]);
  await button('Retrasar imagen 1').click();
  await tab('Adicionales');
  await button('Agregar adicional').click();
  await page.locator('#addon-title').fill('Servicio');
  await page.locator('.pk-panel input[type=file]').setInputFiles(file);
  await expect(button('Quitar imagen')).toBeVisible();
  for(let i=1;i<20;i++)await button('Agregar adicional').click();
  await expect(button('Agregar adicional')).toBeDisabled();
  await page.getByLabel('Buscar adicional').fill('Servicio');
  await expect(button('Quitar imagen')).toBeVisible();
  await tab('Imágenes');
  await expect(button('Retrasar imagen 1')).toBeVisible();
});

test('excursion edit shortcut opens the draft and the header follows title, visibility and unsaved changes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/e2e/admin-design?screen=excursion-edit&editar=1');
  const header = page.locator('.pk-banner,.pk-action-anchor');
  const title = page.locator('#titulo');
  const nav = page.getByRole('navigation', { name: 'Secciones de la excursión' });
  await expect(header.getByRole('heading', { name: 'Pasarelas del glaciar' })).toBeVisible();
  await expect(header.locator('img')).toHaveCount(1);
  await expect(header.getByText('Visible en la web', { exact: true })).toBeVisible();
  await expect(header.getByText('Cambios sin guardar')).toHaveCount(0);
  await expect(header.getByRole('link', { name: 'Volver a Excursiones' })).toHaveAttribute('href', '/admin/paquetes');

  await expect(title).toBeEditable();
  await expect(page).toHaveURL(/screen=excursion-edit$/);
  await expect(header.getByRole('button',{name:'Guardar',exact:true})).toHaveCount(0);
  await title.fill('Pasarelas del glaciar al amanecer');
  await expect(header.getByRole('heading', { name: 'Pasarelas del glaciar al amanecer' })).toBeVisible();
  await expect(header.getByText('Cambios sin guardar')).toBeVisible();
  await title.fill('Pasarelas del glaciar');
  await expect(header.getByText('Cambios sin guardar')).toHaveCount(0);

  const publication = nav.getByRole('link', { name: 'Publicación', exact: true });
  await publication.click();
  await expect(publication).toHaveAttribute('aria-current', 'location');
  await page.locator('#visible').click();
  await expect(header.getByText('Oculta al guardar', { exact: true })).toBeVisible();
  await expect(header.getByText('Cambios sin guardar')).toBeVisible();
  await page.locator('#visible').click();
  await expect(header.getByText('Visible en la web', { exact: true })).toBeVisible();
  await expect(header.getByText('Cambios sin guardar')).toHaveCount(0);

  await nav.getByRole('link',{name:'Contenido'}).click();
  await page.getByRole('button',{name:'Incluye / No incluye'}).click();
  const inclusion = page.getByPlaceholder('Ej: Vuelos ida y vuelta');
  await inclusion.fill('Guía bilingüe');
  await inclusion.press('Enter');
  await expect(header.getByText('Cambios sin guardar')).toBeVisible();
  await header.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByLabel('Resultado del formulario de prueba')).toHaveText('Formulario enviado: Pasarelas del glaciar');
});

test('excursion create header submits the form and keeps mobile navigation synchronized', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=excursion-create');
  const header = page.locator('.admin-excursion-header');
  const title = page.locator('#titulo');
  const nav = page.getByRole('navigation', { name: 'Secciones de la excursión' });
  const create = header.getByRole('button', { name: 'Crear excursión', exact: true });
  await expect(header.getByRole('heading', { name: 'Nueva excursión' })).toBeVisible();
  await expect(header.getByText('Sin guardar', { exact: true })).toBeVisible();
  await expect(header.getByText('Visible al crear', { exact: true })).toBeVisible();
  await create.click();
  await expect(page.getByLabel('Resultado del formulario de prueba')).toHaveText('Formulario inválido');

  const name = 'Navegación por el lago entre bosques, glaciares y miradores de la Patagonia';
  await title.fill(name);
  await expect(header.getByRole('heading', { name })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await create.click();
  await expect(page.getByLabel('Resultado del formulario de prueba')).toHaveText(`Formulario enviado: ${name}`);

  const addons = nav.getByRole('link', { name: 'Adicionales', exact: true });
  await addons.click();
  await expect(page).toHaveURL(/#adicionales-section$/);
  await expect(addons).toHaveAttribute('aria-current', 'location');
  const topbarBottom = await page.locator('.admin-topbar').evaluate(element => element.getBoundingClientRect().bottom);
  await expect.poll(() => nav.evaluate((element) => element.getBoundingClientRect().top)).toBe(topbarBottom);
  await page.locator('#imagenes-section').evaluate((element) => element.scrollIntoView({ behavior: 'instant', block: 'start' }));
  await expect(nav.getByRole('link', { name: 'Imágenes', exact: true })).toHaveAttribute('aria-current', 'location');
  expect(await nav.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
});

test('excursion hotel table confirms single and selected hotels and edits their commissions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/e2e/admin-design?screen=excursion-hotels');
  const search = page.getByRole('searchbox', { name: 'Buscar hotel' });
  const hotels = page.getByRole('table', { name: 'Hoteles del directorio' });
  const dialog = page.getByRole('dialog', { name: 'Configurar comisión' });
  const method = dialog.getByRole('combobox', { name: 'Medio de pago' });
  const condition = dialog.getByRole('combobox', { name: 'Condición de comisión' });
  const ruleType = dialog.getByRole('combobox', { name: 'Comisión: tipo' });
  const amount = dialog.getByRole('spinbutton', { name: 'Comisión: valor' });
  const apply = dialog.getByRole('button', { name: 'Aplicar comisión' });
  const result = page.getByLabel('Condiciones de prueba');
  const firstHotel = hotels.getByRole('row').filter({ hasText: 'Hotel Lago Austral' });
  const master = hotels.getByRole('checkbox', { name: 'Seleccionar todos los hoteles activos' });
  const editSelection = page.getByRole('button', { name: 'Editar comisiones', exact: true });
  const confirmSelection = page.getByRole('button', { name: 'Confirmar seleccionados', exact: true });
  const save = page.getByRole('button', { name: 'Guardar excursión de prueba' });

  await expect(page.getByText('Alcance de edición')).toHaveCount(0);
  await expect(firstHotel.getByText('8%', { exact: true })).toBeVisible();
  await expect(firstHotel.getByText('Personalizada')).toHaveCount(3);
  await expect(master).not.toBeChecked();
  await expect(hotels.getByRole('checkbox', { name: 'Seleccionar Estancia del Sur' })).toBeDisabled();
  await expect(editSelection).toBeDisabled();
  const hosteria = hotels.getByRole('row').filter({ hasText: 'Hostería del Bosque' });
  await hosteria.getByRole('button', { name: 'Confirmar hotel Hostería del Bosque' }).click();
  await expect(hosteria).toContainText('Incluido en la excursión');
  await save.click();
  const individual = JSON.parse(await result.textContent() ?? '{}');
  expect(individual.sellerHotelIds).toEqual(['fixture-h3']);
  expect(individual.hotels.map(({ hotelId }: { hotelId: string }) => hotelId)).toEqual(['fixture-h1', 'fixture-h4']);
  await page.getByRole('combobox', { name: 'Tipo de comisión' }).selectOption('inherited');
  await expect(hotels.locator('tbody').getByRole('row')).toHaveCount(2);
  await expect(firstHotel).toHaveCount(0);

  await search.fill('hosteria bosque');
  await search.press('Enter');
  await expect(result).toHaveText(JSON.stringify(individual));
  await hotels.getByRole('checkbox', { name: 'Seleccionar Hostería del Bosque' }).check();
  await search.fill('Patagonia');
  await hotels.getByRole('checkbox', { name: 'Seleccionar Patagonia Suites' }).check();
  await expect(page.getByText('2 hoteles seleccionados', { exact: true })).toBeVisible();
  await expect(page.getByText('1 fuera de los filtros actuales.', { exact: true })).toBeVisible();
  await expect(master).toHaveAttribute('aria-checked', 'mixed');
  await editSelection.click();
  await method.selectOption('deposit');
  await condition.selectOption('custom');
  await ruleType.selectOption('per_person');
  await amount.fill('1500');
  await expect(dialog.getByLabel('Resumen del cambio')).toContainText('2 de 2');
  await apply.click();
  await expect(dialog).toHaveCount(0);

  await master.check();
  await expect(page.getByText('3 hoteles seleccionados', { exact: true })).toBeVisible();
  await master.uncheck();
  await page.getByRole('button', { name: 'Todos', exact: true }).click();
  await expect(master).toBeChecked();
  await confirmSelection.click();
  await expect(confirmSelection).toBeDisabled();
  await editSelection.click();
  await method.selectOption('creditCard');
  const replacement = dialog.getByRole('combobox', { name: /^Condiciones personalizadas/ });
  await expect(replacement).toHaveValue('keep');
  await condition.selectOption('custom');
  await amount.fill('101');
  await apply.click();
  await expect(dialog.getByRole('alert')).toHaveText('Ingresá un porcentaje entre 0 y 100.');
  await amount.fill('12');
  await expect(dialog.getByLabel('Resumen del cambio')).toContainText('2 de 3');
  await apply.click();
  await expect(dialog).toHaveCount(0);
  await search.clear();
  await page.getByRole('combobox', { name: 'Tipo de comisión' }).selectOption('all');
  await expect(hotels.getByRole('row').filter({ hasText: 'Patagonia Suites' }).getByText('12%', { exact: true })).toBeVisible();
  await expect(hosteria.getByText('12%', { exact: true })).toBeVisible();
  await expect(firstHotel.getByText('7%', { exact: true })).toHaveCount(2);

  await editSelection.click();
  await method.selectOption('creditCard');
  await replacement.selectOption('replace');
  await condition.selectOption('custom');
  await amount.fill('12');
  await expect(dialog.getByLabel('Resumen del cambio')).toContainText('1 de 3');
  await apply.click();
  await expect(dialog).toHaveCount(0);
  await expect(firstHotel.getByText('12%', { exact: true })).toBeVisible();

  const single = hotels.getByRole('button', { name: 'Editar comisión de Patagonia Suites' });
  await single.click();
  await expect(dialog.getByText(/Patagonia Suites.*Solo se modifica/)).toBeVisible();
  await method.selectOption('creditCard');
  await expect(amount).toHaveValue('12');
  await ruleType.selectOption('per_booking');
  await dialog.getByRole('combobox', { name: 'Comisión: moneda' }).selectOption('USD');
  await amount.fill('25.50');
  await apply.click();
  await expect(hotels.getByText('25,5 USD por reserva', { exact: true })).toBeVisible();

  await save.click();
  const { hotels: saved, sellerHotelIds: confirmed } = JSON.parse(await result.textContent() ?? '{}');
  expect([...confirmed].sort()).toEqual(['fixture-h1', 'fixture-h2', 'fixture-h3']);
  const percentage = (value: number) => ({ type: 'percent', value, currency: 'ARS' });
  const manualDeposit = { type: 'per_person', value: 1500, currency: 'ARS' };
  expect(saved).toEqual(expect.arrayContaining([
    { hotelId: 'fixture-h1', cash: percentage(8), deposit: percentage(7), creditCard: percentage(12) },
    { hotelId: 'fixture-h2', cash: null, deposit: manualDeposit, creditCard: { type: 'per_booking', value: 25.5, currency: 'USD' } },
    { hotelId: 'fixture-h3', cash: null, deposit: manualDeposit, creditCard: percentage(12) },
    { hotelId: 'fixture-h4', cash: percentage(5), deposit: null, creditCard: null },
  ]));
  expect(saved).toHaveLength(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await single.click();
  await method.selectOption('creditCard');
  await condition.selectOption('default');
  await apply.click();
  await hosteria.getByRole('button', { name: 'Quitar Hostería del Bosque de la excursión' }).click();
  await save.click();
  const updated = JSON.parse(await result.textContent() ?? '{}');
  expect(updated.sellerHotelIds.sort()).toEqual(['fixture-h1', 'fixture-h2']);
  expect(updated.hotels).toEqual(saved.map((hotel: { hotelId: string }) =>
    hotel.hotelId === 'fixture-h2' ? { ...hotel, creditCard: null } : hotel));
});

test('excursion hotel directory expands commission cards on mobile and keeps the editor in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/admin-design?screen=excursion-hotels');
  const row = page.getByRole('row').filter({ hasText: 'Hotel Lago Austral' });
  await expect(page.getByRole('checkbox', { name: 'Seleccionar todos los hoteles activos' })).toBeVisible();
  const details = row.getByRole('button', { name: 'Ver comisiones' });
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(row.getByText('8%', { exact: true })).toBeHidden();
  await details.click();
  await expect(row.getByRole('button', { name: 'Ocultar comisiones' })).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByText('8%', { exact: true })).toBeVisible();
  const edit = row.getByRole('button', { name: 'Editar comisión de Hotel Lago Austral' });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: 'Configurar comisión' });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((element) => element.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(edit).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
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
