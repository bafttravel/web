import OperationsShell from '@/components/admin/OperationsShell';
import FinanceManager from '@/components/admin/FinanceManager';
import { isLegacyHotelPaymentView, legacyHotelPaymentFilters, parsePaymentView } from '@/lib/admin/payments';
import { parseHotelAccountFilter } from '@/lib/operations/hotel-accounts';

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ seccion?: string; estado?: string }> }) {
  const { seccion, estado } = await searchParams;
  const view = parsePaymentView(seccion);
  const hotelFilter = parseHotelAccountFilter(estado ?? (isLegacyHotelPaymentView(seccion) ? legacyHotelPaymentFilters[seccion] : undefined));
  return <OperationsShell><FinanceManager key={`${view}:${hotelFilter}`} initialView={view} initialHotelFilter={hotelFilter} /></OperationsShell>;
}
