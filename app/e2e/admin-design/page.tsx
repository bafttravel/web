import { notFound } from 'next/navigation';
import AdminDesignPreview from './preview';
import DetailPreview from './detail';
import SalesPreview from './sales';
import '../../admin/workspace.css';

export const metadata = { robots: { index: false, follow: false } };

/** Development-only component fixture; never authenticates or reads the business database. */
export default async function AdminDesignPage({ searchParams }: { searchParams: Promise<{ screen?: string; legacy?: string }> }) {
  if (process.env.NODE_ENV === 'production' || process.env.ADMIN_DESIGN_PREVIEW !== '1') notFound();
  const { screen, legacy } = await searchParams;
  if (screen === 'detail') return <DetailPreview/>;
  if (screen === 'addons') return <AdminDesignPreview screen="addons" />;
  if (screen === 'sales') return <SalesPreview large={legacy === 'large-batch'} />;
  return <AdminDesignPreview screen={screen === 'hotels' || screen === 'providers' || screen === 'finance' || screen === 'commissions' || screen === 'datepickers' || screen === 'uploads' || screen === 'manual-reservation' || screen === 'reservation-form' || screen === 'voucher' || screen === 'emails' || screen === 'communication' || screen === 'excursion-hotels' || screen === 'excursion-create' || screen === 'excursion-edit' ? screen : 'dashboard'} legacy={legacy === 'referral' || legacy === 'currencies' || legacy === 'extras' || legacy === 'addon-providers' || legacy === 'large-batch' ? legacy : undefined} />;
}
