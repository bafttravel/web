import localFont from 'next/font/local';
import { AdminPanelLayout } from '@/components/admin/ProtectedRoute';
import './workspace.css';

const poppins = localFont({
  src: [
    { path: '../fonts/poppins/poppins-latin-400-normal.woff2', weight: '400' },
    { path: '../fonts/poppins/poppins-latin-500-normal.woff2', weight: '500' },
    { path: '../fonts/poppins/poppins-latin-600-normal.woff2', weight: '600' },
    { path: '../fonts/poppins/poppins-latin-700-normal.woff2', weight: '700' },
  ],
  display: 'swap',
});

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${poppins.className} admin-scope`}><AdminPanelLayout>{children}</AdminPanelLayout></div>;
}
