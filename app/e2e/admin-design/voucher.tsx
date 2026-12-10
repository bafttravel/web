'use client';
import { useState } from 'react';
import ReservationOperationsPanel from '@/components/admin/ReservationOperationsPanel';
import ReservationSaleHeader from '@/components/admin/ReservationSaleHeader';
import type { ReservationOperationDraft } from '@/lib/operations/reservation-provider';
import { reservationBusinessStatus, reservationServiceExecuted } from '@/lib/reservas/business-status';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBreakdown, reservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { voucherFixture } from './voucher-fixture';

const downloadPdf = async () => {
  const response = await fetch('/e2e/admin-design/voucher');
  if (!response.ok) throw new Error('No se pudo generar el voucher de prueba');
  return response.blob();
};
const getProviderToken = async () => 'test-only';
const savedOperations = {
  ...voucherFixture.operations!,
  providers: [{ providerId: 'fixture-guide', name: 'Guía local', rule: { type: 'per_person', value: 4000, currency: 'ARS' } as const }],
};
const scenarios = [
  { label: 'Con seña', status: 'reserved', paid: 100000 },
  { label: 'Sin pago', status: 'pending', paid: 0 },
  { label: 'Confirmada', status: 'reserved', paid: voucherFixture.amountTotal },
  { label: 'Realizada', status: 'completed', paid: voucherFixture.amountTotal },
  { label: 'Cancelada', status: 'cancelled', paid: 0 },
  { label: 'Saldo a favor', status: 'reserved', paid: voucherFixture.amountTotal + 50000 },
] as const;

export default function VoucherPreview() {
  const [selected, setSelected] = useState(0);
  const [operations, setOperations] = useState<ReservationOperationDraft>(savedOperations);
  const scenario = scenarios[selected];
  const reservation = { ...voucherFixture, status: scenario.status, operations: savedOperations };
  const finance = computeVentaFinance(reservation, [
    { method: 'transfer', status: 'paid', amount: scenario.paid, currency: 'ARS' },
    { method: 'mercadopago', status: 'pending', amount: 50000, currency: 'ARS' },
  ]);
  const statusLink = reservation.status === 'cancelled' ? null : '/r#DEMO5806LINKDEPRUEBAAA';

  return (
    <div className="admin-sale-detail">
      <label className="flex flex-wrap items-center gap-2">
        Estado de prueba
        <select value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
          {scenarios.map(({ label }, index) => <option key={label} value={index}>{label}</option>)}
        </select>
      </label>
      <ReservationSaleHeader
        reservation={reservation}
        businessStatus={reservationBusinessStatus(reservation, finance)}
        serviceExecuted={reservationServiceExecuted(reservation)}
        finance={finance}
      />
      <ReservationOperationsPanel reservation={reservation} paymentMethods={finance.accreditedPaymentMethods} statusLink={statusLink}
        moneyDetails={reservationMoneyDetails(reservationBreakdown(reservation, finance))}
        value={operations} onChange={setOperations} onCancel={() => setOperations(savedOperations)}
        downloadPdf={downloadPdf} getProviderToken={getProviderToken} />
      <section>
        <h2>Email de recordatorio</h2>
        <iframe title="Email de recordatorio con datos de prueba" src="/e2e/admin-design/voucher?format=email" className="mt-4 h-[440px] w-full bg-white" />
      </section>
    </div>
  );
}
