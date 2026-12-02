'use client';

import AdminLayout from '@/components/admin/AdminLayout';
import EmailQueueManager from '@/components/admin/EmailQueueManager';
import ProtectedRoute from '@/components/admin/ProtectedRoute';

export default function AdminEmailsPage() {
  return <ProtectedRoute><AdminLayout><EmailQueueManager /></AdminLayout></ProtectedRoute>;
}
