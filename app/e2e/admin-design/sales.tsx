'use client';

import { AdminWorkspace } from '@/components/admin/AdminLayout';
import SalesManager from '@/components/admin/sales/SalesManager';
import { workspaceOrder, workspaceReservation, type SalesRow } from '@/lib/admin/sales-workspace';
import { computeVentaFinance } from '@/lib/sales/finance';
import type { Reservation } from '@/components/landing-reserva/types';
import { voucherFixture } from './voucher-fixture';

const rows: SalesRow[] = ['María de Prueba', 'Pedro Martínez', 'Ana Silva', 'Linda García', 'Carlos Díaz'].map((customerName, index) => {
  const direct = index === 1;
  const reservation: Reservation = {
    ...voucherFixture, customerName, id: `venta-${index}`, reservationCode: String(106 + index).padStart(6, '0'),
    createdAt: new Date(`2026-11-03T1${6 - index}:01:00Z`), date: `2027-01-1${index + 2}`,
    status: index === 4 ? 'cancelled' : 'reserved', currency: direct ? 'USD' : 'ARS', amountTotal: direct ? 29000 : 25600000,
    packageTitle: direct ? 'Todo Glaciares' : 'Perito Moreno', selectedExtras: direct ? [] : voucherFixture.selectedExtras,
    referredBy: direct ? undefined : { vendorId: 'v1', vendorName: 'Nicolás Torres', code: 'NIC',
      commissionAmount: 0, commissionType: 'percent', commissionValue: 0, commissionCurrency: 'ars', payoutStatus: 'pending' },
    passengerDetails: [{ firstName: 'Julia', lastName: 'López', nationality: 'Brasil' }],
    operations: {
      ...voucherFixture.operations!, serviceExecuted: index === 3, channel: direct ? 'web' : 'whatsapp',
      sellerHotelId: direct ? '' : 'hotel-1', sellerHotelName: direct ? '' : 'Hotel Lago Austral',
      providers: [{ providerId: 'p1', name: 'Navegaciones del Sur', rule: { type: 'per_person', value: 16000, currency: 'ARS' } }],
      notes: direct ? '' : 'Esperar en recepción.', pickupTime: direct ? '' : '07:30',
    },
  };
  const finance = computeVentaFinance(reservation, index === 2 ? [] : [{
    amount: index ? reservation.amountTotal / 2 : reservation.amountTotal, status: 'paid', currency: reservation.currency, method: 'cash',
  }]);
  return workspaceReservation(reservation, finance, finance.billedTotal);
});
rows.push(workspaceOrder({
  id: 'orden-abierta', status: 'pending', currency: 'ars', createdAt: new Date('2026-11-02T11:00:00Z'),
  cartId: 'cart', amountTotal: 90000, expiresAt: new Date('2026-11-03T11:00:00Z'),
  payment: { provider: 'mercadopago', externalReference: 'orden-abierta' }, customer: { name: 'Compra web' },
  items: [{ packageTitle: 'Todo Glaciares', date: '2027-01-30', people: 3, packageId: 'glaciares', packageSlug: 'glaciares',
    cartItemId: 'item', holdId: 'hold', unitAmount: 30000, subtotalAmount: 90000, currency: 'ars' }],
}));

export default function SalesPreview({ large }: { large: boolean }) {
  const preview = large ? Array.from({ length: 125 }, (_, index) => ({
    ...rows[0], id: `large-${index}`, key: `reservation:large-${index}`, created: 1793710800000 - index,
    code: `L-${index}`, customer: `Titular ${index}`, pax: [`Titular ${index}`], index: `titular${index}`,
  })) : rows;
  return <div className="admin-scope"><AdminWorkspace pathname="/admin/ventas" email="demo@example.test" preview>
    <SalesManager preview={preview} />
  </AdminWorkspace></div>;
}
