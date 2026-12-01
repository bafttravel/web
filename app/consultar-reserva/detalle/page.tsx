import type { Metadata } from 'next';
import ReservationStatusDetail from './status-detail';

export const metadata: Metadata = {
  title: 'Estado de tu reserva',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function ReservationStatusPage() {
  return <ReservationStatusDetail />;
}
