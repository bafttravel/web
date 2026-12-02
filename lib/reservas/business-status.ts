export const reservationStatusLabels = {
  pending: 'Reservado sin pago',
  reserved: 'Reservado pendiente con seña',
  completed: 'Confirmada',
  cancelled: 'Cancelada',
} as const;

export type ReservationBusinessStatus = keyof typeof reservationStatusLabels;

export function reservationServiceExecuted(reservation: {
  status: string;
  serviceExecutedAt?: unknown;
  createdByAdmin?: boolean;
  operations?: { serviceExecuted?: boolean };
  statusHistory?: Array<{ status?: unknown; actor?: unknown }>;
}) {
  return Boolean(reservation.serviceExecutedAt) || !!reservation.operations?.serviceExecuted ||
    reservation.status === 'completed' && (reservation.createdByAdmin !== false ||
      Boolean(reservation.statusHistory?.some((entry) => entry.status === 'completed' && entry.actor === 'admin')));
}

export function reservationBusinessStatus(
  reservation: { status: string; complimentary?: boolean },
  finance: { totalPaid: number; billedTotal: number },
): ReservationBusinessStatus {
  if (reservation.status === 'cancelled') return 'cancelled';
  if (finance.billedTotal === 0 && reservation.complimentary) return 'completed';
  if (finance.totalPaid <= 0) return 'pending';
  return finance.totalPaid >= finance.billedTotal ? 'completed' : 'reserved';
}
