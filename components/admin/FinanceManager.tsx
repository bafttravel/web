'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDownLeft, ArrowUpRight, Buildings, Clock, DownloadSimple, Eye, FileText, Globe, Handshake, MagnifyingGlass, Money, Scales, SlidersHorizontal, Storefront, SuitcaseSimple, WhatsappLogo, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { operationsFetch, uploadFinanceReceipt } from '@/lib/operations/client';
import { getAuthInstance } from '@/lib/firebase';
import { liquidationFilters, matchesLiquidationFilters, summarizeBaftravelLiquidation } from '@/lib/operations/finance';
import { buildHotelAccounts, canSettleHotelReservation, hotelAccountFilters, hotelAccountMatchesFilter, hotelAccountTotals, parseHotelAccountFilter, type HotelAccountFilter, type HotelAccountMovement, type HotelAccountParty, type HotelCurrencyReview, type HotelMoneyMovement } from '@/lib/operations/hotel-accounts';
import type { LiquidationReservation, buildFinancialDashboard } from '@/lib/operations/finance';
import type { BusinessReservation } from '@/lib/operations/calculations';
import { buildProviderPaymentRows, providerPaymentRowVisible, providerPaymentTotals, type ProviderPaymentRow } from '@/lib/operations/provider-payments';
import type { FinanceDetailTarget, FinanceReservationDetail } from '@/lib/operations/finance-detail';
import type { LedgerEntry } from '@/lib/operations/types';
import { paymentMethodLabel } from '@/lib/operations/labels';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { currencyWarning } from '@/lib/operations/currency';
import { matchesDepartureRange, paymentSections, paymentPartyKind, paymentLimit, paymentMoneyFormatter, parsePaymentView, paymentEntryLabels, type PaymentView } from '@/lib/admin/payments';
import { createPaymentSearch, PAYMENT_SEARCH_MAX_LENGTH } from '@/lib/admin/payment-search';
import AdminDatePicker from './AdminDatePicker';
import AdminFilePicker from './AdminFilePicker';
import AdminCatalogSelect from './AdminCatalogSelect';
import FinanceDetailDialog, { type FinanceDetailLoader } from './FinanceDetailDialog';
import FinanceSkeleton from './FinanceSkeleton';
import HotelAccountsList from './HotelAccountsList';
import HotelSettlementDialog from './HotelSettlementDialog';
import ProviderPaymentsList from './ProviderPaymentsList';
import BaftravelLiquidationsTable from './BaftravelLiquidationsTable';
import HistoricalRatesDialog from './HistoricalRatesDialog';
import ServiceReviewDialog from './ServiceReviewDialog';
import type { HotelAccountSection } from './HotelAccountDetail';
import { RECEIPT_ACCEPT, RECEIPT_MAX_SIZE } from '@/lib/admin/files';

export type FinanceData = Omit<ReturnType<typeof buildFinancialDashboard>, 'cash'> & {
  currency: string; counterparties: HotelAccountParty[];
  reservations: Array<Pick<BusinessReservation, 'id' | 'reservationCode' | 'date' | 'packageTitle' | 'experienceTitle' | 'customerName' | 'currency'> & { name: string; hotelId: string }>;
  ledger: LedgerEntry[];
  hotelCurrencyReview: HotelCurrencyReview[];
  baftravelLiquidation?: { reservations: LiquidationReservation[] };
};
type Obligation = FinanceData['obligations'][number];
type PaymentFormKind = 'provider_payment' | 'offset';
const paymentSectionIcons = { proveedores: Handshake, 'cuentas-hoteles': Buildings, liquidaciones: FileText };
const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const newEntry = (kind: PaymentFormKind, counterpartyId = '') => ({ kind, counterpartyId, reservationId: '', pairedReservationId: '', amount: '', method: kind === 'offset' ? 'credit_balance' : 'transfer', note: '', occurredAt: day(), receiptUrl: '' });
const loadFinancials = (currency: string) => operationsFetch<FinanceData>(`/api/admin/finanzas?currency=${currency}`);
const loadReservationDetail: FinanceDetailLoader = (target, signal) => {
  const params = new URLSearchParams(target.reservationId ? { reserva: target.reservationId } : { movimiento: target.movementId ?? '' });
  return operationsFetch<FinanceReservationDetail>(`/api/admin/finanzas/detalle?${params}`, { signal });
};

export default function FinanceManager({ loader = loadFinancials, detailLoader = loadReservationDetail, preview = false, initialView = 'proveedores', initialHotelFilter = 'pending' }: {
  loader?: typeof loadFinancials; detailLoader?: FinanceDetailLoader; preview?: boolean; initialView?: PaymentView; initialHotelFilter?: HotelAccountFilter;
}) {
  const [currency, setCurrency] = useState('ARS');
  const [data, setData] = useState<FinanceData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<PaymentView>(() => parsePaymentView(initialView));
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [party, setParty] = useState('');
  const [vendor, setVendor] = useState('');
  const [excursion, setExcursion] = useState(''); const [settled, setSettled] = useState('all');
  const [hotelFilter, setHotelFilter] = useState(initialHotelFilter);
  const [departureFrom, setDepartureFrom] = useState(''); const [departureTo, setDepartureTo] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [showRateReview, setShowRateReview] = useState(false);
  const [showServiceReview, setShowServiceReview] = useState(false);
  const [hotelSettlement, setHotelSettlement] = useState<{ kind: HotelMoneyMovement; hotelId: string; reservationId?: string } | null>(null);
  const [entry, setEntry] = useState(() => newEntry('provider_payment'));
  const [receiptFile, setReceiptFile] = useState<File | undefined>();
  const [detailTarget, setDetailTarget] = useState<FinanceDetailTarget | null>(null);
  const [hotelDetail, setHotelDetail] = useState<{ id: string; section: HotelAccountSection } | null>(null);
  const [providerDetailId, setProviderDetailId] = useState<string | null>(null);
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const hotelSettlementTrigger = useRef<HTMLElement | null>(null);
  const requestId = useRef(crypto.randomUUID());
  const attemptedDate = useRef<{ date: string; occurredAt: string } | null>(null);
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const n = ++sequence.current; setLoading(true); setError('');
    try { const result = await loader(currency); if (n === sequence.current) setData(result); }
    catch (e) { if (n === sequence.current) { setError(e instanceof Error ? e.message : 'No se pudieron cargar los pagos'); setData(null); } }
    finally { if (n === sequence.current) setLoading(false); }
  }, [currency, loader]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (preview || showForm || hotelSettlement) return;
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [hotelSettlement, load, preview, showForm]);
  const money = useMemo(() => paymentMoneyFormatter(currency), [currency]);
  const search = useMemo(() => createPaymentSearch(query, currency), [query, currency]);
  const section = paymentSections.find((item) => item.id === view);
  const partyKind = paymentPartyKind(view);
  const isProvider = view === 'proveedores';
  const isHotelAccounts = view === 'cuentas-hoteles';
  const parties = (data?.counterparties ?? []).filter((p) => p.kind === partyKind);
  const partyLabel = partyKind === 'provider' ? 'Proveedor' : 'Hotel';
  const providerRows = useMemo(() => isProvider && data
    ? buildProviderPaymentRows(data.obligations, data.ledger, data.reservations, data.counterparties, currency) : [], [isProvider, data, currency]);
  const visibleProviderRows = providerRows.filter((row) =>
    providerPaymentRowVisible(row, { providerId: party, excursion, state: settled, from: departureFrom, to: departureTo }) &&
    (!search || search.provider(row)));
  const providerTotals = providerPaymentTotals(visibleProviderRows);
  const providerDetail = providerRows.find((row) => row.id === providerDetailId);
  const hotelAccounts = useMemo(() => {
    if (!isHotelAccounts || !data) return [];
    return buildHotelAccounts(data.counterparties, data.obligations, data.hotelCurrencyReview,
      { hotelId: party, excursion, from: departureFrom, to: departureTo });
  }, [data, isHotelAccounts, party, excursion, departureFrom, departureTo]);
  const visibleHotelAccounts = hotelAccounts.filter((account) => hotelAccountMatchesFilter(account, hotelFilter) && (!search || search.hotelAccount(account)));
  const detailAccount = hotelAccounts.find((account) => account.id === hotelDetail?.id);
  const hotelTotals = hotelAccountTotals(visibleHotelAccounts);
  const liquidationRows = data?.baftravelLiquidation?.reservations ?? [];
  const liquidationReservations = view === 'liquidaciones' ? liquidationRows.filter((reservation) =>
    matchesLiquidationFilters(reservation, { hotel: party, vendor, excursion, from: departureFrom, to: departureTo, state: settled }) &&
    (!search || search.liquidation(reservation)),
  ) : [];
  const liquidationSummary = summarizeBaftravelLiquidation(liquidationReservations);
  const liquidationChannels = [
    ...['whatsapp', 'front'].map((channel) => liquidationSummary.channels.find((item) => item.channel === channel)
      ?? { channel, count: 0, total: 0, unverifiedSales: 0, commission: 0, commissionNeedsReview: 0 }),
    ...liquidationSummary.channels.filter((item) => !['whatsapp', 'front'].includes(item.channel)),
  ].sort((a, b) => {
    const priority = (channel: string) => channel === 'whatsapp' ? 0 : channel === 'front' ? 1 : 2;
    return priority(a.channel) - priority(b.channel) || salesChannelLabel(a.channel).localeCompare(salesChannelLabel(b.channel), 'es');
  });
  const liquidationExcursions = [...new Set(liquidationRows.map((reservation) => reservation.excursion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const vendorOptions = new Map(liquidationRows.flatMap(({ vendor: seller }) => seller?.id ? [[seller.id, seller.name] as const] : []));
  const scopeRows = isHotelAccounts ? [...(data?.obligations ?? []).filter((row) => row.type === 'hotel'), ...(data?.hotelCurrencyReview ?? [])] : providerRows;
  const excursionOptions = view === 'liquidaciones' ? liquidationExcursions
    : [...new Set(scopeRows.map((row) => row.excursion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const partyOptions = new Map(scopeRows.map((row) => [row.counterpartyId, row.name || `${partyLabel} sin nombre`]));
  if (view === 'liquidaciones') {
    for (const { hotelId, hotel } of liquidationRows) if (hotelId && hotel) partyOptions.set(hotelId, hotel.name);
  }
  for (const item of parties) partyOptions.set(item.id, item.name || `${partyLabel} sin nombre`);
  const partyNames = useMemo(() => new Map(data?.counterparties.map(({ id, name }) => [id, name])), [data]);
  const reservationNames = useMemo(() => new Map(data?.reservations.map(({ id, name }) => [id, name])), [data]);
  const scopedReservationIds = (excursion || departureFrom || departureTo) && detailAccount
    ? new Set([...detailAccount.reservations, ...detailAccount.missingCurrency].map((row) => row.reservationId)) : null;
  const hotelLedger = scopedReservationIds ? data?.ledger.filter((entry) => scopedReservationIds.has(entry.reservationId)
    || !!entry.pairedReservationId && scopedReservationIds.has(entry.pairedReservationId)) : data?.ledger;
  const hotelSettlementRows = hotelSettlement ? (data?.obligations ?? []).filter((row) =>
    row.type === 'hotel' && row.counterpartyId === hotelSettlement.hotelId && matchesDepartureRange(row.date, departureFrom, departureTo)
    && canSettleHotelReservation(row, hotelSettlement.kind)) : [];
  const searchResultCount = view === 'liquidaciones' ? liquidationReservations.length : isHotelAccounts ? visibleHotelAccounts.length : visibleProviderRows.length;
  const searchEmpty = 'No hay resultados que coincidan con la búsqueda y los filtros.';
  const formPartyKind = entry.kind === 'provider_payment' ? 'provider' : 'hotel';
  const hotelObligations = hotelAccounts.find((account) => account.id === entry.counterpartyId)?.reservations ?? [];
  const kind = entry.kind;
  const linkedObligations = kind === 'provider_payment'
    ? (data?.obligations ?? []).filter((o) => o.type === 'provider' && o.counterpartyId === entry.counterpartyId &&
      !o.provisional && o.payable > 0 && matchesDepartureRange(o.date, departureFrom, departureTo))
    : hotelObligations.filter((o) => canSettleHotelReservation(o, kind));
  const linkedReservationIds = new Set(linkedObligations.map((o) => o.reservationId));
  const formReservations = (data?.reservations ?? []).filter((r) => linkedReservationIds.has(r.id));
  const selectedObligation = linkedObligations.find((o) => o.reservationId === entry.reservationId && o.counterpartyId === entry.counterpartyId);
  const offsetReceivables = kind === 'offset' ? hotelObligations.filter((o) =>
    !o.provisional && canSettleHotelReservation(o, 'hotel_receipt')) : [];
  const pairedObligation = offsetReceivables.find((o) => o.reservationId === (entry.pairedReservationId || entry.reservationId));
  const limit = selectedObligation ? paymentLimit(entry.kind, {
    payable: selectedObligation.payable, receivable: entry.kind === 'offset' ? pairedObligation?.receivable ?? 0 : selectedObligation.receivable,
  }) : undefined;
  const blocked = !selectedObligation || selectedObligation.provisional;
  const chooseView = (next: PaymentView, keepDates = false) => {
    setView(next); setQuery(''); setParty(''); setVendor(''); setExcursion(''); setSettled('all');
    if (!keepDates) { setDepartureFrom(''); setDepartureTo(''); }
  };
  const openEntry = (next: ReturnType<typeof newEntry>) => {
    requestId.current = crypto.randomUUID(); attemptedDate.current = null;
    setReceiptFile(undefined); setEntry(next); setShowForm(true);
  };
  const startSettlement = (o: Obligation, kind: PaymentFormKind) => {
    const amount = paymentLimit(kind, o);
    openEntry({ ...newEntry(kind, o.counterpartyId), reservationId: o.reservationId, amount: amount ? String(amount / 100) : '' });
  };
  const startProviderPayment = (row: ProviderPaymentRow) => {
    const obligation = data?.obligations.find((item) => item.id === row.id && item.type === 'provider');
    if (row.status === 'ready' && obligation) startSettlement(obligation, 'provider_payment');
  };
  const startHotelMovement = (kind: HotelAccountMovement, hotelId: string, reservation?: Obligation) => {
    if (kind !== 'offset') {
      hotelSettlementTrigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      setHotelSettlement({ kind, hotelId, reservationId: reservation?.reservationId });
      return;
    }
    const eligible = hotelAccounts.find((account) => account.id === hotelId)?.reservations.filter((row) => canSettleHotelReservation(row, kind));
    const selected = reservation ?? (eligible?.length === 1 ? eligible[0] : undefined);
    if (selected) startSettlement(selected, kind);
    else openEntry(newEntry(kind, hotelId));
  };
  const selectReservation = (reservationId: string) => {
    const o = linkedObligations.find((row) => row.reservationId === reservationId);
    const amount = o ? paymentLimit(entry.kind, o) : 0;
    setEntry({ ...entry, reservationId, pairedReservationId: '', counterpartyId: o?.counterpartyId ?? entry.counterpartyId, amount: amount ? String(amount / 100) : '' });
  };
  const save = async () => {
    if (preview) { toast.info('Vista de prueba: no se registran movimientos'); return; }
    const amount = Math.round(Number(entry.amount) * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0) { toast.error('Ingresá un importe válido'); return; }
    if (blocked || limit === undefined || amount > limit) { toast.error('Revisá la reserva y el importe pendiente antes de continuar'); return; }
    setBusy(true);
    try {
      if (attemptedDate.current?.date !== entry.occurredAt) {
        const occurredAt = entry.occurredAt === day() ? new Date().toISOString() : new Date(`${entry.occurredAt}T12:00:00-03:00`).toISOString();
        attemptedDate.current = { date: entry.occurredAt, occurredAt };
      }
      const { occurredAt } = attemptedDate.current;
      await operationsFetch('/api/admin/finanzas', { method: 'POST', body: JSON.stringify({ ...entry, amount, currency, occurredAt, expectedBalance: limit, requestId: requestId.current }) });
      requestId.current = crypto.randomUUID();
      toast.success('Movimiento registrado');
      await load();
      setShowForm(false);
      setEntry(newEntry(entry.kind));
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo guardar'); } finally { setBusy(false); }
  };
  const exportExcel = async () => {
    setBusy(true);
    try {
      const token = await getAuthInstance().currentUser?.getIdToken(); const params = new URLSearchParams({ currency, seccion: view, party, excursion, estado: isHotelAccounts ? hotelFilter : settled, desde: departureFrom, hasta: departureTo, format: 'xlsx' });
      if (search) params.set('q', query.trim());
      if (view === 'liquidaciones' && vendor) params.set('vendor', vendor);
      const response = await fetch(`/api/admin/finanzas?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error('No se pudo generar Excel');
       const fileNames: Record<PaymentView, string> = {
          proveedores: 'BAFT-Pagos-a-proveedores', 'cuentas-hoteles': 'BAFT-Cuentas-de-hoteles', liquidaciones: 'BAFT-Liquidaciones-BAFT',
       };
       const fileName = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/i)?.[1]
         ?? `${fileNames[view]}-${currency}-${Date.now()}.xlsx`;
       const url = URL.createObjectURL(await response.blob()); const a = document.createElement('a'); a.href = url; a.download = fileName; a.click(); URL.revokeObjectURL(url);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Error de exportación'); } finally { setBusy(false); }
  };
  const uploadReceipt = async (file: File) => {
    if (preview) { setReceiptFile(file); return; }
    setBusy(true);
    try {
      const receiptUrl = await uploadFinanceReceipt(file);
      setEntry((e) => ({ ...e, receiptUrl })); setReceiptFile(file); toast.success('Comprobante adjuntado');
    } finally { setBusy(false); }
  };
  const reverse = async (original: LedgerEntry) => {
    if (preview) { toast.info('Vista de prueba: no se anulan movimientos'); return; }
    const note = window.prompt('¿Por qué querés anular este movimiento? El original quedará en el historial:'); if (!note?.trim()) return;
    if (note.trim().length < 3) { toast.error('El motivo de anulación debe tener al menos 3 caracteres'); return; }
    setBusy(true);
    try {
      await operationsFetch('/api/admin/finanzas', { method: 'POST', body: JSON.stringify({ ...original, kind: 'reversal', reversalOf: original.id, note, occurredAt: new Date().toISOString(), requestId: crypto.randomUUID() }) });
      toast.success('Movimiento anulado');
      await load();
      setDetailTarget((current) => current && { ...current });
    }
    catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo anular'); } finally { setBusy(false); }
  };
  const closeDetail = () => { setDetailTarget(null); setHotelDetail(null); setProviderDetailId(null); };
  const openProviderDetail = (row: ProviderPaymentRow, trigger: HTMLButtonElement) => {
    detailTrigger.current = trigger;
    setProviderDetailId(row.id);
    const movementId = row.movements[0]?.payment.id;
    setDetailTarget(row.reservationId && row.status !== 'historical' ? { reservationId: row.reservationId, movementId } : { movementId });
  };
  const openHotelDetail = (id: string, trigger: HTMLButtonElement) => {
    const account = hotelAccounts.find((item) => item.id === id);
    if (!account) return;
    detailTrigger.current = trigger;
    setDetailTarget(null);
    setHotelDetail({ id, section: account.status === 'settled' ? 'history' : 'pending' });
  };
  const viewDetail = (target: FinanceDetailTarget, label: string) =>
    <Button type="button" variant="outline" size="icon-sm" title="Ver detalle" aria-label={label} aria-haspopup="dialog"
      onClick={(event) => { detailTrigger.current = event.currentTarget; setDetailTarget(target); }}>
      <Eye size={16} aria-hidden="true" />
    </Button>;
  const balanceCards = isHotelAccounts ? [
    { label: 'Por cobrar', value: money(hotelTotals.receivable), context: `Hoteles → BAFT · ${currency}`, tone: 'receivable', icon: ArrowDownLeft },
    { label: 'Por pagar', value: money(hotelTotals.payable), context: `BAFT → hoteles · ${currency}`, tone: 'payable', icon: ArrowUpRight },
    { label: 'Saldo neto', value: money(hotelTotals.receivable - hotelTotals.payable), context: `Por cobrar − por pagar · ${currency}`, tone: 'total', icon: Scales },
  ] : [
    { label: 'Por pagar ahora', value: money(providerTotals.payable), context: `Saldos habilitados de la lista · ${currency}`, tone: 'payable', icon: ArrowUpRight },
    { label: 'Pagado', value: money(providerTotals.paid), context: `Pagos vigentes de la lista · ${currency}`, tone: 'receivable', icon: Money },
    { label: 'Sin realizar o por revisar', value: providerTotals.waiting + providerTotals.review,
      context: `${providerTotals.waiting} sin realizar · ${providerTotals.review} por revisar`, tone: 'total', icon: Clock },
  ];

  return <div className="admin-finance space-y-6">
    <header className="admin-page-heading flex flex-wrap items-end justify-between gap-3">
      <div><p className="admin-eyebrow">ADMINISTRACIÓN</p><h1>Pagos</h1><p>Pagos, cobros y saldos de hoteles y proveedores.</p></div>
      {!preview && <Button type="button" variant="outline" onClick={() => setShowRateReview(true)}>Recalcular tarifas históricas</Button>}
    </header>
    {showRateReview && <HistoricalRatesDialog onClose={() => setShowRateReview(false)} onApplied={() => void load()} />}
    {showServiceReview && <ServiceReviewDialog onClose={() => setShowServiceReview(false)} onApplied={() => void load()} />}
    <nav className="admin-payment-tasks" aria-label="Secciones de pagos">
      {paymentSections.map(({ id, tabLabel }) => {
        const Icon = paymentSectionIcons[id];
        return <button key={id} type="button" aria-current={view === id ? 'page' : undefined} onClick={() => chooseView(id)}>
          <Icon size={17} aria-hidden="true" />
          <span>{tabLabel}</span>
        </button>;
      })}
      {loading && data && <span className="admin-payment-refresh" role="status">
        <span className="sr-only">Actualizando pagos</span>
      </span>}
    </nav>
    {error && <div role="alert"><p className="text-red-700">{error}</p><Button variant="outline" onClick={() => void load()}>Reintentar</Button></div>}
    {!data && !error && <FinanceSkeleton view={view} />}
    {data && <div className="space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
      {currencyWarning(data.currencyIssues) && <p role="alert" className="dash-data-quality">{currencyWarning(data.currencyIssues)}</p>}
        {view === 'liquidaciones' ? <div className="admin-finance-metrics admin-baftravel-metrics">
           <div className="admin-liquidation-excursions">
             <header><SuitcaseSimple size={25} aria-hidden="true" /><h3>Reservas</h3></header>
             <p><span>Cantidad</span><strong>{liquidationSummary.count}</strong></p>
              <p><span>Venta neta{liquidationSummary.unverifiedSales > 0 && ' calculada'}</span>
                <strong>{liquidationSummary.count > 0 && liquidationSummary.count === liquidationSummary.unverifiedSales ? 'Por revisar' : money(liquidationSummary.total)}</strong></p>
           </div>
           <div className="admin-liquidation-revenue">
             <header><Money size={25} aria-hidden="true" /><h3>Resultado BAFT</h3></header>
             <p><span>Resultado calculado</span><strong>{liquidationSummary.count > 0 && liquidationSummary.count === liquidationSummary.commissionNeedsReview
               ? 'Por revisar' : money(liquidationSummary.commission)}</strong></p>
              <small>Venta neta menos los costos de proveedores y las comisiones de hoteles y vendedores.</small>
              {liquidationSummary.commissionNeedsReview > 0 && <small className="admin-balance-review">Reservas sin importe calculado: {liquidationSummary.commissionNeedsReview}.</small>}
           </div>
           {liquidationChannels.map((channel) => {
             const style = channel.channel === 'whatsapp' ? 'whatsapp' : channel.channel === 'front' ? 'front' : 'other';
             const Icon = style === 'whatsapp' ? WhatsappLogo : style === 'front' ? Storefront : Globe;
             return <div key={channel.channel} className={`admin-liquidation-${style}`}>
               <header><Icon size={25} aria-hidden="true" /><h3>Canal {salesChannelLabel(channel.channel)}</h3></header>
               <p><span>Cantidad</span><strong>{channel.count}</strong></p>
                <p><span>Venta neta{channel.unverifiedSales > 0 && ' calculada'}</span>
                  <strong>{channel.count > 0 && channel.count === channel.unverifiedSales ? 'Por revisar' : money(channel.total)}</strong></p>
               <p><span>Resultado calculado</span><strong>{channel.count > 0 && channel.count === channel.commissionNeedsReview
                 ? 'Por revisar' : money(channel.commission)}</strong></p>
                {channel.commissionNeedsReview > 0 && <small className="admin-balance-review">Reservas sin importe calculado: {channel.commissionNeedsReview}.</small>}
             </div>;
           })}
          </div> : <section className={`admin-finance-metrics admin-payment-balances${isHotelAccounts ? ' admin-hotel-balance-metrics' : ''}`}
             aria-label={isHotelAccounts ? 'Totales de las cuentas listadas' : 'Totales de proveedores listados'}>
            {balanceCards.map(({ label, value, context, tone, icon: Icon }) => <div key={label} data-tone={tone}>
              <header><h3>{label}</h3><span className="admin-payment-balance-icon"><Icon size={21} aria-hidden="true" /></span></header>
               <p><strong>{value}</strong></p>
               <span className="admin-payment-balance-context">{context}</span>
            </div>)}
          </section>}
       {isHotelAccounts && hotelTotals.review > 0 && <p className="dash-data-quality">Los totales de la lista incluyen solo importes calculados. Hay {hotelTotals.review === 1 ? '1 cuenta por revisar' : `${hotelTotals.review} cuentas por revisar`}.</p>}
        <header className="admin-payment-heading">
          <div><h2>{section?.label}</h2>{section && <p>{section.description}</p>}</div>
          {isProvider && !preview && <Button type="button" variant="outline" disabled={busy || loading} onClick={() => setShowServiceReview(true)}>
            <Clock size={17} /> Verificar servicios pendientes
          </Button>}
        </header>
        <section className="admin-payment-filter-panel" aria-labelledby="payment-filters-heading">
          <header className="admin-payment-filter-header">
            <div>
              <span className="admin-payment-filter-icon"><SlidersHorizontal size={19} aria-hidden="true" /></span>
              <h3 id="payment-filters-heading">Filtros</h3>
            </div>
            <Button className="admin-payment-export" variant="outline" disabled={preview || busy || loading} onClick={() => void exportExcel()}>
              <DownloadSimple size={16} aria-hidden="true" />
              {{ proveedores: 'Exportar pagos a proveedores', 'cuentas-hoteles': 'Exportar cuentas de hoteles', liquidaciones: 'Exportar Liquidaciones BAFT' }[view]}
            </Button>
          </header>
          <div className="admin-payment-filter-body">
           <div className={`admin-payment-filters${view === 'liquidaciones' ? '' : ' admin-payment-filters-accounts'}`}>
            <label>{partyLabel}<AdminCatalogSelect label={partyLabel} value={party} onValueChange={setParty}
              options={[{ value: '', label: 'Todos' }, ...Array.from(partyOptions, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'es'))]} /></label>
            <label>Excursión<AdminCatalogSelect label="Excursión" value={excursion} onValueChange={setExcursion}
              options={[{ value: '', label: 'Todas' }, ...excursionOptions.map((name) => ({ value: name, label: name }))]} /></label>
            {isHotelAccounts && <label className="admin-payment-filter-state">Estado<select value={hotelFilter} onChange={(event) => setHotelFilter(parseHotelAccountFilter(event.target.value))}>
              {Object.entries(hotelAccountFilters).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>}
            {isProvider && <label className="admin-payment-filter-state">Estado<select value={settled} onChange={(e) => setSettled(e.target.value)}><option value="all">Todos</option><option value="pending">Con saldo o por revisar</option><option value="settled">Saldados e históricos</option></select></label>}
             {view === 'liquidaciones' && <>
               <label>Vendedor<AdminCatalogSelect label="Vendedor" value={vendor} onValueChange={setVendor}
                 options={[{ value: '', label: 'Todos' }, ...Array.from(vendorOptions, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'es'))]} /></label>
               <label>Estado de liquidación<select aria-label="Estado de liquidación" value={settled} onChange={(event) => setSettled(event.target.value)}>
                 {Object.entries(liquidationFilters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
               </select></label>
            </>}
             <label>Fecha de excursión desde<AdminDatePicker aria-label="Fecha de excursión desde" value={departureFrom} max={departureTo || undefined} onValueChange={setDepartureFrom} /></label>
             <label>Fecha de excursión hasta<AdminDatePicker aria-label="Fecha de excursión hasta" value={departureTo} min={departureFrom || undefined} onValueChange={setDepartureTo} /></label>
             <label className="admin-payment-filter-currency">Moneda<select aria-label="Moneda de pagos" disabled={busy || showForm} value={currency} onChange={(e) => { setCurrency(e.target.value); setParty(''); setVendor(''); setData(null); }}>{['ARS', 'USD', 'BRL', 'EUR'].map((c) => <option key={c}>{c}</option>)}</select></label>
           </div>
           <div className="admin-payment-search">
            <div className="admin-payment-search-heading">
              <label htmlFor="payment-list-search">Buscar en la lista</label>
              <p role="status">
                {search && (view === 'liquidaciones'
                  ? `${searchResultCount} ${searchResultCount === 1 ? 'reserva encontrada' : 'reservas encontradas'}`
                  : isHotelAccounts ? `${searchResultCount} ${searchResultCount === 1 ? 'hotel' : 'hoteles'}` : `${searchResultCount} ${searchResultCount === 1 ? 'resultado' : 'resultados'}`)}
              </p>
            </div>
            <div className="admin-search-input">
              <MagnifyingGlass size={17} aria-hidden="true" />
              <Input ref={searchInput} id="payment-list-search" type="search" placeholder={isHotelAccounts ? 'Hotel, alias o reserva…' : 'Nombre, reserva, fecha, importe…'} value={query} maxLength={PAYMENT_SEARCH_MAX_LENGTH} onChange={(event) => setQuery(event.target.value)} />
              {query && <button type="button" aria-label="Limpiar búsqueda" onClick={() => { setQuery(''); searchInput.current?.focus(); }}><X size={16} aria-hidden="true" /></button>}
            </div>
           </div>
          </div>
          {isHotelAccounts && excursion && <p className="admin-caption">Los saldos y el detalle corresponden a la excursión <strong>{excursion}</strong>.</p>}
        </section>
         {view === 'liquidaciones' && <>
           <dl className="liquidation-totals" aria-label="Saldos de las liquidaciones listadas">
             <div><dt>Por pagar ahora</dt><dd>{money(liquidationSummary.payable)}</dd>
               <dd className="liquidation-totals-breakdown">
                 <span>Proveedores: {money(liquidationSummary.providersPayable)}</span>
                 <span>Hoteles: {money(liquidationSummary.hotelsPayable)}</span>
                 <span>Vendedores: {money(liquidationSummary.vendorsPayable)}</span>
               </dd>
             </div>
             <div><dt>Por cobrar a hoteles</dt><dd>{money(liquidationSummary.receivable)}</dd></div>
             <div><dt>Reservas por revisar</dt><dd>{liquidationSummary.needsReview}</dd></div>
           </dl>
           <BaftravelLiquidationsTable rows={liquidationReservations} money={money}
             emptyMessage={search ? searchEmpty : 'No hay reservas que coincidan con estos filtros.'}
             viewDetail={(row) => viewDetail({ reservationId: row.reservationId }, `Ver detalle de la reserva ${row.reservationCode}`)} />
        </>}
         {isHotelAccounts && <HotelAccountsList accounts={visibleHotelAccounts}
           money={money} busy={busy || loading} settle={startHotelMovement} openDetail={openHotelDetail}
           emptyMessage={search ? searchEmpty : departureFrom || departureTo ? 'No hay cuentas de hoteles que coincidan con estos filtros.' : 'No hay cuentas de hoteles para este estado en la moneda seleccionada.'} />}
         {isProvider && <ProviderPaymentsList key={JSON.stringify([currency, party, excursion, departureFrom, departureTo, settled, query])}
           rows={visibleProviderRows} currency={currency} money={money} busy={busy || loading} preview={preview}
           view={openProviderDetail} pay={startProviderPayment} refresh={load}
           emptyMessage={search ? searchEmpty : 'No hay reservas que coincidan con estos filtros.'} />}
    </div>}
        <Dialog open={showForm} onOpenChange={(open) => { if (!busy) setShowForm(open); }}><DialogContent className="admin-finance-dialog"><DialogHeader><DialogTitle>{paymentEntryLabels[entry.kind]}</DialogTitle><DialogDescription>Completá los datos del movimiento.</DialogDescription></DialogHeader>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void save(); }}><div className="grid gap-4 md:grid-cols-2">
         <p className="admin-payment-concept md:col-span-2">Concepto: <strong>{paymentEntryLabels[entry.kind]}</strong></p>
          <label>{formPartyKind === 'hotel' ? 'Hotel del movimiento' : 'Proveedor del pago'}
            <Input readOnly value={partyNames.get(entry.counterpartyId) ?? 'No disponible'} />
          </label>
          {entry.kind === 'provider_payment' ? <label>Reserva del movimiento<Input readOnly value={reservationNames.get(entry.reservationId) ?? 'No disponible'} /></label>
             : <label>Reserva con saldo a pagar por BAFT<AdminCatalogSelect label="Reserva del movimiento" required value={entry.reservationId} onValueChange={selectReservation}
              options={formReservations.map((r) => ({ value: r.id, label: r.name }))} /></label>}
         {entry.kind === 'offset' && <label className="md:col-span-2">Reserva cuyo dinero debe entregar el hotel
           <AdminCatalogSelect label="Reserva a compensar" disabled={!selectedObligation} value={entry.pairedReservationId} onValueChange={(pairedReservationId) => {
            const paired = offsetReceivables.find((o) => o.reservationId === (pairedReservationId || entry.reservationId));
            const amount = selectedObligation && paired ? Math.min(selectedObligation.payable, paired.receivable) : 0;
            setEntry({ ...entry, pairedReservationId, amount: amount ? String(amount / 100) : '' });
          }} options={offsetReceivables.map((row) => row.reservationId === entry.reservationId
            ? { value: '', label: 'La misma reserva' }
            : { value: row.reservationId, label: reservationNames.get(row.reservationId) ?? row.reservationCode })} />
        </label>}
        <label>Importe en {currency}<Input aria-label="Importe del movimiento" required type="number" min="0.01" step="0.01" max={limit === undefined ? undefined : limit / 100} value={entry.amount} onChange={(e) => setEntry({ ...entry, amount: e.target.value })} /></label>
        <label>Fecha<AdminDatePicker aria-label="Fecha del movimiento" required max={day()} value={entry.occurredAt} onValueChange={(occurredAt) => setEntry({ ...entry, occurredAt })} /></label>
          {entry.kind !== 'offset' ? <label>Medio<select aria-label="Medio del movimiento" value={entry.method} onChange={(e) => setEntry({ ...entry, method: e.target.value })}><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="card">Tarjeta</option></select></label> : <p>Compensación sin movimiento de dinero.</p>}
        <AdminFilePicker className="md:col-span-2" label="Comprobante" description="PDF, JPG o PNG" accept={RECEIPT_ACCEPT} maxSize={RECEIPT_MAX_SIZE} busy={busy} processingLabel="Subiendo comprobante…" successLabel={preview ? 'Seleccionado en vista de prueba, sin subir' : 'Comprobante adjunto'} files={receiptFile ? [receiptFile] : []} onFilesSelected={async ([file]) => { if (file) await uploadReceipt(file); }} onRemove={() => { setReceiptFile(undefined); setEntry((current) => ({ ...current, receiptUrl: '' })); }} />
        <label className="md:col-span-2">Detalle / referencia (opcional)<Input maxLength={1000} value={entry.note} onChange={(e) => setEntry({ ...entry, note: e.target.value })} /></label>
      </div>
         <div className="admin-dialog-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => setShowForm(false)}>Cancelar</Button><Button disabled={busy || blocked || !limit}>{busy ? 'Registrando…' : entry.kind === 'offset' ? 'Confirmar compensación' : 'Confirmar pago'}</Button></div></form>
      </DialogContent></Dialog>
      {hotelSettlement && <HotelSettlementDialog kind={hotelSettlement.kind} hotelId={hotelSettlement.hotelId}
        hotelName={partyNames.get(hotelSettlement.hotelId) ?? 'Hotel'} currency={currency} excursion={excursion}
        rows={hotelSettlementRows} initialReservationId={hotelSettlement.reservationId} money={money} preview={preview}
        refresh={load} onClose={() => setHotelSettlement(null)}
        onCloseFocus={() => {
          if (!hotelDetail) (hotelSettlementTrigger.current?.isConnected ? hotelSettlementTrigger.current : searchInput.current)?.focus({ preventScroll: true });
        }} />}
         <FinanceDetailDialog target={detailTarget} loader={detailLoader} onClose={closeDetail} suspended={showForm || !!hotelSettlement}
           demo={preview} onEdited={() => void load()}
          restoreFocus={() => (detailTrigger.current?.isConnected ? detailTrigger.current : searchInput.current)?.focus({ preventScroll: true })}
          providerDetail={providerDetail ? {
            busy: busy || loading,
            reversePayment: (id) => {
              const payment = providerDetail.movements.find((item) => item.payment.id === id && !item.reversal)?.payment;
              if (payment) void reverse(payment);
            },
            paymentIds: new Set(providerDetail.movements.map(({ payment }) => payment.id)),
          } : undefined}
          hotelDetail={hotelDetail && detailAccount && data ? {
            account: detailAccount, section: hotelDetail.section, currency, excursion, ledger: hotelLedger ?? data.ledger, money, reservationNames, busy: busy || loading,
           setSection: (section) => setHotelDetail({ id: detailAccount.id, section }),
           settle: startHotelMovement, reverse: (movement) => void reverse(movement), openRecord: setDetailTarget,
           onBack: () => setDetailTarget(null),
            viewLiquidation: () => { closeDetail(); chooseView('liquidaciones', true); setParty(detailAccount.id); setExcursion(excursion); },
         } : undefined} />
    </div>;
}
