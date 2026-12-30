'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowCounterClockwise, ArrowDownLeft, ArrowUpRight, Buildings, Clock, Coins, Eye, FileText, Handshake, ListChecks, MagnifyingGlass, MicrosoftExcelLogo, Money, Rows, SlidersHorizontal, SuitcaseSimple, UserCircle, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { operationsFetch } from '@/lib/operations/client';
import { adminResource } from '@/lib/admin/session-cache';
import { getAuthInstance } from '@/lib/firebase';
import { buildHotelAccounts, canSettleHotelReservation, hotelAccountTotals, type HotelAccountFilter, type HotelAccountMovement } from '@/lib/operations/hotel-accounts';
import { providerPaymentTotals, type ProviderPaymentRow } from '@/lib/operations/provider-payments';
import { paymentIndex, paymentScope, paymentStates, type FinanceData } from '@/lib/operations/payment-list';
import { paymentTable, type PaymentOrder } from '@/lib/operations/payment-table';
import { PaymentOrderSelect } from './PaymentSort';
import { currencySchema } from '@/lib/operations/schemas';
import type { FinanceDetailTarget, FinanceReservationDetail } from '@/lib/operations/finance-detail';
import type { LedgerEntry } from '@/lib/operations/types';
import { currencyWarning } from '@/lib/operations/currency';
import { matchesDepartureRange, paymentLimit, paymentSections, paymentPartyKind, paymentMoneyFormatter, parsePaymentView, type PaymentView } from '@/lib/admin/payments';
import { PAYMENT_SEARCH_MAX_LENGTH } from '@/lib/admin/payment-search';
import AdminDatePicker from './AdminDatePicker';
import AdminCatalogSelect from './AdminCatalogSelect';
import FinanceDetailDialog, { type FinanceDetailLoader } from './FinanceDetailDialog';
import FinanceSkeleton from './FinanceSkeleton';
import HotelAccountsList from './HotelAccountsList';
import SettlementDialog, { type SettlementTarget } from './SettlementDialog';
import type { StartMovement } from './SettlementActions';
import ProviderPaymentsList from './ProviderPaymentsList';
import BaftravelLiquidationsTable, { LiquidationTotals } from './BaftravelLiquidationsTable';
import ServiceReviewDialog from './ServiceReviewDialog';
import type { HotelAccountSection } from './HotelAccountDetail';

type Obligation = FinanceData['obligations'][number];
const paymentSectionIcons = { proveedores: Handshake, 'cuentas-hoteles': Buildings, liquidaciones: FileText };
const loadFinancials = () => operationsFetch<{ currencies: FinanceData[] }>('/api/admin/finanzas?currency=all');
const financials = adminResource<Awaited<ReturnType<typeof loadFinancials>>>(15_000);
const loadReservationDetail: FinanceDetailLoader = (target, signal) => {
  const params = new URLSearchParams(target.reservationId ? { reserva: target.reservationId } : { movimiento: target.movementId ?? '' });
  return operationsFetch<FinanceReservationDetail>(`/api/admin/finanzas/detalle?${params}`, { signal });
};

export default function FinanceManager({ loader = loadFinancials, detailLoader = loadReservationDetail, preview = false, initialView = 'proveedores', initialHotelFilter = 'all' }: {
  loader?: typeof loadFinancials; detailLoader?: FinanceDetailLoader; preview?: boolean; initialView?: PaymentView; initialHotelFilter?: HotelAccountFilter;
}) {
  const [currency, setCurrency] = useState('all');
  const shared = !preview && loader === loadFinancials;
  const [currencies, setCurrencies] = useState<FinanceData[] | null>(() => shared ? financials.peek()?.currencies ?? null : null);
  const [operationCurrency, setOperationCurrency] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<PaymentView>(() => parsePaymentView(initialView));
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [party, setParty] = useState('');
  const [vendor, setVendor] = useState('');
  const [excursion, setExcursion] = useState('');
  const [extras, setExtras] = useState<string[]>([]);
  const [settled, setSettled] = useState<string>(initialView === 'cuentas-hoteles' ? initialHotelFilter : 'all');
  const [grouped, setGrouped] = useState(false);
  const [order, setOrder] = useState<PaymentOrder>('default');
  const [departureFrom, setDepartureFrom] = useState(''); const [departureTo, setDepartureTo] = useState('');
  const [settlement, setSettlement] = useState<SettlementTarget | null>(null);
  const [showServiceReview, setShowServiceReview] = useState(false);
  const [detailTarget, setDetailTarget] = useState<FinanceDetailTarget | null>(null);
  const [hotelDetail, setHotelDetail] = useState<{ id: string; section: HotelAccountSection } | null>(null);
  const [providerDetailId, setProviderDetailId] = useState<string | null>(null);
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const settlementTrigger = useRef<HTMLElement | null>(null);
  const sequence = useRef(0);
  const load = useCallback(async (force = true) => {
    const n = ++sequence.current; setLoading(true); setError('');
    try { const result = await (shared ? financials.read(loader, force) : loader()); if (n === sequence.current) setCurrencies(result.currencies); }
    catch (e) { if (n === sequence.current) { setError(e instanceof Error ? e.message : 'No se pudieron cargar los pagos'); setCurrencies(null); } }
    finally { if (n === sequence.current) setLoading(false); }
  }, [loader, shared]);
  useEffect(() => { void load(false); }, [load]);
  useEffect(() => {
    if (preview || settlement) return;
    const onFocus = () => { if (!document.hidden) void load(false); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [settlement, load, preview]);
  const search = query.trim();
  const section = paymentSections.find((item) => item.id === view);
  const partyKind = paymentPartyKind(view);
  const isProvider = view === 'proveedores';
  const isHotelAccounts = view === 'cuentas-hoteles';
  const isLiquidation = view === 'liquidaciones';
  const hasFilters = party || vendor || excursion || extras.length > 0 || departureFrom || departureTo || query || currency !== 'all' || grouped || settled !== 'all' || order !== 'default';
  const books = useMemo(() => (currencies ?? []).filter(item => currency === 'all' || item.currency === currency)
    .map(item => {
      const data = currency === 'all' ? item : { ...item, hotelCurrencyReview: [] };
      return { data, index: paymentIndex(data, isProvider) };
    }), [currencies, currency, isProvider]);
  const scopes = useMemo(() => books.map(({ data, index }) => paymentScope(data,
    { view, grouped, party, vendor, excursion, extras, from: departureFrom, to: departureTo, query }, index)),
  [books, view, grouped, party, vendor, excursion, extras, departureFrom, departureTo, query]);
  const extraOptions = useMemo(() => {
    const names = new Set(extras.filter(key => key.startsWith('name:')).map(key => key.slice(5)));
    for (const { data, index } of books) {
      const rows = view === 'proveedores' ? index.providers : view === 'liquidaciones' ? data.baftravelLiquidation.reservations
        : [...data.obligations.filter(row => row.type === 'hotel'), ...data.hotelCurrencyReview];
      for (const row of rows) {
        if (excursion && row.excursion !== excursion) continue;
        for (const name of index.reservationInfo.get(row.reservationId)?.extraNames ?? []) names.add(name);
      }
    }
    return [{ value: '', label: 'Todos' }, { value: 'with', label: 'Con adicionales' }, { value: 'without', label: 'Sin adicionales' },
      ...[...names].sort((a, b) => a.localeCompare(b, 'es')).map(label => ({ value: `name:${label}`, label }))];
  }, [books, extras, excursion, view]);
  const toggleExtra = (key: string) => setExtras(previous => {
    if (!key) return [];
    if (previous.includes(key)) return previous.filter(item => item !== key);
    return key.startsWith('name:') ? [...previous.filter(item => item.startsWith('name:')), key] : [key];
  });
  const states = useMemo(() => paymentStates(view, scopes), [view, scopes]);
  if (currencies && settled !== 'all' && !states.some(option => option.id === settled)) setSettled('all');
  const visible = useMemo(() => scopes.map(scope => {
    const result = scope.visible(settled);
    return { ...result, scope, code: scope.data.currency, format: paymentMoneyFormatter(scope.data.currency, true),
      hotelTotals: hotelAccountTotals(result.hotelRows), providerTotals: providerPaymentTotals(result.rows) };
  }).filter(item => item.count), [scopes, settled]);
  const table = useMemo(() => paymentTable(visible, order, grouped), [visible, order, grouped]);
  const sort = { order, setOrder };
  const active = scopes.find(scope => scope.data.currency === operationCurrency);
  const data = active?.data ?? scopes[0]?.data;
  const parties = (data?.counterparties ?? []).filter((p) => p.kind === partyKind);
  const partyLabel = partyKind === 'provider' ? 'Proveedor' : 'Hotel';
  const providerDetail = active?.providers.find(row => row.id === providerDetailId);
  const hotelAccounts = active?.hotels ?? [];
  const detailAccount = hotelAccounts.find((account) => account.id === hotelDetail?.id);
  const liquidationRows = isLiquidation ? scopes.flatMap(scope => scope.data.baftravelLiquidation.reservations) : [];
  const liquidationExcursions = [...new Set(liquidationRows.map((reservation) => reservation.excursion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const vendorOptions = new Map(liquidationRows.flatMap(({ vendor: seller }) => seller?.id ? [[seller.id, seller.name] as const] : []));
  if (vendor && !vendorOptions.has(vendor)) {
    const seller = currencies?.flatMap(item => item.baftravelLiquidation.reservations).find(row => row.vendor?.id === vendor)?.vendor;
    if (seller) vendorOptions.set(vendor, seller.name);
  }
  const scopeRows = isHotelAccounts ? scopes.flatMap(({ data }) => [...data.obligations.filter(row => row.type === 'hotel'), ...data.hotelCurrencyReview])
    : scopes.flatMap(scope => scope.providers);
  const excursionOptions = isLiquidation ? liquidationExcursions
    : [...new Set(scopeRows.map((row) => row.excursion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const partyOptions = new Map(scopeRows.map((row) => [row.counterpartyId, row.name || `${partyLabel} sin nombre`]));
  if (isLiquidation) {
    for (const { hotelId, hotel } of liquidationRows) if (hotelId && hotel) partyOptions.set(hotelId, hotel.name);
  }
  for (const item of parties) if (partyOptions.has(item.id)) partyOptions.set(item.id, item.name || `${partyLabel} sin nombre`);
  const reservationNames = useMemo(() => new Map(data?.reservations.map(({ id, name }) => [id, name])), [data]);
  const scopedReservationIds = (excursion || extras.length || departureFrom || departureTo) && detailAccount
    ? new Set([...detailAccount.reservations, ...detailAccount.missingCurrency].map((row) => row.reservationId)) : null;
  const hotelLedger = scopedReservationIds ? data?.ledger.filter((entry) => scopedReservationIds.has(entry.reservationId)
    || !!entry.pairedReservationId && scopedReservationIds.has(entry.pairedReservationId)) : data?.ledger;
  const searchResultCount = visible.reduce((count, item) => count + item.count, 0);
  const resultLabel = !grouped ? (searchResultCount === 1 ? 'reserva encontrada' : 'reservas encontradas')
    : visible.length > 1 ? 'cuentas por moneda'
    : isHotelAccounts ? (searchResultCount === 1 ? 'hotel encontrado' : 'hoteles encontrados')
    : (searchResultCount === 1 ? 'proveedor encontrado' : 'proveedores encontrados');
  const searchEmpty = 'No hay resultados que coincidan con la búsqueda y los filtros.';
  const chooseView = (next: PaymentView, keepDates = false) => {
    setView(next); setQuery(''); setParty(''); setVendor(''); setExcursion(''); setExtras([]); setSettled('all'); setGrouped(false); setOrder('default');
    if (!keepDates) { setDepartureFrom(''); setDepartureTo(''); }
  };
  const startSettlement = (target: SettlementTarget) => {
    settlementTrigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setOperationCurrency(target.data.currency);
    setSettlement(target);
  };
  const startHotelMovement = (scope: typeof scopes[number], kind: HotelAccountMovement, hotelId: string, reservation?: Obligation) => {
    const hotel = scope.hotels.find(account => account.id === hotelId);
    if (!hotel?.inCatalog) return;
    const candidates = kind === 'offset' ? hotel.reservations : scope.data.obligations.filter(row =>
      row.type === 'hotel' && scope.matchesExtras(row) && matchesDepartureRange(row.date, departureFrom, departureTo));
    startSettlement({ kind, hotel, data: scope.data, excursion, batch: !reservation && kind !== 'offset',
      rows: candidates.filter(row => canSettleHotelReservation(row, kind)),
      initialIds: reservation ? [reservation.id] : [] });
  };
  const refreshBalances = async () => {
    await load();
    setDetailTarget(current => current && { ...current });
  };
  const startMovement: StartMovement = ({ kind, partyId, reservationId, currency: code, balance }) => {
    if (loading || busy) return;
    const book = currencies?.find(item => item.currency === code);
    const stale = () => {
      toast.error('Los saldos cambiaron. Revisá la reserva actualizada.');
      void refreshBalances();
    };
    if (!book) return stale();
    const common = { data: book, batch: false, excursion: '' };
    if (kind === 'vendor_payment') {
      const sale = book.baftravelLiquidation.reservations.find(row => row.reservationId === reservationId);
      const seller = sale?.vendor;
      if (!sale || !seller || seller.id !== partyId || seller.payable !== balance ||
        !['payable', 'partial'].includes(seller.status) || seller.baseCommission === null || seller.bonusAmount === null) return stale();
      const row = { id: `${reservationId}:vendor`, reservationId, reservationCode: sale.reservationCode, excursion: sale.excursion,
        date: sale.date, people: sale.people, customer: sale.customerName, name: seller.name, counterpartyId: partyId,
        payable: balance, receivable: 0, provisional: false };
      return startSettlement({ ...common, kind, rows: [row], initialIds: [row.id], baseCommission: seller.baseCommission,
        bonusPercent: seller.bonusPercent, bonusAmount: seller.bonusAmount, paid: seller.paid ?? 0 });
    }
    const type = kind === 'provider_payment' ? 'provider' : 'hotel';
    const row = book.obligations.find(item => item.type === type && item.reservationId === reservationId && item.counterpartyId === partyId);
    if (!row || balance !== paymentLimit(kind, row) || !book.counterparties.some(item => item.id === partyId && item.kind === type)) return stale();
    const selection = { ...common, initialIds: [row.id], rows: [row] };
    if (kind === 'provider_payment') {
      if (row.provisional) return stale();
      return startSettlement({ ...selection, kind, clearSelection: () => {} });
    }
    const [hotel] = buildHotelAccounts(book.counterparties, [row], [], { hotelId: partyId });
    if (!hotel || !canSettleHotelReservation(row, kind)) return stale();
    startSettlement({ ...selection, kind, hotel });
  };
  const exportExcel = async () => {
    setBusy(true);
    try {
      const token = await getAuthInstance().currentUser?.getIdToken(); const params = new URLSearchParams({ currency, seccion: view, party, excursion, estado: settled, desde: departureFrom, hasta: departureTo, format: 'xlsx' });
      if (search) params.set('q', query.trim());
      for (const extra of extras) params.append('adicional', extra);
      if (isLiquidation && vendor) params.set('vendor', vendor);
      if (!isLiquidation) params.set('agrupar', grouped ? (isProvider ? 'proveedor' : 'hotel') : 'reserva');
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
  const reverse = async (original: LedgerEntry) => {
    if (preview) { toast.info('Vista de prueba: no se anulan movimientos'); return; }
    const note = window.prompt('¿Por qué querés anular este movimiento? El original quedará en el historial:'); if (!note?.trim()) return;
    if (note.trim().length < 3) { toast.error('El motivo de anulación debe tener al menos 3 caracteres'); return; }
    setBusy(true);
    try {
      await operationsFetch('/api/admin/finanzas', { method: 'POST', body: JSON.stringify({ ...original, kind: 'reversal', reversalOf: original.id, note, occurredAt: new Date().toISOString(), requestId: crypto.randomUUID() }) });
      toast.success('Movimiento anulado');
      await refreshBalances();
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
  const openHotelDetail = (scope: typeof scopes[number], id: string, trigger: HTMLButtonElement) => {
    setOperationCurrency(scope.data.currency);
    const account = scope.hotels.find((item) => item.id === id);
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
  const waiting = visible.reduce((sum, item) => sum + item.providerTotals.waiting, 0);
  const review = visible.reduce((sum, item) => sum + (isProvider ? item.providerTotals : item.hotelTotals).review, 0);
  const amounts = (get: (item: typeof visible[number]) => number | null) => visible.map(item => {
    const value = get(item);
    return <strong key={item.code}>{value === null ? 'Por revisar' : item.format(value)}</strong>;
  });
  const balanceCards = isHotelAccounts ? [
    { label: 'Por cobrar', value: amounts(item => item.hotelTotals.receivable), context: 'Hoteles → BAFT', tone: 'receivable', icon: ArrowDownLeft },
    { label: 'Por pagar', value: amounts(item => item.hotelTotals.payable), context: 'BAFT → hoteles', tone: 'payable', icon: ArrowUpRight },
    { label: 'Venta neta', value: amounts(item => item.hotelTotals.netSale),
      context: visible.some(item => item.hotelTotals.saleIncomplete) ? 'Importes incompletos' : 'Total de las reservas listadas', tone: 'total', icon: Money },
  ] : [
    { label: 'Por pagar ahora', value: amounts(item => item.providerTotals.payable), context: 'Saldos habilitados de la lista', tone: 'payable', icon: ArrowUpRight },
    { label: 'Pagado', value: amounts(item => item.providerTotals.paid), context: 'Pagos vigentes de la lista', tone: 'receivable', icon: Money },
    { label: 'Sin realizar o por revisar', value: <strong>{waiting + review}</strong>,
      context: `${waiting} sin realizar · ${review} por revisar`, tone: 'total', icon: Clock },
  ];

  return <div className="admin-finance space-y-6">
    <header className="admin-page-heading flex flex-wrap items-end justify-between gap-3">
      <div><p className="admin-eyebrow">ADMINISTRACIÓN</p><h1>Pagos</h1><p>Pagos, cobros y saldos de hoteles y proveedores.</p></div>
    </header>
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
        <header className="admin-payment-heading">
          <div><h2>{section?.label}</h2>{section && <p>{section.description}</p>}</div>
          {isProvider && !preview && <Button type="button" variant="outline" disabled={busy || loading} onClick={() => setShowServiceReview(true)}>
            <Clock size={17} /> Verificar servicios pendientes
          </Button>}
        </header>
        <section className="admin-payment-filter-panel" aria-labelledby="payment-filters-heading" data-view={view}>
          <header className="admin-payment-filter-header">
            <div>
              <span className="admin-payment-filter-icon"><SlidersHorizontal size={19} aria-hidden="true" /></span>
              <h3 id="payment-filters-heading">Filtros</h3>
              <span role="status" className="liquidation-result-count">{searchResultCount} {resultLabel}</span>
            </div>
            <div className="liquidation-filter-actions">
              {hasFilters && <Button type="button" variant="ghost" disabled={busy}
                onClick={() => { chooseView(view); setCurrency('all'); }}>
                <ArrowCounterClockwise aria-hidden="true" /> Limpiar filtros
              </Button>}
              <Button type="button" variant="outline" className="liquidation-export" disabled={preview || busy || loading} onClick={() => void exportExcel()}>
                <MicrosoftExcelLogo weight="fill" aria-hidden="true" /> Exportar a Excel
              </Button>
            </div>
          </header>
          <div className="admin-payment-filter-body">
           <div className="admin-payment-filters">
            <label><span>{isProvider ? <Handshake aria-hidden="true" /> : <Buildings aria-hidden="true" />}{partyLabel}</span><AdminCatalogSelect label={partyLabel} value={party} onValueChange={setParty}
              valueLabel={parties.find(item => item.id === party)?.name ?? party}
              options={[{ value: '', label: 'Todos' }, ...Array.from(partyOptions, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'es'))]} /></label>
            <label><span><SuitcaseSimple aria-hidden="true" />Excursión</span><AdminCatalogSelect label="Excursión" value={excursion} valueLabel={excursion} onValueChange={setExcursion}
              options={[{ value: '', label: 'Todas' }, ...excursionOptions.map((name) => ({ value: name, label: name }))]} /></label>
            <label><span><ListChecks aria-hidden="true" />Adicionales</span>
              <AdminCatalogSelect label="Adicionales" value="" options={extraOptions} selectedValues={extras.length ? extras : ['']}
                valueLabel={extras.length > 1 ? `${extras.length} seleccionados` : extraOptions.find(option => option.value === extras[0])?.label ?? 'Todos'}
                onValueChange={toggleExtra} /></label>
            {!isLiquidation && <div className="payment-grouping" role="group" aria-label="Agrupación">
              <span><Rows aria-hidden="true" />Agrupación</span>
              <div>
                <button type="button" aria-pressed={!grouped} onClick={() => setGrouped(false)}>Por reserva</button>
                <button type="button" aria-pressed={grouped} onClick={() => setGrouped(true)}>{isProvider ? 'Por proveedor' : 'Por hotel'}</button>
              </div>
            </div>}
             {isLiquidation &&
               <label><span><UserCircle aria-hidden="true" />Vendedor</span><AdminCatalogSelect label="Vendedor" value={vendor} onValueChange={setVendor}
                 options={[{ value: '', label: 'Todos' }, ...Array.from(vendorOptions, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'es'))]} /></label>}
             <label><span><ListChecks aria-hidden="true" />{isLiquidation ? 'Estado de liquidación' : 'Estado'}</span>
               <select aria-label={isLiquidation ? 'Estado de liquidación' : 'Estado'} value={settled} onChange={event => setSettled(event.target.value)}>
                 {states.map(({ id, label, count }) => <option key={id} value={id}>{label} ({count})</option>)}
               </select></label>
             <label><span>Fecha de excursión <span>desde</span></span><AdminDatePicker aria-label="Fecha de excursión desde" value={departureFrom} max={departureTo || undefined} onValueChange={setDepartureFrom} /></label>
             <label><span>Fecha de excursión <span>hasta</span></span><AdminDatePicker aria-label="Fecha de excursión hasta" value={departureTo} min={departureFrom || undefined} onValueChange={setDepartureTo} /></label>
             <label className="admin-payment-filter-currency"><span><Coins aria-hidden="true" />Moneda</span><select aria-label="Moneda de pagos" disabled={busy || !!settlement} value={currency} onChange={(e) => setCurrency(e.target.value)}><option value="all">Todas las monedas</option>{currencySchema.options.map((c) => <option key={c}>{c}</option>)}</select></label>
             <PaymentOrderSelect view={view} {...sort} />
           </div>
           <div className="admin-payment-search">
            <div className="admin-payment-search-heading">
              <label htmlFor="payment-list-search">Buscar en la lista</label>
            </div>
            <div className="admin-search-input">
              <MagnifyingGlass size={17} aria-hidden="true" />
              <Input ref={searchInput} id="payment-list-search" type="search" placeholder={isHotelAccounts ? 'Hotel o reserva…' : 'Reserva o importe…'} value={query} maxLength={PAYMENT_SEARCH_MAX_LENGTH} onChange={(event) => setQuery(event.target.value)} />
              {query && <button type="button" aria-label="Limpiar búsqueda" onClick={() => { setQuery(''); searchInput.current?.focus(); }}><X size={16} aria-hidden="true" /></button>}
            </div>
           </div>
          </div>
          {isHotelAccounts && excursion && <p className="admin-caption">Los saldos y el detalle corresponden a la excursión <strong>{excursion}</strong>.</p>}
          {extras.length > 0 && <p className="admin-caption">{isProvider
            ? 'El saldo reúne los servicios del mismo proveedor en cada reserva. Revisá los conceptos antes de pagar.'
            : 'Los importes corresponden a las reservas filtradas. Los adicionales están incluidos en la venta.'}</p>}
        </section>
        {!visible.length ? <p className="dash-empty">{search ? searchEmpty : 'No hay reservas que coincidan con estos filtros.'}</p>
          : isLiquidation ? <LiquidationTotals buckets={visible} />
          : <section className={`admin-finance-metrics admin-payment-balances${isHotelAccounts ? ' admin-hotel-balance-metrics' : ''}`}
            aria-label={isHotelAccounts ? 'Totales de las cuentas listadas' : 'Totales de proveedores listados'}>
            {balanceCards.map(({ label, value, context, tone, icon: Icon }) => <div key={label} data-tone={tone}>
              <header><h3>{label}</h3><span className="admin-payment-balance-icon"><Icon size={21} aria-hidden="true" /></span></header>
              <p>{value}</p><span className="admin-payment-balance-context">{context}</span>
            </div>)}
          </section>}
        {isHotelAccounts && review > 0 && <p className="dash-data-quality">Los totales incluyen solo importes calculados. Hay {review} {grouped ? 'cuenta' : 'reserva'}{review > 1 ? 's' : ''} por revisar.</p>}
        {visible.length > 0 && <div className="min-w-0">
            {isLiquidation && <BaftravelLiquidationsTable rows={table.liquidations} sort={sort} emptyMessage={searchEmpty} start={startMovement}
              viewDetail={(row) => viewDetail({ reservationId: row.reservationId }, `Ver detalle de la reserva ${row.reservationCode}`)} />}
            {isHotelAccounts && <HotelAccountsList accounts={table.hotels} grouped={grouped} sort={sort}
              openReservation={(reservationId, trigger) => { detailTrigger.current = trigger; setDetailTarget({ reservationId }); }}
              busy={busy || loading} settle={startHotelMovement}
              openDetail={openHotelDetail} emptyMessage={searchEmpty} />}
            {isProvider && <ProviderPaymentsList key={JSON.stringify([currency, party, excursion, extras, departureFrom, departureTo, settled, query])}
              rows={table.providers} groups={table.groups} sort={sort} busy={busy || loading} emptyMessage={searchEmpty}
              view={(row, trigger) => { setOperationCurrency(row.book.code); openProviderDetail(row, trigger); }}
              pay={(items, batch, clearSelection) => {
                const { scope, code } = items[0].book;
                if (items.some(item => item.book.code !== code)) return;
                 const ready = new Map(scope.providers.filter(row => row.status === 'ready' && scope.matchesExtras(row) && matchesDepartureRange(row.date, departureFrom, departureTo))
                  .map(row => [row.id, row.name]));
                startSettlement({ kind: 'provider_payment', data: scope.data, batch, excursion, initialIds: items.map(row => row.id), clearSelection,
                  rows: scope.data.obligations.filter(row => row.type === 'provider' && ready.has(row.id) && !row.provisional)
                    .map(row => ({ ...row, name: ready.get(row.id)! })) });
              }} />}
          </div>}
    </div>}
      {settlement && <SettlementDialog target={settlement} preview={preview} refresh={refreshBalances} onClose={() => setSettlement(null)}
        onCloseFocus={() => {
          if (!hotelDetail && !detailTarget) (settlementTrigger.current?.isConnected ? settlementTrigger.current : searchInput.current)?.focus({ preventScroll: true });
        }} />}
         <FinanceDetailDialog target={detailTarget} loader={detailLoader} onClose={closeDetail} suspended={!!settlement}
           demo={preview} onEdited={() => void load()} start={startMovement}
           reverseVendor={id => {
             const entry = currencies?.flatMap(book => book.ledger).find(item => item.kind === 'vendor_payment' && item.id === id);
             if (entry && !busy) void reverse(entry);
           }}
          restoreFocus={() => (detailTrigger.current?.isConnected ? detailTrigger.current : searchInput.current)?.focus({ preventScroll: true })}
          providerDetail={providerDetail ? {
            busy: busy || loading,
            reversePayment: (id) => {
              const payment = providerDetail.movements.find((item) => item.payment.id === id && !item.reversal)?.payment;
              if (payment) void reverse(payment);
            },
            paymentIds: new Set(providerDetail.movements.map(({ payment }) => payment.id)),
          } : undefined}
          hotelDetail={hotelDetail && detailAccount && active && data ? {
            account: detailAccount, section: hotelDetail.section, currency: operationCurrency, excursion, ledger: hotelLedger ?? data.ledger, money: paymentMoneyFormatter(operationCurrency, true), reservationNames, busy: busy || loading,
           setSection: (section) => setHotelDetail({ id: detailAccount.id, section }),
           settle: (...args) => startHotelMovement(active, ...args), reverse: (movement) => void reverse(movement), openRecord: setDetailTarget,
           onBack: () => setDetailTarget(null),
            viewLiquidation: () => { closeDetail(); chooseView('liquidaciones', true); setCurrency(operationCurrency); setParty(detailAccount.id); setExcursion(excursion); setExtras(extras); },
         } : undefined} />
    </div>;
}
