'use client';

import ReservationCommunicationPanel from '@/components/admin/ReservationCommunicationPanel';
import { voucherFixture } from './voucher-fixture';

async function fixtureRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error('Consulta no disponible.');
  return response.json();
}

export default function ReservationCommunicationPreview() {
  return <div className="admin-sale-detail">
    <div className="admin-sale-card max-w-lg">
      <label htmlFor="draft-observations">Observaciones de la venta</label>
      <input id="draft-observations" />
      <ReservationCommunicationPanel reservationId={voucherFixture.id} request={fixtureRequest} />
    </div>
  </div>;
}
