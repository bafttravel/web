'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowCounterClockwise, ArrowDownLeft, ArrowUpRight, Buildings, Clock, Coins, Eye, FileText, Handshake, ListChecks, MagnifyingGlass, MicrosoftExcelLogo, Money, Rows, SlidersHorizontal, SuitcaseSimple, UserCircle, X } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { operationsFetch, uploadFinanceReceipt } from '@/lib/operations/client';
import { getAuthInstance } from '@/lib/firebase';
import { canOffsetHotelAccount, canSettleHotelReservation, hotelAccountTotals, type HotelAccountFilter, type HotelAccountMovement, type HotelMoneyMovement } from '@/lib/operations/hotel-accounts';
import { providerPaymentTotals, type ProviderPaymentRow } from '@/lib/operations/provider-payments';
import { paymentScope, paymentStates, type FinanceData } from '@/lib/operations/payment-list';
import { currencySchema } from '@/lib/operations/schemas';
import type { FinanceDetailTarget, FinanceReservationDetail } from '@/lib/operations/finance-detail';
import type { LedgerEntry } from '@/lib/operations/types';
import { currencyWarning } from '@/lib/operations/currency';
import { matchesDepartureRange, paymentSections, paymentPartyKind, paymentLimit, paymentMoneyFormatter, parsePaymentView, paymentEntryLabels, type PaymentView } from '@/lib/admin/payments';
import { PAYMENT_SEARCH_MAX_LENGTH } from '@/lib/admin/payment-search';
import AdminDatePicker from './AdminDatePicker';
import AdminFilePicker from './AdminFilePicker';
import AdminCatalogSelect from './AdminCatalogSelect';
import FinanceDetailDialog, { type FinanceDetailLoader } from './FinanceDetailDialog';
import FinanceSkeleton from './FinanceSkeleton';
import HotelAccountsList from './HotelAccountsList';
import HotelSettlementDialog from './HotelSettlementDialog';
import ProviderPaymentsList from './ProviderPaymentsList';
import BaftravelLiquidationsTable, { LiquidationTotals } from './BaftravelLiquidationsTable';
import ServiceReviewDialog from './ServiceReviewDialog';
import type { HotelAccountSection } from './HotelAccountDetail';
import { RECEIPT_ACCEPT, RECEIPT_MAX_SIZE } from '@/lib/admin/files';

type Obligation = FinanceData['obligations'][number];
type PaymentFormKind = 'provider_payment' | 'offset';
const paymentSectionIcons = { proveedores: Handshake, 'cuentas-hoteles': Buildings, liquidaciones: FileText };
const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const newEntry = (kind: PaymentFormKind, counterpartyId = '') => ({ kind, counterpartyId, reservationId: '', pairedReservationId: '', amount: '', method: kind === 'offset' ? 'credit_balance' : 'transfer', note: '', occurredAt: day(), receiptUrl: '' });
const loadFinancials = () => operationsFetch<{ currencies: FinanceData[] }>('/api/admin/finanzas?currency=all');
const loadReservationDetail: FinanceDetailLoader = (target, signal) => {
  const params = new URLSearchParams(target.reservationId ? { reserva: target.reservationId } : { movimiento: target.movementId ?? '' });
  return operationsFetch<FinanceReservationDetail>(`/api/admin/finanzas/detalle?${params}`, { signal });
};

export default function FinanceManager({ loader = loadFinancials, detailLoader = loadReservationDetail, preview = false, initialView = 'proveedores', initialHotelFilter = 'all' }: {
  loader?: typeof loadFinancials; detailLoader?: FinanceDetailLoader; preview?: boolean; initialView?: PaymentView; initialHotelFilter?: HotelAccountFilter;
}) {
  const [currency, setCurrency] = useState('all');
  const [currencies, setCurrencies] = useState<FinanceData[] | null>(null);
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
  const [settled, setSettled] = useState<string>(initialView === 'cuentas-hoteles' ? initialHotelFilter : 'all');
  const [grouped, setGrouped] = useState(false);
  const [departureFrom, setDepartureFrom] = useState(''); const [departureTo, setDepartureTo] = useState('');
  const [showForm, setShowForm] = useState(false);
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
    try { const result = await loader(); if (n === sequence.current) setCurrencies(result.currencies); }
    catch (e) { if (n === sequence.current) { setError(e instanceof Error ? e.message : 'No se pudieron cargar los pagos'); setCurrencies(null); } }
    finally { if (n === sequence.current) setLoading(false); }
  }, [loader]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (preview || showForm || hotelSettlement) return;
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [hotelSettlement, load, preview, showForm]);
  const search = query.trim();
  const section = paymentSections.find((item) => item.id === view);
  const partyKind = paymentPartyKind(view);
  const isProvider = view === 'proveedores';
  const isHotelAccounts = view === 'cuentas-hoteles';
  const isLiquidation = view === 'liquidaciones';
  const hasFilters = party || vendor || excursion || departureFrom || departureTo || query || currency !== 'all' || grouped || settled !== 'all';
  const scopes = useMemo(() => (currencies ?? []).filter(item => currency === 'all' || item.currency === currency)
    .map(item => paymentScope(currency === 'all' ? item : { ...item, hotelCurrencyReview: [] },
      { view, grouped, party, vendor, excursion, from: departureFrom, to: departureTo, query })),
  [currencies, currency, view, grouped, party, vendor, excursion, departureFrom, departureTo, query]);
  const states = useMemo(() => paymentStates(view, scopes), [view, scopes]);
  if (currencies && settled !== 'all' && !states.some(option => option.id === settled)) setSettled('all');
  const visible = useMemo(() => scopes.map(scope => {
    const result = scope.visible(settled);
    return { ...result, scope, code: scope.data.currency, format: paymentMoneyFormatter(scope.data.currency, true),
      hotelTotals: hotelAccountTotals(result.hotelRows), providerTotals: providerPaymentTotals(result.rows) };
  }).filter(item => item.count), [scopes, settled]);
  const active = scopes.find(scope => scope.data.currency === operationCurrency);
  const data = active?.data ?? scopes[0]?.data;
  const money = useMemo(() => paymentMoneyFormatter(operationCurrency || 'ARS'), [operationCurrency]);
  const parties = (data?.counterparties ?? []).filter((p) => p.kind === partyKind);
  const partyLabel = partyKind === 'provider' ? 'Proveedor' : 'Hotel';
  const providerDetail = active?.providers.find(row => row.id === providerDetailId);
  const hotelAccounts = active?.hotels ?? [];
  const detailAccount = hotelAccounts.find((account) => account.id === hotelDetail?.id);
  const liquidationRows = isLiquidation ? scopes.flatMap(scope => scope.data.baftravelLiquidation.reservations) : [];
  const liquidationExcursions = [...new Set(liquidationRows.map((reservation) => reservation.excursion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const vendorOptions = new Map(liquidationRows.flatMap(({ vendor: seller }) => seller?.id ? [[seller.id, seller.name] as const] : []));
  const scopeRows = isHotelAccounts ? scopes.flatMap(({ data }) => [...data.obligations.filter(row => row.type === 'hotel'), ...data.hotelCurrencyReview])
    : scopes.flatMap(scope => scope.providers);
  const excursionOptions = isLiquidation ? liquidationExcursions
    : [...new Set(scopeRows.map((row) => row.excursion).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const partyOptions = new Map(scopeRows.map((row) => [row.counterpartyId, row.name || `${partyLabel} sin nombre`]));
  if (isLiquidation) {
    for (const { hotelId, hotel } of liquidationRows) if (hotelId && hotel) partyOptions.set(hotelId, hotel.name);
  }
  for (const item of parties) if (partyOptions.has(item.id)) partyOptions.set(item.id, item.name || `${partyLabel} sin nombre`);
  const partyNames = useMemo(() => new Map(data?.counterparties.map(({ id, name }) => [id, name])), [data]);
  const reservationNames = useMemo(() => new Map(data?.reservations.map(({ id, name }) => [id, name])), [data]);
  const scopedReservationIds = (excursion || departureFrom || departureTo) && detailAccount
    ? new Set([...detailAccount.reservations, ...detailAccount.missingCurrency].map((row) => row.reservationId)) : null;
  const hotelLedger = scopedReservationIds ? data?.ledger.filter((entry) => scopedReservationIds.has(entry.reservationId)
    || !!entry.pairedReservationId && scopedReservationIds.has(entry.pairedReservationId)) : data?.ledger;
  const hotelSettlementRows = hotelSettlement ? (active?.data.obligations ?? []).filter((row) =>
    row.type === 'hotel' && row.counterpartyId === hotelSettlement.hotelId && matchesDepartureRange(row.date, departureFrom, departureTo)
    && canSettleHotelReservation(row, hotelSettlement.kind)) : [];
  const searchResultCount = visible.reduce((count, item) => count + item.count, 0);
  const resultLabel = !grouped ? (searchResultCount === 1 ? 'reserva encontrada' : 'reservas encontradas')
    : visible.length > 1 ? 'cuentas por moneda'
    : isHotelAccounts ? (searchResultCount === 1 ? 'hotel encontrado' : 'hoteles encontrados')
    : (searchResultCount === 1 ? 'proveedor encontrado' : 'proveedores encontrados');
  const searchEmpty = 'No hay resultados que coincidan con la búsqueda y los filtros.';
  const formPartyKind = entry.kind === 'provider_payment' ? 'provider' : 'hotel';
  const hotelObligations = hotelAccounts.find((account) => account.id === entry.counterpartyId)?.reservations ?? [];
  const kind = entry.kind;
  const linkedObligations = kind === 'provider_payment'
    ? (active?.data.obligations ?? []).filter((o) => o.type === 'provider' && o.counterpartyId === entry.counterpartyId &&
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
    setView(next); setQuery(''); setParty(''); setVendor(''); setExcursion(''); setSettled('all'); setGrouped(false);
    if (!keepDates) { setDepartureFrom(''); setDepartureTo(''); }
  };
  const changeCurrency = (next: string) => {
    if (next === currency) return;
    setCurrency(next); setParty(''); setVendor(''); setExcursion('');
  };
  const openEntry = (next: ReturnType<typeof newEntry>) => {
    requestId.current = crypto.randomUUID(); attemptedDate.current = null;
    setReceiptFile(undefined); setEntry(next); setShowForm(true);
  };
  const startSettlement = (o: Obligation, kind: PaymentFormKind) => {
    const amount = paymentLimit(kind, o);
    openEntry({ ...newEntry(kind, o.counterpartyId), reservationId: o.reservationId, amount: amount ? String(amount / 100) : '' });
  };
  const startProviderPayment = (scope: typeof scopes[number], row: ProviderPaymentRow) => {
    setOperationCurrency(scope.data.currency);
    const obligation = scope.data.obligations.find((item) => item.id === row.id && item.type === 'provider');
    if (row.status === 'ready' && obligation) startSettlement(obligation, 'provider_payment');
  };
  const startHotelMovement = (scope: typeof scopes[number], kind: HotelAccountMovement, hotelId: string, reservation?: Obligation) => {
    setOperationCurrency(scope.data.currency);
    if (kind !== 'offset') {
      hotelSettlementTrigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      setHotelSettlement({ kind, hotelId, reservationId: reservation?.reservationId });
      return;
    }
    const eligible = scope.hotels.find((account) => account.id === hotelId)?.reservations.filter((row) => canSettleHotelReservation(row, kind));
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
      await operationsFetch('/api/admin/finanzas', { method: 'POST', body: JSON.stringify({ ...entry, amount, currency: operationCurrency, occurredAt, expectedBalance: limit, requestId: requestId.current }) });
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
      const token = await getAuthInstance().currentUser?.getIdToken(); const params = new URLSearchParams({ currency, seccion: view, party, excursion, estado: settled, desde: departureFrom, hasta: departureTo, format: 'xlsx' });
      if (search) params.set('q', query.trim());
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
    { label: 'Por cobrar', value: amounts(item => item.hotelTotals.receivable), context: 'Hoteles → BAFT', tone: 'receivable', icon: ArrowDownLeft, state: 'receivable' },
    { label: 'Por pagar', value: amounts(item => item.hotelTotals.payable), context: 'BAFT → hoteles', tone: 'payable', icon: ArrowUpRight, state: 'payable' },
    { label: 'Venta neta', value: amounts(item => item.hotelTotals.netSale),
      context: visible.some(item => item.hotelTotals.saleIncomplete) ? 'Importes incompletos' : 'Total de las reservas listadas', tone: 'total', icon: Money, state: 'all' },
  ] : [
    { label: 'Por pagar ahora', value: amounts(item => item.providerTotals.payable), context: 'Saldos habilitados de la lista', tone: 'payable', icon: ArrowUpRight, state: 'ready' },
    { label: 'Pagado', value: amounts(item => item.providerTotals.paid), context: 'Pagos vigentes de la lista', tone: 'receivable', icon: Money, state: 'paid' },
    { label: 'Sin realizar o por revisar', value: <strong>{waiting + review}</strong>,
      context: `${waiting} sin realizar · ${review} por revisar`, tone: 'total', icon: Clock, state: 'blocked' },
  ];
  const toggleState = (id: string) => setSettled(settled === id ? 'all' : id);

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
                onClick={() => { chooseView(view); changeCurrency('all'); }}>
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
              options={[{ value: '', label: 'Todos' }, ...Array.from(partyOptions, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'es'))]} /></label>
            <label><span><SuitcaseSimple aria-hidden="true" />Excursión</span><AdminCatalogSelect label="Excursión" value={excursion} onValueChange={setExcursion}
              options={[{ value: '', label: 'Todas' }, ...excursionOptions.map((name) => ({ value: name, label: name }))]} /></label>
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
             <label className="admin-payment-filter-currency"><span><Coins aria-hidden="true" />Moneda</span><select aria-label="Moneda de pagos" disabled={busy || showForm} value={currency} onChange={(e) => changeCurrency(e.target.value)}><option value="all">Todas las monedas</option>{currencySchema.options.map((c) => <option key={c}>{c}</option>)}</select></label>
           </div>
           <div className="admin-payment-search">
            <div className="admin-payment-search-heading">
              <label htmlFor="payment-list-search">Buscar en la lista</label>
            </div>
            <div className="admin-search-input">
              <MagnifyingGlass size={17} aria-hidden="true" />
              <Input ref={searchInput} id="payment-list-search" type="search" placeholder={isHotelAccounts ? 'Hotel, alias o reserva…' : 'Reserva, importe o moneda…'} value={query} maxLength={PAYMENT_SEARCH_MAX_LENGTH} onChange={(event) => setQuery(event.target.value)} />
              {query && <button type="button" aria-label="Limpiar búsqueda" onClick={() => { setQuery(''); searchInput.current?.focus(); }}><X size={16} aria-hidden="true" /></button>}
            </div>
           </div>
          </div>
          {isHotelAccounts && excursion && <p className="admin-caption">Los saldos y el detalle corresponden a la excursión <strong>{excursion}</strong>.</p>}
        </section>
        <div role="group" aria-label="Estados disponibles" className="payment-state-options">
          {states.map(({ id, label, count }) => <button type="button" key={id} aria-pressed={settled === id}
            onClick={() => toggleState(id)}>{label} <b>{count}</b></button>)}
        </div>
        {!visible.length ? <p className="dash-empty">{search ? searchEmpty : 'No hay reservas que coincidan con estos filtros.'}</p>
          : isLiquidation ? <LiquidationTotals buckets={visible} state={settled} onStateChange={setSettled} states={states} />
          : <section className={`admin-finance-metrics admin-payment-balances${isHotelAccounts ? ' admin-hotel-balance-metrics' : ''}`}
            aria-label={isHotelAccounts ? 'Totales de las cuentas listadas' : 'Totales de proveedores listados'}>
            {balanceCards.map(({ label, value, context, tone, icon: Icon, state }) => <div key={label} data-tone={tone}>
              <header><h3>{label}</h3><span className="admin-payment-balance-icon"><Icon size={21} aria-hidden="true" /></span></header>
              <p>{value}</p><span className="admin-payment-balance-context">{context}</span>
              {states.some(option => option.id === state) && <button className="payment-balance-action" type="button"
                aria-label={state === 'all' ? 'Ver todos los estados' : `Filtrar: ${label}`} aria-pressed={settled === state}
                onClick={() => toggleState(state)} />}
            </div>)}
          </section>}
        {isHotelAccounts && review > 0 && <p className="dash-data-quality">Los totales incluyen solo importes calculados. Hay {review} {grouped ? 'cuenta' : 'reserva'}{review > 1 ? 's' : ''} por revisar.</p>}
        {visible.length > 1 && <nav aria-label="Ir al listado por moneda" className="flex flex-wrap items-center gap-3 text-sm">
          <span>Ir a:</span>{visible.map(({ code, count }) => <a key={code} className="font-semibold underline underline-offset-4" href={`#pagos-${code}`}>{code} ({count})</a>)}
        </nav>}
        {visible.map(({ code, scope, format, count, liquidations, rows, groups, hotelRows }) =>
          <div key={code} id={`pagos-${code}`} className="min-w-0 scroll-mt-24 space-y-3">
            {visible.length > 1 && <h3 className="admin-section-title">{code} · {count} {count === 1 ? 'registro' : 'registros'}</h3>}
            {isLiquidation && <BaftravelLiquidationsTable rows={liquidations} money={format} emptyMessage={searchEmpty}
              viewDetail={(row) => viewDetail({ reservationId: row.reservationId }, `Ver detalle de la reserva ${row.reservationCode}`)} />}
            {isHotelAccounts && <HotelAccountsList accounts={hotelRows} grouped={grouped}
              offsetHotels={new Set(scope.hotels.filter(canOffsetHotelAccount).map(account => account.id))}
              openReservation={(reservationId, trigger) => { detailTrigger.current = trigger; setDetailTarget({ reservationId }); }}
              money={format} busy={busy || loading} settle={(...args) => startHotelMovement(scope, ...args)}
              openDetail={(...args) => openHotelDetail(scope, ...args)} emptyMessage={searchEmpty} />}
            {isProvider && <ProviderPaymentsList key={JSON.stringify([currency, party, excursion, departureFrom, departureTo, settled, query])}
              rows={rows} groups={groups} currency={code} money={format} busy={busy || loading} preview={preview}
              view={(...args) => { setOperationCurrency(code); openProviderDetail(...args); }} pay={row => startProviderPayment(scope, row)}
              refresh={load} emptyMessage={searchEmpty} />}
          </div>)}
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
        <label>Importe en {operationCurrency}<Input aria-label="Importe del movimiento" required type="number" min="0.01" step="0.01" max={limit === undefined ? undefined : limit / 100} value={entry.amount} onChange={(e) => setEntry({ ...entry, amount: e.target.value })} /></label>
        <label>Fecha<AdminDatePicker aria-label="Fecha del movimiento" required max={day()} value={entry.occurredAt} onValueChange={(occurredAt) => setEntry({ ...entry, occurredAt })} /></label>
          {entry.kind !== 'offset' ? <label>Medio<select aria-label="Medio del movimiento" value={entry.method} onChange={(e) => setEntry({ ...entry, method: e.target.value })}><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="card">Tarjeta</option></select></label> : <p>Compensación sin movimiento de dinero.</p>}
        <AdminFilePicker className="md:col-span-2" label="Comprobante" description="PDF, JPG o PNG" accept={RECEIPT_ACCEPT} maxSize={RECEIPT_MAX_SIZE} busy={busy} processingLabel="Subiendo comprobante…" successLabel={preview ? 'Seleccionado en vista de prueba, sin subir' : 'Comprobante adjunto'} files={receiptFile ? [receiptFile] : []} onFilesSelected={async ([file]) => { if (file) await uploadReceipt(file); }} onRemove={() => { setReceiptFile(undefined); setEntry((current) => ({ ...current, receiptUrl: '' })); }} />
        <label className="md:col-span-2">Detalle / referencia (opcional)<Input maxLength={1000} value={entry.note} onChange={(e) => setEntry({ ...entry, note: e.target.value })} /></label>
      </div>
         <div className="admin-dialog-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => setShowForm(false)}>Cancelar</Button><Button disabled={busy || blocked || !limit}>{busy ? 'Registrando…' : entry.kind === 'offset' ? 'Confirmar compensación' : 'Confirmar pago'}</Button></div></form>
      </DialogContent></Dialog>
      {hotelSettlement && <HotelSettlementDialog kind={hotelSettlement.kind} hotelId={hotelSettlement.hotelId}
        hotelName={partyNames.get(hotelSettlement.hotelId) ?? 'Hotel'} currency={operationCurrency} excursion={excursion}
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
          hotelDetail={hotelDetail && detailAccount && active && data ? {
            account: detailAccount, section: hotelDetail.section, currency: operationCurrency, excursion, ledger: hotelLedger ?? data.ledger, money: paymentMoneyFormatter(operationCurrency, true), reservationNames, busy: busy || loading,
           setSection: (section) => setHotelDetail({ id: detailAccount.id, section }),
           settle: (...args) => startHotelMovement(active, ...args), reverse: (movement) => void reverse(movement), openRecord: setDetailTarget,
           onBack: () => setDetailTarget(null),
            viewLiquidation: () => { closeDetail(); chooseView('liquidaciones', true); setCurrency(operationCurrency); setParty(detailAccount.id); setExcursion(excursion); },
         } : undefined} />
    </div>;
}
