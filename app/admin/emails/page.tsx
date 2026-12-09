import AdminLayout from '@/components/admin/AdminLayout';
import EmailQueueManager from '@/components/admin/EmailQueueManager';
import ProtectedRoute from '@/components/admin/ProtectedRoute';
import { emailQueueTabs } from '@/lib/admin/email-queue';

export default async function AdminEmailsPage({ searchParams }: { searchParams: Promise<{ reservationId?: string; view?: string }> }) {
  const query = await searchParams;
  const reservationId = typeof query.reservationId === 'string' ? query.reservationId : undefined;
  const initialView = emailQueueTabs.find((tab) => tab.id === query.view)?.id;
  return <ProtectedRoute><AdminLayout><EmailQueueManager key={`${reservationId ?? 'all'}:${initialView ?? 'queue'}`}
    reservationId={reservationId} initialView={initialView} /></AdminLayout></ProtectedRoute>;
}
