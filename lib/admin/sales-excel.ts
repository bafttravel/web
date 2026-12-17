import ExcelJS from 'exceljs';
import { adminDateLabel } from './dates.ts';
import { saleOrigins, type SalesRow } from './sales-workspace.ts';

export async function salesWorkbook(rows: SalesRow[]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Ventas', { views: [{ state: 'frozen', ySplit: 1 }] });
  const headings = ['Fecha de reserva', 'Fecha de excursión', 'Reserva / orden', 'Titular', 'Pasajeros', 'Acompañantes',
    'Excursión', 'Canal', 'Proveedores', 'Hotel vendedor', 'Vendedor referido', 'Retiro', 'Hora de retiro', 'Salida',
    'Adicionales', 'Observaciones', 'Estado', 'Servicio', 'Origen', 'Teléfono', 'Email'];
  sheet.columns = headings.map((header, index) => ({ header, width: [5, 6, 8, 9, 10, 11, 14, 15, 20].includes(index) ? 34 : 22 }));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headings.length } };
  sheet.getRow(1).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF172C56' } };
  });
  for (const r of rows) {
    const row = sheet.addRow([
      adminDateLabel(r.created), r.date ? adminDateLabel(r.date) : r.dateNote, r.code, r.customer, r.people, r.pax.slice(1).join(', '),
      r.excursion, r.channelLabel, r.providers, r.hotel, r.vendor, r.pickup, r.pickupTime, r.departure,
      r.extras.join(' · ') || (r.hasExtras ? 'Registrados' : ''), r.notes, r.statusLabel,
      r.kind === 'order' ? '' : r.status === 'cancelled' ? 'Cancelado' : r.realized ? 'Realizado' : 'Por realizar',
      saleOrigins[r.origin] || r.origin, r.phone, r.email,
    ]);
    row.alignment = { vertical: 'middle', wrapText: true };
  }
  return new Blob([await book.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
