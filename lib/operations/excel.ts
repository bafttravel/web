import ExcelJS from 'exceljs';
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import type { ReportSection } from './reports';
import { adminDateLabel, adminReportDate } from '../admin/dates.ts';
import { paymentMoneyFormatter, paymentSections } from '../admin/payments.ts';
import { salesChannelLabel } from '../admin/sales-channels.ts';
import { liquidationPaymentLabels, type BaftravelLiquidationData } from './finance.ts';
import { moneyMethodLabels, paymentPartsTotal } from './payment-allocation.ts';
import { providerRuleLabel } from './reservation-provider.ts';
import { hotelAccountStatusLabels, hotelAccountTotals, type HotelAccount } from './hotel-accounts.ts';
import { groupProviderPayments, providerPaymentStatusLabels, providerPaymentTotals, type ProviderPaymentRow } from './provider-payments.ts';
import { paymentScope, providerFilters, type paymentCurrencyData, type PaymentFilters } from './payment-list.ts';
import { buildHotelAccounts, hotelAccountFilters, parseHotelAccountFilter } from './hotel-accounts.ts';
import { currencyWarning } from './currency.ts';

export type FinanceExcelTemplate = 'proveedores' | 'hoteles' | 'cobros-hoteles' | 'balance' | 'liquidaciones';
export type FinanceExcelRow = Array<string | number | null>;

export async function paymentWorkbook(buckets: ReturnType<typeof paymentCurrencyData>[], filters: PaymentFilters,
  state: string, period: string, allCurrencies: boolean) {
  const { view, party, grouped, query, excursion } = filters;
  const book = new ExcelJS.Workbook();
  for (const data of buckets) {
    const scope = paymentScope(data, filters);
    const { rows, liquidations, hotelRows, count } = scope.visible(state);
    if (allCurrencies && !count) continue;
    const { currency } = data;
    const common = { currency, period, query, excursion, warning: currencyWarning(data.currencyIssues),
      extraNames: (id: string) => scope.reservationInfo.get(id)?.extraNames ?? [] };
    const name = data.counterparties.find(item => item.id === party)?.name;
    let buffer;
    if (view === 'cuentas-hoteles') {
      const ids = new Set(hotelRows.map(account => account.id));
      const accounts = grouped ? hotelRows : buildHotelAccounts(data.counterparties.filter(item => ids.has(item.id)),
        hotelRows.flatMap(account => account.reservations), hotelRows.flatMap(account => account.missingCurrency));
      buffer = await hotelAccountsWorkbook(accounts, {
        ...common, state: hotelAccountFilters[parseHotelAccountFilter(state)], hotel: party ? name || accounts[0]?.name || 'Hotel seleccionado' : '',
      });
    } else if (view === 'proveedores') {
      buffer = await providerPaymentsWorkbook(rows, {
        ...common, grouped, excursion: excursion || 'Todas', provider: party ? name || rows[0]?.name || 'Proveedor seleccionado' : 'Todos',
        state: providerFilters[state as keyof typeof providerFilters] ?? 'Todos',
      });
    } else {
      buffer = await baftravelLiquidationWorkbook(liquidations, { period, currency });
    }
    if (!allCurrencies) return buffer;
    const source = new ExcelJS.Workbook();
    await source.xlsx.load(buffer);
    for (const sheet of source.worksheets) {
      const name = `${currency} · ${sheet.name}`.slice(0, 31);
      const target = book.addWorksheet(name);
      const model = sheet.model;
      // ExcelJS serializes merged ranges as "merges" but reads "mergeCells".
      target.model = Object.assign(model, { name, id: target.id, mergeCells: model.merges });
    }
  }
  if (!book.worksheets.length) book.addWorksheet('Sin resultados').addRow(['Sin resultados para los filtros aplicados']);
  return book.xlsx.writeBuffer();
}

const financeTemplates: Record<FinanceExcelTemplate, { file: string; firstDataRow: number; moneyColumns: number[]; headers: string[] }> = {
  proveedores: {
    file: 'PagosProveedores-06112026194436.xlsx', firstDataRow: 5, moneyColumns: [5],
    headers: ['Proveedor', 'Fecha de excursión', 'Excursión', 'Pasajeros', 'Importe del proveedor', 'Pagado', 'Fecha de pago'],
  },
  hoteles: {
    file: 'PagosHoteles-06112026194256.xlsx', firstDataRow: 5, moneyColumns: [6, 7, 8],
    headers: ['Hotel', 'Pasajeros', 'Adultos', 'Menores', 'Excursión', 'Total de la reserva', 'Comisión por transferencia', 'Comisión por tarjeta', 'Pagado', 'Fecha de pago'],
  },
  'cobros-hoteles': {
    file: 'PagosDeHotelesABaftravel-06112026194138.xlsx', firstDataRow: 5, moneyColumns: [6, 7, 8, 9],
    headers: ['Hotel', 'Pasajeros', 'Adultos', 'Menores', 'Excursión', 'Total de la reserva', 'Cobrado por el hotel', 'Comisión en efectivo', 'Importe esperado', 'Recibido', 'Fecha de recepción'],
  },
  balance: {
    file: 'BalancesHotelesBaftravel-07112026145954.xlsx', firstDataRow: 8, moneyColumns: [7, 8, 9],
    headers: ['Hotel', 'Pasajeros', 'Adultos', 'Menores', 'Fecha de excursión', 'Excursión', 'A pagar por BAFT', 'A cobrar por BAFT', 'Saldo'],
  },
  liquidaciones: {
    file: 'LiquidacionesBaftravel-07112026150010.xlsx', firstDataRow: 5, moneyColumns: [8, 9, 10, 13, 14, 15, 16, 19, 20, 21, 23, 24, 26],
    headers: ['Fecha de excursión', 'Pasajeros', 'Correo', 'Teléfono', 'Excursión', 'Proveedores', 'Canal', 'Venta neta', 'Costo proveedores', 'Resultado BAFT', 'Reserva',
      'Hotel', 'Comisión hotel', 'Pagado al hotel', 'Por pagar al hotel', 'Por cobrar al hotel',
      'Vendedor', 'Condición vendedor', 'Comisión vendedor', 'Pagado al vendedor', 'Por pagar al vendedor', 'Estado del vendedor', 'Adicionales',
      'Comisión habitual vendedor', 'Porcentaje plus', 'Plus BAFT', 'Nombres de adicionales'],
  },
};

function paymentNumberFormat(value: number, symbol = '') {
  const pattern = Number.isInteger(value) ? '#,##0' : '#,##0.00';
  const prefix = symbol ? `"${symbol}"` : '';
  return `${prefix}${pattern};[Red]-${prefix}${pattern}`;
}

/** Populate the supplied finance workbook, retaining the original layout. */
export async function financeTemplateWorkbook(
  template: FinanceExcelTemplate,
  rows: FinanceExcelRow[],
  options: { period: string; currency: string; balanceTotals?: { payable: number; receivable: number; balance: number }; details?: ReportSection[] },
) {
  const config = financeTemplates[template];
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.read(createReadStream(resolve(process.cwd(), 'ejemplos', config.file)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

    const legacyTitles = { hoteles: 'Pagos a hoteles', 'cobros-hoteles': 'Pagos de hoteles a BAFT', balance: 'Balance Hoteles' };
    const title = template in legacyTitles ? legacyTitles[template as keyof typeof legacyTitles]
      : paymentSections.find((section) => section.id === template)?.label ?? template;
    const fallback = workbook.addWorksheet(title);
    fallback.getCell('A1').value = title;
    fallback.getCell('A1').font = { bold: true, size: 14 };
    const headings = fallback.getRow(config.firstDataRow - 1);
    headings.values = config.headers;
    headings.font = { bold: true };
    config.headers.forEach((header, index) => { fallback.getColumn(index + 1).width = Math.max(20, header.length + 4); });
    if (template === 'balance') {
      fallback.getCell('D4').value = 'Total a pagar';
      fallback.getCell('E4').value = 'Total a cobrar';
      fallback.getCell('F4').value = 'Saldo';
      fallback.getRow(4).font = { bold: true };
    }
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error(`La plantilla ${config.file} no contiene una hoja`);

  sheet.getCell('A2').value = options.period;
  if (template === 'liquidaciones') {
    const headings = sheet.getRow(config.firstDataRow - 1);
    headings.values = config.headers;
    headings.font = { bold: true };
    config.headers.forEach((header, index) => {
      const column = sheet.getColumn(index + 1);
      column.width = Math.max(column.width ?? 0, header.length + 4);
    });
    sheet.getCell('A3').value = `Moneda: ${options.currency}`;
    sheet.views = [{ state: 'frozen', ySplit: config.firstDataRow - 1 }];
    sheet.autoFilter = { from: { row: config.firstDataRow - 1, column: 1 }, to: { row: config.firstDataRow - 1, column: config.headers.length } };
  }
  if (template === 'balance' && options.balanceTotals) {
    const totals = options.balanceTotals;
    sheet.getCell(5, 4).value = totals.payable / 100;
    sheet.getCell(5, 5).value = totals.receivable / 100;
    sheet.getCell(5, 6).value = totals.balance / 100;
  }

  const columnCount = sheet.columnCount;
  const originalRowCount = sheet.rowCount;
  const prototype = sheet.getRow(config.firstDataRow);
  const styles = Array.from({ length: columnCount }, (_, index) => structuredClone(prototype.getCell(index + 1).style));
  const rowHeight = prototype.height;
  for (let rowNumber = config.firstDataRow; rowNumber <= originalRowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    for (let column = 1; column <= columnCount; column++) row.getCell(column).value = null;
  }

  const currencySymbols: Record<string, string> = { ARS: '$', USD: 'US$', BRL: 'R$', EUR: '€' };
  const symbol = currencySymbols[options.currency] ?? options.currency;
  const rowsToWrite: FinanceExcelRow[] = rows.length ? rows : [['Sin resultados para los filtros aplicados']];
  for (const [index, values] of rowsToWrite.entries()) {
    const row = sheet.getRow(config.firstDataRow + index);
    if (rowHeight) row.height = rowHeight;
    for (let column = 1; column <= columnCount; column++) {
      const cell = row.getCell(column);
      cell.style = structuredClone(styles[column - 1] ?? {});
      const value = values[column - 1] ?? null;
      cell.value = value;
      if (config.moneyColumns.includes(column) && typeof value === 'number') cell.numFmt = paymentNumberFormat(value, symbol);
    }
  }
  const firstUnusedRow = config.firstDataRow + rowsToWrite.length;
  const trailingRows = Math.max(0, sheet.rowCount - firstUnusedRow + 1);
  if (trailingRows) sheet.spliceRows(firstUnusedRow, trailingRows);
  if (template === 'balance') {
    for (const column of [4, 5, 6]) {
      const cell = sheet.getCell(5, column);
      if (typeof cell.value === 'number') cell.numFmt = paymentNumberFormat(cell.value, symbol);
    }
  }

  if (options.details) addReportSheets(workbook, options.details, true);
  return workbook.xlsx.writeBuffer();
}

function providerServiceRows(row: Pick<ProviderPaymentRow, 'reservationCode' | 'excursion' | 'name' | 'services'>, currency: string) {
  return row.services?.map(service => ({
    Reserva: row.reservationCode, Excursión: row.excursion, Proveedor: row.name, Moneda: currency,
    Servicio: service.label, 'Incluye con tarifa habitual': service.includedExtras?.join(' · ') ?? '',
    'Importe original': service.base, 'Venta neta': service.net,
    'Porcentaje al proveedor': service.percent === null ? (service.cost === null ? 'Por revisar' : 'Tarifa fija') : `${service.percent}%`,
    Costo: service.cost ?? 'Por revisar', 'Ganancia bruta BAFT': service.cost === null ? 'Por revisar' : service.net - service.cost,
  })) ?? [];
}

export function baftravelLiquidationWorkbook(reservations: BaftravelLiquidationData['reservations'], { period, currency }: { period: string; currency: string }) {
  const review = (amount: number | null) => amount === null ? 'Por revisar' : amount;
  const major = (amount: number | null) => amount === null ? 'Por revisar' : amount / 100;
  const rows = reservations.map(({ date, reservationCode, customerName, people, email, phone, excursion, providers, channel, total, extras, extraNames, providerCost, commission, commissionReviewReason, hotel, vendor }) => [
    date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(date), `${customerName || 'Sin informar'} x ${people}`, email, phone, excursion,
    providers.map(({ name }) => name).join(' · ') || 'Sin proveedor', salesChannelLabel(channel), major(total), major(providerCost),
    commissionReviewReason ?? major(commission), reservationCode,
    hotel?.name ?? 'Sin hotel', hotel && major(hotel.amount), hotel && major(hotel.paid), hotel && major(hotel.payable), hotel && major(hotel.receivable),
    vendor?.name ?? 'Sin vendedor', vendor?.rate ? providerRuleLabel({ ...vendor.rate, currency: vendor.currency }) : null,
    vendor && (vendor.currency === currency ? major(vendor.amount) : 'Consultar moneda en Vendedores'),
    vendor && (vendor.currency === currency ? major(vendor.paid) : 'Consultar moneda en Vendedores'),
    vendor && (vendor.currency === currency ? major(vendor.payable) : 'Consultar moneda en Vendedores'),
    vendor && (vendor.status === 'waiting' ? 'Pendiente de devengar' : liquidationPaymentLabels[vendor.status]),
    major(extras), vendor && major(vendor.baseCommission), vendor && `${vendor.bonusPercent}%`, vendor && major(vendor.bonusAmount),
    extraNames?.join(' · ') ?? '',
  ]);
  const details: ReportSection[] = [
    { title: 'Proveedores', rows: reservations.flatMap((row) => row.providers.map((provider) => ({
      Reserva: row.reservationCode, Excursión: row.excursion, Proveedor: provider.name, Moneda: currency,
      'Regla de comisión BAFT': provider.rule ? providerRuleLabel(provider.rule) : provider.services?.length ? 'Por adicional' : 'Por revisar', 'Comisión de BAFT': review(provider.commission), Costo: review(provider.amount),
      Servicios: provider.services?.map(s => `${s.label}${s.percent === null ? '' : ` · ${s.percent}% al proveedor`}`).join(' / ') ?? '',
      Pagado: review(provider.paid), 'Por pagar': review(provider.payable),
      Estado: provider.status === 'waiting' ? 'Servicio sin realizar' : liquidationPaymentLabels[provider.status],
      'Fecha de último pago': provider.paymentDate ?? '',
      'Pago excedente por revisar': provider.paymentExcess || '',
    }))) },
    { title: 'Hoteles', rows: reservations.flatMap((row) => row.hotel ? [{
      Reserva: row.reservationCode, Excursión: row.excursion, Hotel: row.hotel.name, Moneda: currency,
      Condiciones: row.hotel.rates.map(({ method, rule, share }) =>
        `${moneyMethodLabels[method]}: ${providerRuleLabel(rule)}${share !== null && share !== paymentPartsTotal ? ` (${share / 100} % de la venta neta)` : ''}`).join(' · '),
      Comisión: review(row.hotel.amount), Retenido: review(row.hotel.retained), Pagado: review(row.hotel.paid),
      'Compensado al hotel': review(row.hotel.compensatedPayable), 'Por pagar al hotel': review(row.hotel.payable),
      'Cobrado por el hotel': review(row.hotel.collected), 'Entregado a BAFT': review(row.hotel.received),
      'Compensado a BAFT': review(row.hotel.compensatedReceivable), 'Por cobrar al hotel': review(row.hotel.receivable),
      Estado: liquidationPaymentLabels[row.hotel.status],
      'Fecha de último pago': row.hotel.paymentDate ?? '', 'Fecha de última entrega': row.hotel.receiptDate ?? '',
      'Pago excedente por revisar': row.hotel.paymentExcess || '', 'Entrega excedente por revisar': row.hotel.receiptExcess || '',
    }] : []) },
    { title: 'Vendedores', rows: reservations.flatMap((row) => row.vendor ? [{
      Reserva: row.reservationCode, Excursión: row.excursion, Vendedor: row.vendor.name, Moneda: row.vendor.currency,
      Condición: row.vendor.rate ? providerRuleLabel({ ...row.vendor.rate, currency: row.vendor.currency }) : 'Sin informar',
      Comisión: review(row.vendor.amount), Pagado: review(row.vendor.paid), 'Saldo de comisión': review(row.vendor.payable),
      Estado: row.vendor.status === 'waiting' ? 'Pendiente de devengar' : liquidationPaymentLabels[row.vendor.status],
      'Fecha de pago': row.vendor.paymentDate ?? '',
      'Comisión base': review(row.vendor.baseCommission), 'Porcentaje plus': `${row.vendor.bonusPercent}%`,
      'Ganancia bruta para el plus': row.vendor.bonusPercent ? review(row.vendor.bonusBase) : '',
      'Plus BAFT': review(row.vendor.bonusAmount),
    }] : []) },
  ];
  const services = reservations.flatMap(row => row.providers.flatMap(provider =>
    providerServiceRows({ reservationCode: row.reservationCode, excursion: row.excursion, name: provider.name, services: provider.services }, currency)));
  if (services.length) details.push({ title: 'Servicios por proveedor', rows: services });
  return financeTemplateWorkbook('liquidaciones', rows, { period, currency, details });
}

export function hotelAccountsWorkbook(accounts: HotelAccount[], { currency, state, query, warning, hotel, excursion, period, extraNames = () => [] }: {
  extraNames?: (id: string) => string[];
  currency: string; state: string; query: string; warning: string; hotel?: string; excursion?: string; period?: string;
}) {
  const totals = hotelAccountTotals(accounts);
  const money = paymentMoneyFormatter(currency);
  const reviewAmount = (amount: number, needsReview: boolean) => needsReview && amount === 0 ? 'Por revisar' : amount;
  return excelWorkbook([
    { title: 'Resumen por hotel', rows: accounts.map((account) => ({
      Hotel: account.name,
      'Hotel debe a BAFT': reviewAmount(account.receivable, account.receivableNeedsReview),
      'BAFT debe al hotel': reviewAmount(account.payable, account.payableNeedsReview),
      'Saldo neto': account.status === 'review' ? 'Por revisar' : account.receivable - account.payable,
      Estado: hotelAccountStatusLabels[account.status],
      Alias: account.paymentAlias ?? '',
      'Venta neta': account.netSale ?? 'Por revisar',
      'Datos de venta': account.saleIncomplete ? (account.netSale === null ? 'Por revisar' : 'Importe parcial') : '',
      Adicionales: [...new Set([...account.reservations, ...account.missingCurrency].flatMap(row => extraNames(row.reservationId)))].join(' · '),
    })) },
    { title: 'Detalle por reserva', rows: accounts.flatMap((account) => {
      const reservations = account.reservations.map((row) => ({
        Hotel: account.name, Reserva: row.reservationCode, 'Fecha de excursión': row.date, Excursión: row.excursion,
        'Hotel debe a BAFT': row.receiptStatus === 'review' ? 'Por revisar' : row.receivable,
        'BAFT debe al hotel': row.provisional ? 'Por revisar' : row.payable,
        'Pago excedente por revisar': row.paymentExcess || '', 'Entrega excedente por revisar': row.receiptExcess || '',
        'Venta neta': row.netSale ?? 'Por revisar',
        Adicionales: extraNames(row.reservationId).join(' · '),
      }));
      return reservations.concat(account.missingCurrency.map((row) => ({
        Hotel: account.name, Reserva: row.reservationCode, 'Fecha de excursión': row.date, Excursión: row.excursion,
        'Hotel debe a BAFT': 'Sin moneda válida', 'BAFT debe al hotel': 'Sin moneda válida',
        'Pago excedente por revisar': '', 'Entrega excedente por revisar': '',
        'Venta neta': 'Sin moneda válida',
        Adicionales: extraNames(row.reservationId).join(' · '),
      })));
    }) },
  ], {
    Moneda: currency, Estado: state, Hotel: hotel || 'Todos', Excursión: excursion || 'Todas', Búsqueda: query || 'Todas las cuentas del filtro',
    'Fecha de excursión': period || 'Todos los períodos',
    'Por cobrar': money(totals.receivable),
    'Por pagar': money(totals.payable),
    'Venta neta': totals.netSale === null ? 'Por revisar' : `${money(totals.netSale)}${totals.saleIncomplete ? ' · Importe parcial' : ''}`,
    'Saldo neto conocido': money(totals.receivable - totals.payable),
    'Cuentas por revisar': totals.review,
    Criterio: 'Saldo neto = por cobrar menos por pagar. Los importes por revisar no se incluyen en los totales.',
    ...(warning ? { Advertencia: warning } : {}),
  }, { omitWholeCents: true });
}

export function providerPaymentsWorkbook(rows: readonly ProviderPaymentRow[], { currency, provider, excursion, state, query, warning, period, grouped, extraNames = () => [] }: {
  extraNames?: (id: string) => string[];
  currency: string; provider: string; excursion: string; state: string; query: string; warning: string; period?: string; grouped?: boolean;
}) {
  const totals = providerPaymentTotals(rows);
  const money = paymentMoneyFormatter(currency);
  const sections: ReportSection[] = [{ title: 'Pagos a proveedores', rows: rows.map((row) => ({
    Proveedor: row.name, 'Fecha de excursión': row.date, Excursión: row.excursion, Reserva: row.reservationCode,
    'Saldo pendiente': row.pending, 'Monto pagado': row.paid, Estado: providerPaymentStatusLabels[row.status],
    'Costo vigente': row.cost ?? null, 'Pago excedente por revisar': row.paymentExcess || '', 'Venta neta': row.netSale ?? 'Sin datos',
    'Ganancia bruta BAFT': row.commission ?? (row.status === 'historical' ? 'Sin datos' : 'Por revisar'),
    Adicionales: extraNames(row.reservationId).join(' · '),
    Servicios: row.services?.map(s => `${s.label}${s.percent === null ? '' : ` · ${s.percent}% al proveedor`}`).join(' / ') ?? '',
  })) }];
  if (grouped) sections.unshift({ title: 'Resumen por proveedor', rows: groupProviderPayments(rows).map(group => ({
    Proveedor: group.name, Reservas: group.items.length, 'Venta neta': group.netSale ?? 'Sin datos',
    'Monto pagado': group.paid, 'Saldo pendiente conocido': group.pending, 'Por pagar ahora': group.payable,
    'Sin realizar': group.waiting, 'Por revisar': group.review,
    'Ganancia bruta BAFT': group.commission ?? 'Sin datos', 'Importes parciales': group.partial ? 'Sí' : '',
    Adicionales: [...new Set(group.items.flatMap(row => extraNames(row.reservationId)))].join(' · '),
  })) });
  const services = rows.flatMap(row => providerServiceRows(row, currency));
  if (services.length) sections.push({ title: 'Servicios por proveedor', rows: services });
  return excelWorkbook(sections, {
    Moneda: currency, Proveedor: provider, Excursión: excursion, Estado: state, Búsqueda: query,
    'Fecha de excursión': period || 'Todos los períodos',
    'Por pagar ahora': money(totals.payable),
    Pagado: money(totals.paid),
    'Filas sin realizar': totals.waiting,
    'Filas por revisar': totals.review,
    Criterio: 'Por pagar ahora suma los saldos con estado Pendiente de pago. La ganancia bruta de BAFT es la comisión pactada con el proveedor. Pagado excluye las anulaciones.',
    ...(warning ? { Advertencia: warning } : {}),
  }, { omitWholeCents: true });
}

/** Strings remain strings (never formulas); money is numeric with Excel formatting. */
export async function excelWorkbook(sections: ReportSection[], metadata: Record<string, unknown>, { omitWholeCents = false } = {}) {
  const book = new ExcelJS.Workbook();
  book.creator = 'BAFT'; book.created = new Date();
  const meta = book.addWorksheet('Filtros y criterios');
  meta.columns = [{ header: 'Criterio', key: 'key', width: 34 }, { header: 'Valor', key: 'value', width: 80 }];
  Object.entries(metadata).forEach(([key, value]) => meta.addRow({ key, value: String(adminReportDate(key, value) ?? '') }));
  addReportSheets(book, sections, omitWholeCents);
  return book.xlsx.writeBuffer();
}

function addReportSheets(book: ExcelJS.Workbook, sections: ReportSection[], omitWholeCents: boolean) {
  for (const [index, section] of sections.entries()) {
    const sheet = book.addWorksheet(`${index + 1} ${section.title}`.replace(/[\\/*?:\[\]]/g, '').slice(0, 31));
    const keys = [...new Set(section.rows.flatMap(Object.keys))];
    if (!keys.length) { sheet.addRow(['Sin resultados para los filtros aplicados']); continue; }
    sheet.columns = keys.map((key) => ({ header: key, key, width: key === 'Nombre' || key === 'Excursión' ? 42 : 24 }));
    for (const row of section.rows) {
      const excelRow = sheet.addRow(Object.fromEntries(Object.entries(row).map(([key, value]) => [key, adminReportDate(key, value)])));
      keys.forEach((key, i) => {
        if (typeof row[key] === 'number' && /Importe|Margen$|Adicionales|Ganancia bruta|Plus BAFT|Cobrado|A cobrar|Pagado|Venta|Costo|Comisión|Ventas|Saldo|Monto|Total|Debe|debe|Gastos|^Retenido$|^Entregado|^Compensado|^Por pagar|^Por cobrar|excedente por revisar/.test(key)) {
          const value = Number(row[key]) / 100;
          excelRow.getCell(i + 1).value = value;
          excelRow.getCell(i + 1).numFmt = omitWholeCents ? paymentNumberFormat(value) : '#,##0.00;[Red]-#,##0.00';
        }
      });
    }
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rowCount), column: keys.length } };
  }
}
