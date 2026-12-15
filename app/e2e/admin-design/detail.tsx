'use client';

import { AdminWorkspace } from '@/components/admin/AdminLayout';
import ReservationDetail from '@/components/admin/reservation-detail/ReservationDetail';

// Only served by the development preview. Playwright intercepts every API call.
const user = { getIdToken: async () => 'test-only' };
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error('No se pudo completar la operación');
  return response.json();
}
export default function DetailPreview() {
  return <div className="admin-scope"><AdminWorkspace pathname="/admin/ventas/fixture-voucher" email="demo@example.test">
    <ReservationDetail id="fixture-voucher" user={user} request={request}/>
  </AdminWorkspace></div>;
}
