'use client';

import { useParams } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import ProtectedRoute from '@/components/admin/ProtectedRoute';
import ReservationDetail from '@/components/admin/reservation-detail/ReservationDetail';

export default function ReservaDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  return <ProtectedRoute>{user && <ReservationDetail key={id} id={id} user={user} />}</ProtectedRoute>;
}
