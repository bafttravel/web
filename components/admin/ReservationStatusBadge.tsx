import { Badge } from '@/components/ui/badge';
import { reservationStatusLabels, type ReservationBusinessStatus } from '@/lib/reservas/business-status';

export const reservationDisplayStatusLabels = { ...reservationStatusLabels, realized: 'Realizada' };
export type ReservationDisplayStatus = ReservationBusinessStatus | 'realized';

export default function ReservationStatusBadge({ status }: { status: ReservationDisplayStatus }) {
  return <Badge variant="outline" className="admin-reservation-status" data-reservation-status={status}>
    {reservationDisplayStatusLabels[status]}
  </Badge>;
}
