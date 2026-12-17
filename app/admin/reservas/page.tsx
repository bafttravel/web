'use client';
import { formatReservationExtras } from '@/lib/reservas/customer-extras';

import { reservationOperationLabels } from '@/lib/admin/reservation-operation-labels';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { defaultSalesSort, isRealizedSale, orderSalesStatus, orderStatusLabel, salesViews, type SalesCounts, type SalesDaySummary, type SalesReservation, type SalesSort, type SalesView } from '@/lib/admin/sales-page';
import { fractionDigitsForCents } from '@/lib/utils/currency';
import AdminDatePicker from '@/components/admin/AdminDatePicker';
import { adminDateLabel, adminDateTimeLabel } from '@/lib/admin/dates';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  Calendar,
  CalendarClock,
  CircleCheck,
  Copy,
  CopyPlus,
  Eye,
  FileDown,
  Layers,
  Loader2,
  Mail,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';

import { getPaquetes } from '@/lib/paquetes';
import { useAuth } from '@/hooks/useAuth';

import type { Reservation, ReservationStatus } from '@/components/landing-reserva/types';
import type { Order, Paquete } from '@/types';
import {
  buildVentaStatuses,
  paymentMethodLabel,
} from '@/lib/sales/status';
import ReservationStatusBadge, { reservationDisplayStatusLabels, type ReservationDisplayStatus } from '@/components/admin/ReservationStatusBadge';

import ProtectedRoute from '@/components/admin/ProtectedRoute';
import AdminLayout from '@/components/admin/AdminLayout';
import PaymentReconciliationPanel from '@/components/admin/PaymentReconciliationPanel';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import AdminCatalogSelect from '@/components/admin/AdminCatalogSelect';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

function formatDate(iso: string): string {
  return iso === 'sin-fecha' ? 'A coordinar' : adminDateLabel(iso);
}

function formatDateTime(date: unknown): string {
  return adminDateTimeLabel(date);
}

function formatAmount(amountTotal: number, currency: string): string {
  const value = (amountTotal ?? 0) / 100;
  const digits = fractionDigitsForCents(amountTotal ?? 0);
  if (currency?.toUpperCase() === 'ARS') return `$${value.toLocaleString('es-AR', digits)}`;
  if (currency?.toUpperCase() === 'BRL') return `R$ ${value.toLocaleString('pt-BR', digits)}`;
  return `${value.toLocaleString('es-AR', digits)} ${String(currency ?? '').toUpperCase()}`;
}

function formatShortDate(iso: string): string {
  return formatDate(iso);
}

function getUnitAmountFromReservation(r: Reservation): number | null {
  const snapshot = r.pricingSnapshot;
  if (typeof snapshot?.unitAmount === 'number' && snapshot.unitAmount > 0) return snapshot.unitAmount;
  if (typeof r.amountTotal === 'number' && r.amountTotal > 0 && typeof r.people === 'number' && r.people > 0) {
    if (r.amountTotal % r.people === 0) return Math.round(r.amountTotal / r.people);
  }
  return null;
}

const statusOptions = Object.entries(reservationDisplayStatusLabels) as Array<[ReservationDisplayStatus, string]>;
const viewOptions = {
  active: { label: 'Activas', icon: CalendarClock, detail: 'Servicios pendientes y órdenes abiertas.' },
  realized: { label: 'Realizadas', icon: CircleCheck, detail: 'Excursiones ya realizadas, con o sin saldo pendiente.' },
  cancelled: { label: 'Canceladas', icon: Ban, detail: 'Reservas canceladas y órdenes fallidas, canceladas o vencidas.' },
  all: { label: 'Todas', icon: Layers, detail: 'Historial completo, incluidas las ventas realizadas y canceladas.' },
};

const paymentOptions = [
  { label: 'Todas', value: 'all' },
  { label: 'Mercado Pago', value: 'mercadopago' },
  { label: 'WeeTravel', value: 'wetravel' },
  { label: 'Manual', value: 'admin' },
] as const;

type DialogState =
  | { type: 'none' }
  | { type: 'cancel'; reserva: Reservation }
  | { type: 'reprogram'; reserva: Reservation }
  | { type: 'upload'; reserva: Reservation };

type SaleRow = { kind: 'reservation'; id: string; reservation: SalesReservation } |
  { kind: 'order'; id: string; order: Order; people: number; filterStatus: ReservationStatus };

const sortLabels = {
  package: 'Paquete', code: 'Código', customer: 'Cliente', date: 'Fecha', createdAt: 'Compra', amount: 'Monto',
};

function SalesSortHeader({ fields, sorting, onSort }: {
  fields: SalesSort['sort'][]; sorting: SalesSort; onSort: (sorting: SalesSort) => void;
}) {
  const current = fields.includes(sorting.sort);
  return (
    <TableHead scope="col" aria-sort={current ? (sorting.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
      <div className="admin-sales-sort">
        {fields.map(sort => {
          const active = sorting.sort === sort;
          const direction = active && sorting.direction === 'asc' ? 'desc' : 'asc';
          const Icon = !active ? ArrowUpDown : sorting.direction === 'asc' ? ArrowUp : ArrowDown;
          const label = sort === 'date' ? 'fecha de excursión' : sort === 'createdAt' ? 'fecha de compra' : sortLabels[sort].toLowerCase();
          const action = `Ordenar por ${label}, ${direction === 'asc' ? 'ascendente' : 'descendente'}`;
          return (
            <button key={sort} type="button" aria-label={action} title={action} aria-pressed={active}
              onClick={() => onSort({ sort, direction })}>
              {sortLabels[sort]} <Icon size={15} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </TableHead>
  );
}

export default function ReservasPage() {
  const { user } = useAuth();

  const [paquetes, setPaquetes] = useState<Paquete[]>([]);
  const [today, setToday] = useState<SalesDaySummary | null>(null);
  const [page, setPage] = useState<{ key: string; rows: SaleRow[]; next: string | null; total: number; counts?: SalesCounts; error?: boolean } | null>(null);
  const [pagination, setPagination] = useState<{ query: string; cursors: string[] }>({ query: '', cursors: [] });
  const [reload, setReload] = useState(0);

  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [filterPackageId, setFilterPackageId] = useState<string>('all');
  const [departureFrom, setDepartureFrom] = useState('');
  const [departureTo, setDepartureTo] = useState('');
  const [extrasFilter, setExtrasFilter] = useState('all');
  const [extraName, setExtraName] = useState('');
  const [extraTerm, setExtraTerm] = useState('');
  const [selectedView, setSelectedView] = useState<SalesView | null>(null);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [statusFilters, setStatusFilters] = useState<ReservationDisplayStatus[]>([]);
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<(typeof paymentOptions)[number]['value']>('all');

  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [sorting, setSorting] = useState<SalesSort>(defaultSalesSort);

  const [dialog, setDialog] = useState<DialogState>({ type: 'none' });
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [actionLoadingType, setActionLoadingType] = useState<'cancel' | 'pdf' | 'delete' | null>(null);
  const [selectedReservationIds, setSelectedReservationIds] = useState<Set<string>>(() => new Set());
  const [bulkDeleteLoading, setBulkDeleteLoading] = useState(false);

  useEffect(() => {
    if (!user) return;
    let active = true;
    void getPaquetes().then((data) => { if (active) setPaquetes(data); }).catch(console.error);
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') setReload((value) => value + 1);
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [user]);

  useEffect(() => {
    const timer = setTimeout(() => { setSearchTerm(searchInput); setExtraTerm(extraName); }, 350);
    return () => clearTimeout(timer);
  }, [searchInput, extraName]);

  const view = selectedView ?? (searchTerm.trim() || departureFrom || departureTo || statusFilters.length ? 'all' : 'active');
  const visibleStatuses = statusOptions.filter(([status]) => {
    if (view === 'all' || statusFilters.includes(status)) return true;
    return view !== 'cancelled' && status !== 'realized' && status !== 'cancelled';
  });
  const moreFilterCount = statusFilters.length + Number(paymentMethodFilter !== 'all') +
    Number(extrasFilter !== 'all') + Number(Boolean(extraName || extraTerm));
  const hasFilters = Boolean(searchInput || searchTerm || filterPackageId !== 'all' || departureFrom || departureTo ||
    selectedView || moreFilterCount);
  const params = new URLSearchParams({ view, q: searchTerm, package: filterPackageId, desde: departureFrom, hasta: departureTo, channel: paymentMethodFilter,
    extras: extrasFilter, extraName: extraTerm, limit: String(itemsPerPage), ...sorting });
  if (statusFilters.length) params.set('statuses', statusFilters.join(','));
  const query = params.toString();
  const cursors = pagination.query === query ? pagination.cursors : [];
  const cursor = cursors.at(-1);
  if (cursor) params.set('cursor', cursor);
  const pageKey = params.toString();
  const activePage = page?.key === pageKey ? page : null;
  const ventasPaginadas = activePage?.rows ?? [];
  const loading = page === null;

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const response = await fetch(`/api/admin/ventas?${pageKey}`, {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: 'no-store',
          signal,
        });
        if (!response.ok) throw new Error('No se pudieron cargar las ventas');
        const { reservas, orders, sequence, nextCursor, total, counts } = await response.json() as {
          reservas: SalesReservation[]; orders: Order[]; sequence: Array<['reservation' | 'order', string]>; nextCursor: string | null; total: number; counts: SalesCounts;
        };
        const entries = new Map<string, SaleRow>();
        for (const reservation of reservas) entries.set(`reservation:${reservation.id}`, { kind: 'reservation', id: reservation.id, reservation });
        for (const order of orders) entries.set(`order:${order.id}`, { kind: 'order', id: order.id, order,
          people: order.items?.[0]?.people ?? order.items?.reduce((sum, item) => sum + (item.people ?? 0), 0) ?? 0,
          filterStatus: orderSalesStatus(order) });
        const rows = sequence.flatMap(([kind, id]) => entries.get(`${kind}:${id}`) ?? []);
        if (signal.aborted) return;
        if (cursor && !rows.length) {
          setPagination((previous) => ({ query, cursors: previous.cursors.slice(0, -1) }));
          return;
        }
        setPage({ key: pageKey, rows, next: nextCursor, total, counts });
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error cargando ventas:', error);
        setPage({ key: pageKey, rows: [], next: null, total: 0, error: true });
      }
    };
    void load();
    return () => controller.abort();
  }, [user, pageKey, cursor, query, reload]);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const { signal } = controller;
    void user.getIdToken().then(async (token) => {
      const response = await fetch('/api/admin/ventas?summary=1', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal });
      if (!response.ok) throw new Error('No se pudo cargar el resumen');
      const summary: SalesDaySummary = await response.json();
      if (!signal.aborted) setToday(summary);
    }).catch((error) => {
      if (!signal.aborted) {
        console.error(error);
        setToday(null);
      }
    });
    return () => controller.abort();
  }, [user, reload]);

  const selectablePageIds = ventasPaginadas
    .filter((sale): sale is Extract<SaleRow, { kind: 'reservation' }> => sale.kind === 'reservation')
    .map((sale) => sale.id);
  const selectedOnPage = selectablePageIds.filter((id) => selectedReservationIds.has(id)).length;
  const pageCheckboxState = selectablePageIds.length > 0 && selectedOnPage === selectablePageIds.length
    ? true
    : selectedOnPage > 0
      ? 'indeterminate'
      : false;

  useEffect(() => {
    setPagination({ query, cursors: [] });
    setSelectedReservationIds(new Set());
  }, [query]);

  const toggleStatus = (status: ReservationDisplayStatus) => {
    setStatusFilters(previous => previous.includes(status) ? previous.filter(value => value !== status) : [...previous, status]);
  };

  const clearFilters = () => {
    setSearchInput('');
    setSearchTerm('');
    setFilterPackageId('all');
    setDepartureFrom('');
    setDepartureTo('');
    setExtrasFilter('all');
    setExtraName('');
    setExtraTerm('');
    setSelectedView(null);
    setStatusFilters([]);
    setPaymentMethodFilter('all');
  };

  const toggleReservationSelection = (reservationId: string, checked: boolean) => {
    setSelectedReservationIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(reservationId);
      else next.delete(reservationId);
      return next;
    });
  };

  const togglePageSelection = (checked: boolean) => {
    setSelectedReservationIds((previous) => {
      const next = new Set(previous);
      selectablePageIds.forEach((id) => checked ? next.add(id) : next.delete(id));
      return next;
    });
  };

  const openBulkDelete = () => {
    const count = selectedReservationIds.size;
    if (count === 0 || bulkDeleteLoading) return;
    const confirmationMessage = count === 1
      ? '¿Eliminar la reserva seleccionada? Podrás restaurarla desde Auditoría.'
      : `¿Eliminar las ${count} reservas seleccionadas? Podrás restaurarlas desde Auditoría.`;
    if (!window.confirm(confirmationMessage)) return;
    void runBulkDelete();
  };

  const updateReservation = async (payload: {
    reservationId: string;
    status?: ReservationStatus;
    note?: string;
  }) => {
    if (!user) {
      toast.error('Debés iniciar sesión para ejecutar esta acción');
      return false;
    }
    setActionLoadingId(payload.reservationId);
    setActionLoadingType('cancel');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/admin/reservas', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? 'No se pudo actualizar la reserva');
      }

      toast.success('Venta actualizada');
      setReload((value) => value + 1);
      return true;
    } catch (error) {
      console.error('[Ventas] Error actualizando venta:', error);
      toast.error('No pudimos actualizar la venta');
      return false;
    } finally {
      setActionLoadingId(null);
      setActionLoadingType(null);
    }
  };

  const openCancel = (reserva: Reservation) => setDialog({ type: 'cancel', reserva });
  const openDelete = (reserva: Reservation) => {
    const reservationCode = String((reserva as any).reservationCode || reserva.id);
    if (!window.confirm(`¿Eliminar la reserva ${reservationCode}? Podrás restaurarla desde Auditoría.`)) return;
    void runDelete(reserva);
  };

  const downloadVoucher = async (reserva: Reservation) => {
    if (!user) {
      toast.error('Debés iniciar sesión para descargar el PDF');
      return;
    }
    setActionLoadingId(reserva.id);
    setActionLoadingType('pdf');
    try {
      const token = await user.getIdToken();
      const response = await fetch(`/api/admin/reservas/${encodeURIComponent(reserva.id)}/voucher`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? 'No se pudo generar el PDF');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const reservationCode = String((reserva as any).reservationCode || reserva.id).replace(/[^\w.-]+/g, '-');
      link.href = url;
      link.download = `voucher-${reservationCode}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('PDF descargado');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo descargar el PDF');
    } finally {
      setActionLoadingId(null);
      setActionLoadingType(null);
    }
  };

  const runDelete = async (reserva: Reservation) => {
    if (!user) {
      toast.error('Debés iniciar sesión para ejecutar esta acción');
      return;
    }
    setActionLoadingId(reserva.id);
    setActionLoadingType('delete');
    try {
      const token = await user.getIdToken();
      const confirmationCode = String((reserva as any).reservationCode || reserva.id);
      const response = await fetch(`/api/admin/reservas/${encodeURIComponent(reserva.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmationCode }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? 'No se pudo borrar la reserva');

      setSelectedReservationIds((previous) => {
        if (!previous.has(reserva.id)) return previous;
        const next = new Set(previous);
        next.delete(reserva.id);
        return next;
      });
      setReload((value) => value + 1);
      toast.success('Reserva eliminada', {
        description: 'La copia quedó disponible en Auditoría.',
      });
      if (Number(body?.fileDeletionWarnings) > 0) {
        toast.warning('Algunos archivos no pudieron eliminarse', {
          description: 'La reserva fue borrada; revisá el registro del servidor para limpiar esos archivos.',
        });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo borrar la reserva');
    } finally {
      setActionLoadingId(null);
      setActionLoadingType(null);
    }
  };

  const runBulkDelete = async () => {
    if (!user || selectedReservationIds.size === 0 || bulkDeleteLoading) return;
    const ids = Array.from(selectedReservationIds);
    const expectedConfirmation = `ELIMINAR ${ids.length}`;

    const completedIds = new Set<string>();
    const failures: string[] = [];
    let fileDeletionWarnings = 0;
    let requestError = '';
    setBulkDeleteLoading(true);

    try {
      const token = await user.getIdToken();
      const chunkSize = 25;
      for (let offset = 0; offset < ids.length; offset += chunkSize) {
        const chunk = ids.slice(offset, offset + chunkSize);
        const response = await fetch('/api/admin/reservas/bulk-delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ ids: chunk, totalCount: ids.length, confirmationCode: expectedConfirmation }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error ?? 'No se pudo completar el borrado masivo');

        const resultById = new Map<string, any>(
          (Array.isArray(body?.results) ? body.results : []).map((result: any) => [String(result.id), result]),
        );
        for (const id of chunk) {
          const result = resultById.get(id);
          if (!result) {
            failures.push(id);
            continue;
          }
          if (result.error) {
            failures.push(id);
            continue;
          }
          completedIds.add(id);
          fileDeletionWarnings += Number(result.fileDeletionWarnings ?? 0);
        }
      }
    } catch (error) {
      requestError = error instanceof Error ? error.message : 'No se pudo completar el borrado masivo';
    } finally {
      if (completedIds.size > 0) {
        setSelectedReservationIds((previous) => {
          const next = new Set(previous);
          completedIds.forEach((id) => next.delete(id));
          return next;
        });
        setReload((value) => value + 1);
      }
      setBulkDeleteLoading(false);
    }

    if (completedIds.size > 0) {
      if (failures.length || requestError) {
        toast.warning(`${completedIds.size} de ${ids.length} reservas procesadas`, {
          description: `${failures.length + (requestError ? ids.length - completedIds.size - failures.length : 0)} reserva(s) no se pudieron confirmar. La selección restante se conservó para reintentar.`,
        });
      } else {
        toast.success(`${completedIds.size} reservas eliminadas`, {
            description: 'Las copias quedaron disponibles en Auditoría.',
        });
      }
    } else if (requestError) {
      toast.error(requestError);
    } else if (failures.length) {
      toast.error(`No se pudieron eliminar ${failures.length} reservas`, {
        description: 'La selección se conservó para que puedas reintentar.',
      });
    }

    if (fileDeletionWarnings > 0) {
      toast.warning('Algunos archivos no pudieron eliminarse', {
        description: 'Las reservas fueron borradas; revisá el registro del servidor para limpiar esos archivos.',
      });
    }
  };

  const runCancel = async () => {
    if (dialog.type !== 'cancel') return;
    const updated = await updateReservation({
      reservationId: dialog.reserva.id,
      status: 'cancelled',
      note: 'Cancelada desde el panel admin',
    });
    if (updated) setDialog({ type: 'none' });
  };

  if (loading) {
    return (
      <ProtectedRoute>
        <AdminLayout>
          <div className="w-full space-y-5 pb-10">
            <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-2">
                <div className="h-6 w-32 bg-gray-200 rounded-md animate-pulse" />
                <div className="h-4 w-60 bg-gray-200 rounded-md animate-pulse" />
              </div>
              <div className="h-9 w-40 bg-gray-200 rounded-lg animate-pulse" />
            </header>

            <section className="grid gap-3 sm:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={`stat-skel-${i}`} className="rounded-2xl bg-white shadow-sm ring-1 ring-black/5 p-4">
                  <div className="h-3 w-28 bg-gray-200 rounded-md animate-pulse" />
                  <div className="mt-3 h-7 w-24 bg-gray-200 rounded-md animate-pulse" />
                  <div className="mt-2 h-3 w-32 bg-gray-200 rounded-md animate-pulse" />
                </div>
              ))}
            </section>

            <section className="rounded-2xl bg-white shadow-sm ring-1 ring-black/5 p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative w-full sm:w-72">
                  <div className="h-9 w-full bg-gray-200 rounded-xl animate-pulse" />
                </div>
                <div className="h-9 w-56 bg-gray-200 rounded-xl animate-pulse" />
                <div className="h-9 w-40 bg-gray-200 rounded-xl animate-pulse" />
              </div>
              <div className="flex flex-wrap gap-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={`chip-skel-${i}`} className="h-8 w-24 bg-gray-200 rounded-full animate-pulse" />
                ))}
              </div>
            </section>

            <section className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
              <div className="overflow-x-auto">
                <Table className="min-w-[1040px] text-sm">
                <TableHeader className="[&_tr]:border-black/5">
                  <TableRow className="border-black/5 hover:bg-transparent">
                    <TableHead className="w-12 px-3" />
                   <TableHead className="px-4">Excursión y operación</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Monto</TableHead>
                    <TableHead className="w-[220px] px-4 text-center">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Array.from({ length: 8 }).map((_, i) => (
                    <TableRow key={`row-skel-${i}`} className="border-black/5">
                      <TableCell className="px-3"><div className="mx-auto h-4 w-4 rounded border border-gray-200 bg-gray-100 animate-pulse" /></TableCell>
                      <TableCell className="px-4">
                        <div className="space-y-2">
                          <div className="h-4 w-64 bg-gray-200 rounded-md animate-pulse" />
                          <div className="flex gap-2">
                            <div className="h-5 w-14 bg-gray-200 rounded-md animate-pulse" />
                            <div className="h-5 w-20 bg-gray-200 rounded-md animate-pulse" />
                            <div className="h-4 w-24 bg-gray-200 rounded-md animate-pulse" />
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-2">
                          <div className="h-4 w-40 bg-gray-200 rounded-md animate-pulse" />
                          <div className="h-4 w-48 bg-gray-200 rounded-md animate-pulse" />
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-2">
                          <div className="h-4 w-24 bg-gray-200 rounded-md animate-pulse" />
                          <div className="h-3 w-28 bg-gray-200 rounded-md animate-pulse" />
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-2">
                          <div className="h-4 w-20 bg-gray-200 rounded-md animate-pulse" />
                          <div className="h-3 w-24 bg-gray-200 rounded-md animate-pulse" />
                        </div>
                      </TableCell>
                      <TableCell className="w-[220px] px-4">
                        <div className="flex items-center justify-center gap-1.5">
                          {Array.from({ length: 5 }).map((_, actionIndex) => (
                            <div key={`action-skel-${i}-${actionIndex}`} className="h-8 w-8 rounded-lg bg-gray-200 animate-pulse" />
                          ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                </Table>
              </div>
            </section>
          </div>
        </AdminLayout>
      </ProtectedRoute>
    );
  }

  return (
    <ProtectedRoute>
      <AdminLayout>
        <div className="w-full space-y-5 pb-10">
          <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-xl font-semibold text-gray-900">Ventas</h1>
            </div>
            <div className="flex items-center gap-2">
              {/* <Button asChild variant="outline" size="sm">
                <Link href="/admin/ventas/buscar">Búsqueda avanzada</Link>
              </Button> */}
              <Button asChild variant="success" size="sm">
                <Link href="/admin/ventas/nueva">Crear venta manual</Link>
              </Button>
            </div>
          </header>

           <PaymentReconciliationPanel reload={reload} />

           <section className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl bg-white shadow-sm ring-1 ring-emerald-500/20 p-4">
              <p className="admin-eyebrow text-emerald-700">Ventas de hoy</p>
               <p className="admin-metric mt-2 text-gray-900">{today?.count ?? '—'}</p>
              <p className="text-xs text-gray-500">
                 Reservas programadas para hoy{today ? ` (${formatShortDate(today.date)})` : ''}
              </p>
            </div>
            <div className="rounded-2xl bg-white shadow-sm ring-1 ring-emerald-500/20 p-4">
              <p className="admin-eyebrow text-emerald-700">Personas de hoy</p>
               <p className="admin-metric mt-2 text-gray-900">{today?.people ?? '—'}</p>
              <p className="text-xs text-gray-500">Sumando todas las ventas de hoy</p>
            </div>
            <div className="rounded-2xl bg-white shadow-sm ring-1 ring-emerald-500/20 p-4">
               <p className="admin-eyebrow text-emerald-700">Importes de hoy</p>
               <div className="admin-metric mt-2 space-y-1 text-gray-900">
                 {today?.amounts.length ? today.amounts.map(({ currency, amount }) =>
                   <p key={currency}>{currency} {(amount / 100).toLocaleString('es-AR', fractionDigitsForCents(amount))}</p>)
                   : '—'}
               </div>
               <p className="text-xs text-gray-500">{today?.hasUnverifiedAmount ? 'Hay importes por verificar.' : 'Total vigente de las reservas, por moneda.'}</p>
            </div>
          </section>

          <section aria-label="Filtros de ventas" data-expanded={moreFiltersOpen}
            className="admin-sales-filters rounded-2xl bg-white shadow-sm ring-1 ring-black/5 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <nav className="admin-sales-views" aria-label="Vistas de reservas">
                {salesViews.map(key => {
                  const { icon: Icon, label, detail } = viewOptions[key];
                  return <button key={key} type="button" aria-pressed={view === key} title={detail} data-view={key}
                    onClick={() => setSelectedView(key)}>
                    <Icon size={16} aria-hidden="true" />{label}
                    <span aria-hidden="true">{activePage?.counts?.[key] ?? '–'}</span>
                  </button>;
                })}
              </nav>
              <div className="flex flex-wrap items-center gap-1">
                <Button asChild variant="ghost" size="sm"><Link href="/admin/auditoria?view=archives"><Trash2 aria-hidden="true" /> Eliminadas</Link></Button>
                {(departureFrom || departureTo) && <Button type="button" variant="ghost" onClick={() => {
                  setDepartureFrom('');
                  setDepartureTo('');
                }}>
                  <X aria-hidden="true" /> Limpiar fechas
                </Button>}
                <Button type="button" variant="outline" onClick={clearFilters} disabled={!hasFilters}>
                  <X aria-hidden="true" /> Limpiar filtros
                </Button>
              </div>
            </div>
            <p className="admin-caption" aria-live="polite">{viewOptions[view].detail}</p>
            <div className="admin-sales-fields">
              <div>
                <label htmlFor="sales-search">Buscar venta</label>
                <div className="admin-sales-search relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <Input
                    id="sales-search"
                    type="search"
                    aria-label="Buscar ventas por cliente, pasajero, código, excursión, importe u otros datos"
                    title="Combiná palabras para buscar. Usá #000106 para buscar un código exacto."
                    placeholder="Cliente, código…"
                    maxLength={200}
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    className="[&::-webkit-search-cancel-button]:hidden"
                  />
                  {searchInput && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Limpiar búsqueda"
                      className="absolute right-2 top-1/2 -translate-y-1/2"
                      onClick={() => {
                        setSearchInput('');
                        setSearchTerm('');
                      }}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="sales-excursion">Excursión</label>
                <AdminCatalogSelect id="sales-excursion" label="Filtrar por excursión" value={filterPackageId} onValueChange={setFilterPackageId}
                  options={[{ value: 'all', label: 'Todas' }, ...paquetes.map((p) => ({ value: p.id, label: p.titulo, detail: p.destino, keywords: p.slug }))]} />
              </div>

              <div>
                <label htmlFor="sales-from">Excursión desde</label>
                <AdminDatePicker id="sales-from" aria-label="Fecha de excursión desde" value={departureFrom}
                  max={departureTo || undefined} onValueChange={setDepartureFrom} />
              </div>
              <div>
                <label htmlFor="sales-to">Excursión hasta</label>
                <AdminDatePicker id="sales-to" aria-label="Fecha de excursión hasta" value={departureTo}
                  min={departureFrom || undefined} onValueChange={setDepartureTo} />
              </div>
              <Button type="button" variant="outline" className="admin-sales-expand" aria-expanded={moreFiltersOpen}
                onClick={() => setMoreFiltersOpen(open => !open)}>
                <SlidersHorizontal aria-hidden="true" />
                {moreFiltersOpen ? 'Ocultar filtros' : 'Estado, canal y adicionales'}
                {moreFilterCount > 0 && ` (${moreFilterCount})`}
              </Button>
              <label className="admin-sales-extra">Adicionales
                <select value={extrasFilter} onChange={(event) => {
                  setExtrasFilter(event.target.value);
                  if (event.target.value === 'without') { setExtraName(''); setExtraTerm(''); }
                }}>
                  <option value="all">Todos</option><option value="with">Con adicionales</option><option value="without">Sin adicionales</option>
                </select>
              </label>
              {extrasFilter !== 'without' && <label className="admin-sales-extra">Nombre del adicional
                <Input type="search" aria-label="Buscar por nombre de adicional" placeholder="Buscar adicional…"
                  value={extraName} maxLength={120} onChange={(event) => setExtraName(event.target.value)} />
              </label>}
            </div>

            <div className="admin-reservation-filters flex flex-wrap items-center justify-between gap-3">
              {visibleStatuses.length > 0 && (
                <div role="group" aria-label="Estados de la venta" className="flex flex-wrap items-center gap-1.5">
                  <span className="admin-caption mr-1">Estado</span>
                  {visibleStatuses.map(([value, label]) => (
                    <Button key={value} variant="outline" aria-pressed={statusFilters.includes(value)}
                      size="sm" className="text-xs rounded-full" onClick={() => toggleStatus(value)}>
                      {label}
                    </Button>
                  ))}
                </div>
              )}
              <div role="group" aria-label="Canal de venta" className="flex flex-wrap items-center gap-1.5">
                <span className="admin-caption mr-1">Canal</span>
                {paymentOptions.map((opt) => (
                  <Button key={opt.value} variant="outline" aria-pressed={paymentMethodFilter === opt.value}
                    size="sm" className="text-xs rounded-full" onClick={() => setPaymentMethodFilter(opt.value)}>
                    {opt.value === 'all' ? 'Todos' : opt.label}
                  </Button>
                ))}
              </div>
            </div>
          </section>

          <section className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/5 px-4 py-3">
              <p className="text-sm text-gray-600" aria-live="polite">
                {activePage && !activePage.error && <strong className="mr-3">
                  {activePage.total} {activePage.total === 1 ? 'resultado' : 'resultados'}
                </strong>}
                {selectedReservationIds.size > 0
                  ? `${selectedReservationIds.size} reserva${selectedReservationIds.size === 1 ? '' : 's'} seleccionada${selectedReservationIds.size === 1 ? '' : 's'}`
                  : 'Seleccioná reservas para eliminarlas en lote'}
              </p>
              {selectedReservationIds.size > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={bulkDeleteLoading}
                    onClick={() => setSelectedReservationIds(new Set())}
                  >
                    Limpiar selección
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={bulkDeleteLoading}
                    onClick={openBulkDelete}
                  >
                    {bulkDeleteLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    {bulkDeleteLoading ? 'Eliminando…' : 'Eliminar seleccionadas'}
                  </Button>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <Table className="min-w-[1040px] text-sm">
              <TableHeader className="[&_tr]:border-black/5">
                <TableRow className="border-black/5 hover:bg-transparent">
                  <TableHead className="w-12 px-3 text-center">
                    <Checkbox
                      aria-label="Seleccionar todas las reservas de esta página"
                      checked={pageCheckboxState}
                      disabled={selectablePageIds.length === 0 || bulkDeleteLoading}
                      onCheckedChange={(checked) => togglePageSelection(checked === true)}
                    />
                  </TableHead>
                  <SalesSortHeader fields={['package', 'code']} sorting={sorting} onSort={setSorting} />
                  <SalesSortHeader fields={['customer']} sorting={sorting} onSort={setSorting} />
                  <SalesSortHeader fields={['date', 'createdAt']} sorting={sorting} onSort={setSorting} />
                  <SalesSortHeader fields={['amount']} sorting={sorting} onSort={setSorting} />
                  <TableHead className="w-[220px] px-4 text-center">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ventasPaginadas.length === 0 ? (
                  <TableRow className="border-black/5">
                    <TableCell colSpan={6} className="px-4 py-10 text-center text-gray-500" aria-live="polite">
                      {!activePage ? 'Buscando ventas…'
                        : activePage.error ? <Button variant="outline" onClick={() => setReload((value) => value + 1)}>No se pudieron cargar las ventas. Reintentar</Button>
                        : activePage.counts?.all ? <div className="flex flex-wrap items-center justify-center gap-3">
                            No hay coincidencias en {viewOptions[view].label}.
                            <Button variant="outline" onClick={() => setSelectedView('all')}>Ver en Todas ({activePage.counts.all})</Button>
                          </div>
                        : hasFilters ? 'No hay ventas que coincidan con los filtros' : 'No hay ventas para mostrar'}
                    </TableCell>
                  </TableRow>
                ) : (
                  ventasPaginadas.map((sale) => {
                    if (sale.kind === 'order') {
                      const order = sale.order;
                      const firstItem = order.items?.[0];

                      return (
                        <TableRow key={`order-${order.id}`} className="border-black/5 bg-amber-50/30 hover:bg-amber-50/50">
                          <TableCell className="px-3" aria-label="Las órdenes de pago no se pueden seleccionar para borrar" />
                          <TableCell className="px-4">
                            <div className="min-w-0">
                              <div className="font-semibold text-gray-900 truncate max-w-[320px]">
                                {firstItem?.packageTitle || 'Orden sin paquete'}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className="text-[11px]">
                                  {paymentMethodLabel('mercadopago')}
                                </Badge>
                                 <Badge variant="outline" className="text-[11px]">
                                   Orden
                                 </Badge>
                                 <Badge variant="outline" className="admin-reservation-status" data-reservation-status={sale.filterStatus}>
                                   {orderStatusLabel(order)}
                                 </Badge>
                                <span className="text-[11px] text-gray-400 font-mono">{order.id}</span>
                              </div>
                            </div>
                          </TableCell>

                          <TableCell>
                            <div className="min-w-0">
                              <div className="font-medium text-gray-900 truncate max-w-[220px]">
                                {order.customer?.name || '—'}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1 text-[11px] text-gray-500 truncate max-w-[220px]">
                                <Mail className="h-3.5 w-3.5" />
                                {order.customer?.email || 'Email no registrado'}
                              </div>
                            </div>
                          </TableCell>

                          <TableCell>
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-1 text-gray-700">
                                <Calendar className="h-4 w-4 text-gray-400" />
                                <span>{formatDate(firstItem?.date)}</span>
                              </div>
                              <div className="text-[11px] text-gray-400">Compra: {formatDateTime(order.createdAt)}</div>
                            </div>
                          </TableCell>

                          <TableCell className="font-medium text-gray-900">
                            {formatAmount(order.amountTotal, order.currency)}
                            <div className="mt-0.5 text-[11px] text-gray-400">
                              {sale.people} persona{sale.people !== 1 ? 's' : ''}
                            </div>
                            {(() => {
                              const extras = [...new Set((order.items ?? []).flatMap((item) => formatReservationExtras(item.selectedExtras)))];
                              const hasExtras = extras.length > 0 || order.items?.some((item) => (item.extrasTotalAmount ?? 0) > 0);
                              return hasExtras ? <div className="mt-1 max-w-[220px] whitespace-normal break-words text-xs text-slate-600">
                                Adicionales: {extras.join(' · ') || 'Registrados'}
                              </div> : null;
                            })()}
                          </TableCell>

                          <TableCell className="w-[220px] px-4 text-center">
                            <div className="mx-auto inline-flex w-full items-center justify-center">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                className="rounded-full"
                                title="Copiar ID de orden"
                                aria-label="Copiar ID de orden"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(order.id);
                                    toast.success('ID de orden copiado');
                                  } catch {
                                    toast.error('No pudimos copiar el ID');
                                  }
                                }}
                              >
                                <Copy className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    }

                     const r = sale.reservation;
                     const extras = formatReservationExtras(r.selectedExtras);
                    const operation = reservationOperationLabels(r);
                    const isBusy = actionLoadingId === r.id;
                    const ventaStatuses = buildVentaStatuses(r);
                    const paymentLabel = paymentMethodLabel(r.pricingSnapshot?.paymentMethod ?? r.paymentMethod);
                    const paymentVariant =
                      ventaStatuses.paymentMethod === 'mercadopago'
                        ? 'default'
                        : ventaStatuses.paymentMethod === 'admin'
                          ? 'outline'
                          : 'secondary';
                    return (
                      <TableRow key={r.id} className="border-black/5 hover:bg-black/[0.02]">
                        <TableCell className="px-3 text-center">
                          <Checkbox
                            aria-label={`Seleccionar reserva ${r.customerName || r.id}`}
                            checked={selectedReservationIds.has(r.id)}
                            disabled={bulkDeleteLoading}
                            onCheckedChange={(checked) => toggleReservationSelection(r.id, checked === true)}
                          />
                        </TableCell>
                        <TableCell className="px-4">
                          <div className="min-w-0">
                            <div className="font-semibold text-gray-900 truncate max-w-[320px]">
                              {r.packageTitle || r.experienceTitle}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Badge variant={paymentVariant} className="text-[11px]">
                                {paymentLabel}
                              </Badge>
                               <ReservationStatusBadge status={r.businessStatus ?? r.status} />
                               {isRealizedSale(r) && <ReservationStatusBadge status="realized" />}
                               {r.referredBy?.vendorName && <Badge variant="outline" className="text-[11px]">Referido: {r.referredBy.vendorName}</Badge>}
                              <span className="text-[11px] text-gray-400 font-mono">
                                {r.reservationCode || 'Sin código'}
                              </span>
                            </div>
                            <dl className="mt-2 max-w-[320px] space-y-0.5 whitespace-normal break-words text-xs text-slate-600">
                              <div><dt className="inline font-medium">Hotel vendedor: </dt><dd className="inline">{operation.sellerHotel}</dd></div>
                              <div><dt className="inline font-medium">{operation.pickupLabel}: </dt><dd className="inline">{operation.pickup}{operation.pickupTime ? ` · ${operation.pickupTime}` : ''}</dd></div>
                              <div><dt className="inline font-medium">Proveedor: </dt><dd className="inline">{operation.providers}</dd></div>
                               {r.operations?.channel && <div><dt className="inline font-medium">Canal: </dt><dd className="inline">{salesChannelLabel(r.operations.channel)}</dd></div>}
                               {(r.hasExtras || extras.length > 0) && <div><dt className="inline font-medium">Adicionales: </dt>
                                 <dd className="inline">{extras.join(' · ') || 'Ver en la reserva'}</dd></div>}
                            </dl>
                          </div>
                         </TableCell>

                        <TableCell>
                          <div className="min-w-0">
                            <div className="font-medium text-gray-900 truncate max-w-[220px]">
                              {r.customerName || '—'}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-gray-500 truncate max-w-[220px]">
                              <Mail className="h-3.5 w-3.5" />
                              {r.customerEmail || 'Email no registrado'}
                            </div>
                          </div>
                        </TableCell>

                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1 text-gray-700">
                              <Calendar className="h-4 w-4 text-gray-400" />
                              <span>{formatDate(r.date)}</span>
                            </div>
                            <div className="text-[11px] text-gray-400">Compra: {formatDateTime(r.createdAt)}</div>
                          </div>
                        </TableCell>

                        <TableCell className="font-medium text-gray-900">
                           {r.financialTotal === null ? 'Importe a confirmar' : formatAmount(r.financialTotal, r.currency)}
                          <div className="mt-0.5 text-[11px] text-gray-400">
                            {r.people} persona{r.people !== 1 ? 's' : ''}
                          </div>
                          {(() => {
                            const unitAmount = getUnitAmountFromReservation(r);
                            if (!unitAmount) return null;
                            return (
                              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-gray-400">
                                {unitAmount ? (
                                  <span>Unit: {formatAmount(unitAmount, r.currency)}</span>
                                ) : null}
                              </div>
                            );
                          })()}
                        </TableCell>

                        <TableCell className="w-[220px] px-4">
                          <div role="group" aria-label={`Acciones para ${r.customerName || 'reserva'}`} className="flex flex-nowrap items-center justify-center gap-1.5">
                            <Button asChild variant="outline" size="icon-sm" className="rounded-lg" title="Ver reserva" aria-label="Ver reserva">
                              <Link href={`/admin/ventas/${r.id}`}>
                                <Eye className="h-3.5 w-3.5" />
                              </Link>
                            </Button>
                            <Button asChild variant="outline" size="icon-sm" className="rounded-lg" title="Duplicar reserva" aria-label="Duplicar reserva">
                              <Link href={`/admin/ventas/nueva?duplicateFrom=${encodeURIComponent(r.id)}`}>
                                <CopyPlus className="h-3.5 w-3.5" />
                              </Link>
                            </Button>
                            <Button variant="outline" size="icon-sm" className="rounded-lg" title="Descargar voucher PDF" aria-label="Descargar voucher PDF" disabled={isBusy} onClick={() => void downloadVoucher(r)}>
                              {isBusy && actionLoadingType === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />}
                            </Button>
                            {r.status !== 'cancelled' && (
                               <Button variant="outline" size="sm" className="rounded-lg border-amber-200 text-amber-800" title="Cancelar reserva" disabled={isBusy} onClick={() => openCancel(r)}>
                                 Cancelar
                              </Button>
                            )}
                             <Button variant="outline" size="sm" className="rounded-lg border-rose-200 text-rose-700" title="Eliminar reserva" disabled={isBusy} onClick={() => openDelete(r)}>
                               {isBusy && actionLoadingType === 'delete' && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Eliminar
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
              </Table>
            </div>
          </section>

          <nav aria-label="Paginación de ventas" className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm">
              <Select value={String(itemsPerPage)} onValueChange={(value) => setItemsPerPage(Number(value))}>
                <SelectTrigger aria-label="Ventas por página" className="w-20"><SelectValue /></SelectTrigger>
                <SelectContent>{[10, 25, 50, 100].map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}</SelectContent>
              </Select>
              <span>por página</span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={!cursors.length} onClick={() => setPagination({ query, cursors: cursors.slice(0, -1) })}>Anterior</Button>
              <span className="text-sm" aria-live="polite">Página {cursors.length + 1}
                {activePage && !activePage.error && ` de ${Math.max(1, Math.ceil(activePage.total / itemsPerPage))}`}
              </span>
              <Button variant="outline" size="sm" disabled={!activePage?.next} onClick={() => {
                if (activePage?.next) setPagination({ query, cursors: [...cursors, activePage.next] });
              }}>Siguiente</Button>
            </div>
          </nav>
        </div>
      </AdminLayout>

      {/* Alert: Cancelar */}
      <AlertDialog open={dialog.type === 'cancel'} onOpenChange={(open) => !open && setDialog({ type: 'none' })}>
        <AlertDialogContent className="rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cancelar la venta?</AlertDialogTitle>
            <AlertDialogDescription>
              La reserva pasará a Canceladas. La ficha y su historial permanecerán disponibles.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={dialog.type === 'cancel' && actionLoadingId === dialog.reserva.id}>Volver</AlertDialogCancel>
            <AlertDialogAction
              disabled={dialog.type === 'cancel' && actionLoadingId === dialog.reserva.id}
              onClick={(event) => {
                event.preventDefault();
                void runCancel();
              }}
              className="bg-amber-700 hover:bg-amber-800"
            >
              {dialog.type === 'cancel' && actionLoadingId === dialog.reserva.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              Cancelar reserva
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </ProtectedRoute>
  );
}
