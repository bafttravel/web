import Link from 'next/link';
import { ArrowLeft, CalendarDays, Users } from 'lucide-react';
import { adminDateLabel } from '@/lib/admin/dates';
import type { ReservationBusinessStatus } from '@/lib/reservas/business-status';
import { financeStatusLabel, type VentaFinance } from '@/lib/sales/finance';
import { formatSaleAmount } from '@/lib/utils/currency';
import type { Reservation } from '@/components/landing-reserva/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import ReservationStatusBadge from './ReservationStatusBadge';

export default function ReservationSaleHeader({ reservation, businessStatus, serviceExecuted, finance }: {
  reservation: Pick<Reservation, 'packageTitle' | 'experienceTitle' | 'reservationCode' | 'date' | 'people' | 'complimentary'>;
  businessStatus: ReservationBusinessStatus;
  serviceExecuted: boolean;
  finance: Pick<VentaFinance, 'billedTotal' | 'totalPaid' | 'balance' | 'currency' | 'status'>;
}) {
  const code = String(reservation.reservationCode ?? '').trim();
  const balanceLabel = finance.balance > 0 ? 'Saldo pendiente' : finance.balance < 0 ? 'Saldo a favor' : 'Saldo';
  const balanceStatus = finance.balance > 0 ? 'due' : finance.balance < 0 ? 'credit' : 'zero';
  const noBalance = finance.balance === 0 && finance.status === 'pending';
  const paymentStatus = noBalance ? 'zero' : finance.status;
  const paymentLabel = noBalance
    ? reservation.complimentary && finance.billedTotal === 0 ? 'Cortesía' : 'Sin saldo'
    : financeStatusLabel(finance);
  const money = (cents: number) => finance.currency.trim() ? formatSaleAmount(cents, finance.currency) : 'Importe a confirmar';

  return (
    <header className="admin-sale-header" data-reservation-status={businessStatus}>
      <div className="admin-sale-heading">
        <Button variant="ghost" size="sm" asChild className="admin-sale-back">
          <Link href="/admin/ventas"><ArrowLeft aria-hidden="true" />Todas las ventas</Link>
        </Button>
        <p className="admin-sale-kicker">Detalle de venta</p>
        <h1>{reservation.packageTitle || reservation.experienceTitle || 'Venta'}</h1>
        <ul className="admin-sale-header-meta" aria-label="Datos de reserva">
          <li className="admin-sale-code">{code || 'Código pendiente'}</li>
          <li><CalendarDays aria-hidden="true" />{!reservation.date || reservation.date === 'sin-fecha' ? 'Fecha a coordinar' : adminDateLabel(reservation.date)}</li>
          <li><Users aria-hidden="true" />{reservation.people} {reservation.people === 1 ? 'pasajero' : 'pasajeros'}</li>
        </ul>
        <div className="admin-sale-statuses" role="group" aria-label="Estados de la venta">
          <ReservationStatusBadge status={businessStatus} />
          {serviceExecuted && <ReservationStatusBadge status="realized" />}
          <Badge variant="outline" className="admin-sale-payment-status" data-finance-status={paymentStatus}>{paymentLabel}</Badge>
        </div>
      </div>
      <dl className="admin-sale-header-summary" aria-label="Resumen de importes">
        <div className="admin-sale-header-total"><dt>Total de la venta</dt><dd>{money(finance.billedTotal)}</dd></div>
        <div><dt>Cobrado neto</dt><dd>{money(finance.totalPaid)}</dd></div>
        <div data-balance={balanceStatus}><dt>{balanceLabel}</dt><dd>{money(Math.abs(finance.balance))}</dd></div>
      </dl>
    </header>
  );
}
