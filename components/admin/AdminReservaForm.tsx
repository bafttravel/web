'use client';
import ManualReservationFlow from './ManualReservationFlow';
import CustomerEmailPreference from './CustomerEmailPreference';
import { whatsappOnlyError } from '@/lib/reservas/customer-contact';
import { loadReservationHotels } from './useReservationHotels';
import ReservationProviderField, { useReservationCatalog } from './ReservationProviderField';
import { providerCostIssueLabels, reservationFinancials } from '@/lib/operations/calculations';
import { isHotelSellerAllowed, resolveHotelCommissions } from '@/lib/operations/hotel-commissions';
import { addonChoice, addonOrigin, addonRatesRevision, globalOfferForSale, MAX_RESERVATION_ADDONS, selectedAddonRates, serviceIdentity, validateNewServices, type AddonChoice } from '@/lib/operations/addon-rates';
import { manualGlobalAddon } from '@/lib/operations/global-addons';
import { AddonDirectoryStatus, FinancialDistribution, SaveGlobalOption, ServiceProviderField, useAddonCatalog, useAddonDirectory } from './ReservationAddonServices';
import AddonDisclosureButton from './AddonDisclosureButton';
import { initialReservationStatusError, manualDepartureError, type InitialPayment } from '@/lib/admin/manual-reservation';
import AdminDatePicker from './AdminDatePicker';
import AdminFilePicker from './AdminFilePicker';
import { RESERVATION_ATTACHMENT_ACCEPT } from '@/lib/admin/files';
import { attachReservationFile } from '@/lib/reservas/attachment-client';
import { MAX_MULTIPART_FILE_BYTES } from '@/lib/utils/imageValidation';
import { adminDateLabel, argentinaDateKey } from '@/lib/admin/dates';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EMPTY_RESERVATION_OPERATIONS, type ReservationOperationsInput, type Counterparty } from '@/lib/operations/types';
import { useRouter } from 'next/navigation';
import { invalidateAdminData } from '@/lib/admin/session-cache';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AdminCatalogSelect, { normalizeCatalogSearch } from '@/components/admin/AdminCatalogSelect';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { CalendarDays, Loader2, Receipt, Trash2 } from 'lucide-react';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { useAuth } from '@/hooks/useAuth';
import type {
  ReservationTravelerDetails,
} from '@/components/landing-reserva/types';
import { fetchAdminVendorLinks, type AdminVendorLink, type AdminVendorOption } from '@/lib/admin-vendors-client';
import { computeCommission } from '@/lib/referrals';
import VendorCombobox from '@/components/admin/VendorCombobox';
import type { DepartureSeat, Paquete, SeatLayoutTemplate } from '@/types';
import { getVendorByEmail } from '@/lib/vendors';
import { getSortedCountryOptions } from '@/lib/countries';
import { PhoneWithPrefixInput } from '@/components/ui/phone-with-prefix-input';
import { applyPhonePrefix, getCountryDialCode } from '@/lib/countries';
import { reservationStatusLabels, type ReservationBusinessStatus } from '@/lib/reservas/business-status';
import SeatMap from '@/components/seats/SeatMap';
import {
  computeReservationPricing,
  getOperationalDepartureDates,
  getPackageAddonOptions,
  manualReservationCurrency,
  getSeatLayoutExtraOptions,
  resolveDepartureConfig,
  resolveReservationExtraSelections,
} from '@/lib/packages/resolve-departure';
import { Checkbox } from '@/components/ui/checkbox';

type Props = {
  paquetes: Paquete[];
  loadManualHotels?: typeof loadReservationHotels;
  hideReferral?: boolean;
  hideVendorSelect?: boolean;
  hideStatus?: boolean;
  apiEndpoint?: string;
  successRedirect?: string;
  getReservationToken?: () => Promise<string>;
  initialData?: {
    packageId?: string;
    date?: string;
    peopleAdults?: number;
    peopleMinors?: number;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    customerCountry?: string;
    customerDocument?: string;
    customerBirthDate?: string;
    customerComments?: string;
    selectedExtraCodes?: string[];
    manualExtras?: Array<{ title: string; price: number; scope?: 'per_booking' | 'per_person'; catalogKey?: string; choice?: AddonChoice | null }>;
    passengerDetails?: ReservationTravelerDetails[];
  };
};

type FormState = {
  customerFirstName: string;
  customerLastName: string;
  customerEmail: string;
  customerPhone: string;
  customerCountry: string;
  customerDocument: string;
  customerBirthDate: string;
  customerComments: string;
};


const DEFAULT_FORM_STATE: FormState = {
  customerFirstName: '',
  customerLastName: '',
  customerEmail: '',
  customerPhone: '',
  customerCountry: '',
  customerDocument: '',
  customerBirthDate: '',
  customerComments: '',
};

const nationalityOptions = [
  { value: '', label: 'Sin informar' },
  ...getSortedCountryOptions().map((country) => ({ value: country.name, label: country.name, detail: `${country.flag} ${country.dialCode}` })),
];

type TravelerForm = {
  nationality: string;
  diet: string;
  firstName: string;
  lastName: string;
  age: string;
  birthDate: string;
  phone: string;
  document: string;
};

const EMPTY_TRAVELER: TravelerForm = {
  nationality: '',
  diet: '',
  firstName: '',
  lastName: '',
  age: '',
  birthDate: '',
  phone: '',
  document: '',
};


function formatAmountCents(amount: number, currency: string): string {
  const value = Math.max(0, Number(amount) || 0) / 100;
  if (currency === 'ARS') return `$${value.toLocaleString('es-AR')}`;
  if (currency === 'BRL') return `R$ ${value.toLocaleString('pt-BR')}`;
  if (currency === 'USD') return `USD ${value.toLocaleString('en-US')}`;
  return `${value.toFixed(2)} ${currency}`;
}

type PendingAttachment = { file: File; error: string };
type SavedReservation = { id: string; pending: PendingAttachment[] };

export default function AdminReservaForm({ paquetes, loadManualHotels = loadReservationHotels, hideReferral, hideVendorSelect, hideStatus, apiEndpoint, successRedirect, getReservationToken, initialData }: Props) {
  const creationRequestId = useRef(crypto.randomUUID());
  const [operations, setOperations] = useState<ReservationOperationsInput>({ ...EMPTY_RESERVATION_OPERATIONS });
  const [initialStatus, setInitialStatus] = useState<ReservationBusinessStatus>('pending');
  const [initialPaymentMethod, setInitialPaymentMethod] = useState<InitialPayment['method']>('pending');
  const [initialAmount, setInitialAmount] = useState('');
  const [initialPaymentDay, setInitialPaymentDay] = useState(argentinaDateKey);
  const [courtesyChecked, setCourtesyChecked] = useState(false);
  const [operationalHotels, setOperationalHotels] = useState<Counterparty[]>([]);
  const router = useRouter();
  const { user } = useAuth();
  const [selectedPackageId, setSelectedPackageId] = useState<string>(
    () => initialData?.packageId
      ? paquetes.find((pkg) => pkg.id === initialData.packageId)?.id ?? ''
      : paquetes[0]?.id ?? ''
  );
  const [chosenDate, setChosenDate] = useState(initialData?.date);
  const [today, setToday] = useState(argentinaDateKey);
  const [adults, setAdults] = useState<number>(() => {
    const val = initialData?.peopleAdults;
    return typeof val === 'number' && val >= 0 ? val : 1;
  });
  const [minors, setMinors] = useState<number>(() => {
    const val = initialData?.peopleMinors;
    return typeof val === 'number' && val > 0 ? val : 0;
  });
  const peopleTotal = useMemo(() => Math.max(0, (Number(adults) || 0) + (Number(minors) || 0)), [adults, minors]);
  const [depositPercentAdults, setDepositPercentAdults] = useState<string>('');
  const [depositPercentMinors, setDepositPercentMinors] = useState<string>('');
  const [whatsappOnly, setWhatsappOnly] = useState(false);
  const [form, setForm] = useState<FormState>(() => {
    if (initialData) {
      const parts = String(initialData.customerName ?? '').trim().split(/\s+/);
      return {
        ...DEFAULT_FORM_STATE,
        customerFirstName: parts[0] ?? '',
        customerLastName: parts.slice(1).join(' ') ?? '',
        customerEmail: initialData.customerEmail ?? '',
        customerPhone: initialData.customerPhone ?? '',
         customerCountry: initialData.customerCountry ?? '',
        customerDocument: initialData.customerDocument ?? '',
        customerBirthDate: initialData.customerBirthDate ?? '',
        customerComments: initialData.customerComments ?? '',
      };
    }
    return DEFAULT_FORM_STATE;
  });
  const [submitting, setSubmitting] = useState(false);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [savedReservation, setSavedReservation] = useState<SavedReservation | null>(null);
  const reservationsEndpoint = apiEndpoint || '/api/admin/reservas';
  const [vendorId, setVendorId] = useState<string>('');
  const [vendorTerms, setVendorTerms] = useState<AdminVendorOption | null>(null);
  const [referralLinks, setReferralLinks] = useState<AdminVendorLink[]>([]);
  const [selectedReferralCode, setSelectedReferralCode] = useState<string>('');
  const [manualReferralCode, setManualReferralCode] = useState<string>('');
  const [seatDialogOpen, setSeatDialogOpen] = useState(false);
  const [seatLoading, setSeatLoading] = useState(false);
  const [seatData, setSeatData] = useState<{ template: SeatLayoutTemplate; seats: DepartureSeat[] } | null>(null);
  const [selectedSeatIds, setSelectedSeatIds] = useState<string[]>([]);
  const [selectedExtraCodes, setSelectedExtraCodes] = useState<string[]>(initialData?.selectedExtraCodes ?? []);
  /**
   * Adicionales elegidos (del paquete actual o importados de otras
   * excursiones): se envían como `manualExtras` con precio fijado, así no
   * dependen del catálogo del paquete destino.
   */
  const [manualExtras, setManualExtras] = useState<
    Array<{ key: string; title: string; price: number; packageTitle?: string; scope?: 'per_booking' | 'per_person'; choice?: AddonChoice | null; saveGlobal?: boolean }>
  >(() => (initialData?.manualExtras ?? []).map((item, index) => ({ key: item.catalogKey || `duplicate-extra-${index}`, ...item })));
  const [discountInput, setDiscountInput] = useState('');
  const [showAddonCatalog, setShowAddonCatalog] = useState(false);
  const [catalogView, setCatalogView] = useState('Todos');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogLimit, setCatalogLimit] = useState(30);
  const [passengerDetails, setPassengerDetails] = useState<TravelerForm[]>(() =>
    (initialData?.passengerDetails ?? []).map((traveler) => ({
      nationality: traveler.nationality ?? '',
      diet: traveler.diet ?? '',
      firstName: traveler.firstName ?? '',
      lastName: traveler.lastName ?? '',
      age: traveler.age == null ? '' : String(traveler.age),
      birthDate: traveler.birthDate ?? '',
      phone: traveler.phone ?? '',
      document: traveler.document ?? '',
    }))
  );

  const selectedPaquete = useMemo(
    () => paquetes.find((item) => item.id === selectedPackageId) ?? null,
    [paquetes, selectedPackageId]
  );

  useEffect(() => {
    if (paquetes.length > 0 && !selectedPackageId && !initialData?.packageId) {
      setSelectedPackageId(paquetes[0].id);
    }
  }, [paquetes, selectedPackageId, initialData?.packageId]);

  useEffect(() => {
    if (hideReferral || hideVendorSelect) return;
    let cancelled = false;
    const loadLinks = async () => {
      if (!vendorId) {
        setReferralLinks([]);
        return;
      }
      try {
        const links = await fetchAdminVendorLinks(vendorId);
        if (!cancelled) setReferralLinks(links);
      } catch {
        setReferralLinks([]);
      }
    };
    loadLinks();
    return () => {
      cancelled = true;
    };
  }, [vendorId, hideReferral, hideVendorSelect]);

  const referralLinksForPackage = useMemo(() => {
    const packageId = String(selectedPaquete?.id ?? '').trim();
    if (!packageId) return referralLinks;
    return referralLinks.filter((link) => {
      const linkPackageId = String(link.packageId ?? link.experienceId ?? '').trim();
      return !linkPackageId || linkPackageId === packageId;
    });
  }, [referralLinks, selectedPaquete?.id]);

  useEffect(() => {
    if (!vendorId) {
      setSelectedReferralCode('');
      return;
    }
    if (!selectedReferralCode) return;
    const exists = referralLinksForPackage.some((link) => link.code === selectedReferralCode);
    if (!exists) setSelectedReferralCode('');
  }, [referralLinksForPackage, selectedReferralCode, vendorId]);

  // Asignación automática de vendor en modo vendedor (hideVendorSelect)
  useEffect(() => {
    if (!hideVendorSelect || !user || !user.email || vendorId) return;
    const load = async () => {
      try {
        const email = user.email;
        if (!email) return;
        const vendor = await getVendorByEmail(email);
        if (vendor) setVendorId(vendor.id);
      } catch {
        // ignore
      }
    };
    load();
  }, [hideVendorSelect, user, vendorId]);

  useEffect(() => {
    const refreshDay = () => setToday(argentinaDateKey());
    const timer = setInterval(refreshDay, 60_000);
    window.addEventListener('focus', refreshDay);
    return () => { clearInterval(timer); window.removeEventListener('focus', refreshDay); };
  }, []);

  const departures = useMemo(() => selectedPaquete ? getOperationalDepartureDates(selectedPaquete) : [], [selectedPaquete]);
  const dateOptions = useMemo(() => departures.filter(day => day !== 'sin-fecha' && !manualDepartureError(day, today)), [departures, today]);
  const noDepartures = departures.length > 0 && dateOptions.length === 0;
  const date = chosenDate && dateOptions.includes(chosenDate) ? chosenDate : dateOptions[0] ?? 'sin-fecha';
  const replacedDate = chosenDate && chosenDate !== 'sin-fecha' && chosenDate !== date && dateOptions.length > 0;

  const handleFormChange = (field: keyof FormState, value: string) => {
    if (field === 'customerEmail' && value.trim()) setWhatsappOnly(false);
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleNationalityChange = (countryName: string) => {
    setForm((prev) => ({
      ...prev,
      customerCountry: countryName,
      customerPhone: applyPhonePrefix(prev.customerPhone, getCountryDialCode(countryName)),
    }));
  };

  const selectedDialCode = getCountryDialCode(form.customerCountry) || '+54';

  const formattedDateLabel = useMemo(() => {
    if (noDepartures) return 'Sin salidas disponibles';
    if (!date || date === 'sin-fecha') return hideVendorSelect ? 'Sin fecha específica' : 'A coordinar';
    return adminDateLabel(date);
  }, [date, hideVendorSelect, noDepartures]);

  const resolvedSelectedDeparture = useMemo(() => {
    if (!selectedPaquete) return null;
    return resolveDepartureConfig(selectedPaquete, date);
  }, [selectedPaquete, date]);
  const currency = !hideVendorSelect && selectedPaquete && resolvedSelectedDeparture
    ? manualReservationCurrency(selectedPaquete, resolvedSelectedDeparture).toUpperCase()
    : String(resolvedSelectedDeparture?.displayCurrency ?? selectedPaquete?.moneda ?? 'ARS').toUpperCase();
  const providerCatalog = useReservationCatalog(hideVendorSelect ? '' : selectedPackageId, getReservationToken, currency);
  const selectedProvider = providerCatalog.providers.length === 1 ? providerCatalog.providers[0]
    : providerCatalog.providers.find(({ id }) => id === operations.providerId);
  const needsDirectory = !hideVendorSelect && (showAddonCatalog || manualExtras.some(item =>
    !item.key.startsWith(`pkg:${selectedPackageId}:`) ||
    selectedPaquete?.addons?.some(addon => addon.globalCurrency && item.key === `pkg:${selectedPackageId}:${addon.id}`)));
  const directory = useAddonDirectory(needsDirectory, getReservationToken, providerCatalog.addonProviders);

  const loadingCatalog = showAddonCatalog && !directory.ready && !directory.error;
  const addonCatalog = useAddonCatalog(directory, selectedPackageId, selectedProvider?.name, currency);
  const serviceId = (key: string) => serviceIdentity(key, selectedPackageId, directory.excursions);
  const addedServices = new Set(manualExtras.map(item => serviceId(item.key)).filter(Boolean));
  const filteredCatalog = useMemo(() => {
    const terms = normalizeCatalogSearch(catalogQuery).split(' ').filter(Boolean);
    return addonCatalog.filter(entry => (catalogView === 'Todos' || (catalogView === 'Frecuentes' ? entry.frequent :
      catalogView === 'Globales' ? !!entry.global : entry.current)) && terms.every(term => entry.keywords.includes(term)));
  }, [catalogQuery, addonCatalog, catalogView]);

  const selectedExtras = useMemo(() => {
    if (!selectedPaquete) return [];
    return resolveReservationExtraSelections({
      paquete: selectedPaquete,
      selectedExtraCodes,
      manualExtras: manualExtras.map((item) => ({ label: item.title, amount: item.price, perPerson: item.scope !== 'per_booking',
        catalogKey: addonOrigin(item.key) ? item.key : 'manualService' })),
      seatLayoutTemplate: seatData?.template ?? null,
    });
  }, [seatData?.template, manualExtras, selectedExtraCodes, selectedPaquete]);
  const packageAddonOptions = useMemo(
    () => (selectedPaquete ? getPackageAddonOptions(selectedPaquete) : []),
    [selectedPaquete]
  );
  const seatExtraOptions = useMemo(
    () => getSeatLayoutExtraOptions(seatData?.template ?? null),
    [seatData?.template]
  );
  const computedPricing = useMemo(() => {
    if (!selectedPaquete) return null;
    const dpAdults = depositPercentAdults.trim() ? Number(depositPercentAdults) : NaN;
    const dpMinors = depositPercentMinors.trim() ? Number(depositPercentMinors) : NaN;
    return computeReservationPricing(selectedPaquete, date, {
      peopleAdults: Math.max(0, Number(adults) || 0),
      peopleMinors: Math.max(0, Number(minors) || 0),
      depositPercentAdults: Number.isFinite(dpAdults) ? dpAdults : null,
      depositPercentMinors: Number.isFinite(dpMinors) ? dpMinors : null,
      selectedExtras,
    });
  }, [adults, date, depositPercentAdults, depositPercentMinors, minors, selectedExtras, selectedPaquete]);
  const subtotal = computedPricing?.subtotalAmount ?? 0;
  const discount = initialStatus === 'cancelled' ? 0 : Math.round(Number(discountInput) * 100);
  const amountTotal = Math.max(0, subtotal - discount);
  const manualItems = manualExtras.filter(item => item.title.trim() && item.price > 0);
  const indexOfService = (item: typeof manualItems[number]) => selectedExtras.length - manualItems.length + manualItems.indexOf(item);
  const choices = new Map(manualItems.map(item => [indexOfService(item), item.choice ?? null]));
  const main = selectedProvider && { providerId: selectedProvider.id, name: selectedProvider.name, rule: selectedProvider.rule ?? null };
  const rates = selectedAddonRates(selectedExtras, selectedPackageId, main, providerCatalog.addonProviders,
    directory.excursions, { choices, parties: directory.parties });
  const selectedSellerHotel = operationalHotels.find((hotel) => hotel.id === operations.sellerHotelId);
  const referral = vendorTerms?.defaultCommission && !manualReferralCode.trim() && vendorId === vendorTerms.id
    ? computeCommission({ vendor: { defaultCommission: vendorTerms.defaultCommission }, currency, people: peopleTotal,
      commissionOverride: selectedPaquete?.bookingConfig?.referralCommission, amountTotal }) : null;
  const pendingServices = needsDirectory && !directory.ready && manualExtras.some(item => !item.key.startsWith(`pkg:${selectedPackageId}:`));
  let availabilityError = '';
  if (!hideVendorSelect && directory.ready) {
    try {
      validateNewServices(selectedExtras, selectedPackageId, currency, directory.excursions);
    } catch (error) {
      availabilityError = error instanceof Error ? error.message : 'Revisá los adicionales.';
    }
  }
  const providerPreview = !hideVendorSelect && !pendingServices && !availabilityError && providerCatalog.status === 'ready' &&
    (main || !providerCatalog.providers.length) && computedPricing && peopleTotal > 0 && initialStatus !== 'cancelled'
    ? reservationFinancials({
      id: 'preview', currency, people: peopleTotal, date, status: 'reserved', amountTotal: subtotal,
      ...(referral && vendorTerms && { vendorBonusPercent: vendorTerms.bonusPercent, referredBy: {
        vendorId, vendorName: vendorTerms.name, commissionAmount: referral.commissionAmount, commissionCurrency: referral.currency,
      } }),
      extrasTotalAmount: computedPricing.extrasTotalAmount, baseSubtotalAmount: computedPricing.baseSubtotalAmount, selectedExtras,
      operations: { ...operations, version: 1, providers: main ? [main] : [], addonProviders: rates,
        costsComplete: !selectedProvider?.zeroCommissionUnconfirmed, sellerHotelName: selectedSellerHotel?.name ?? '', pickupHotelName: '',
        commissions: selectedSellerHotel ? resolveHotelCommissions(selectedSellerHotel.commissions,
          providerCatalog.hotels?.find(h => h.hotelId === selectedSellerHotel.id)) : null },
    }, discount ? [{ id: 'discount', reservationId: 'preview', method: 'admin', movementType: 'discount', amount: discount, status: 'recorded', currency }] : []) : null;
  const choosingPaidStatus = !hideVendorSelect && (initialStatus === 'reserved' || initialStatus === 'completed');
  const canRegisterCourtesy = choosingPaidStatus && initialStatus === 'completed' && amountTotal === 0 &&
    computedPricing?.pricingMode === 'percent' && computedPricing.baseUnitAmount > 0;
  const registerCourtesy = canRegisterCourtesy && courtesyChecked;
  const amountLabel = useMemo(() => {
    const value = amountTotal / 100;
    if (currency === 'ARS') return `$${value.toLocaleString('es-AR')}`;
    if (currency === 'BRL') return `R$ ${value.toLocaleString('pt-BR')}`;
    if (currency === 'USD') return `USD ${value.toLocaleString('en-US')}`;
    return `${value.toFixed(2)} ${currency}`;
  }, [amountTotal, currency]);

  const salida = useMemo(() => {
    if (!selectedPaquete || !date || date === 'sin-fecha') return null;
    return (selectedPaquete.salidas ?? []).find((s) => s.fecha === date) ?? null;
  }, [selectedPaquete, date]);

  const seatsEnabled = false;

  useEffect(() => {
    setSelectedSeatIds((prev) => prev.slice(0, Math.max(0, peopleTotal)));
  }, [peopleTotal]);

  useEffect(() => {
    setPassengerDetails((prev) => {
      const needed = Math.max(0, peopleTotal - 1);
      if (prev.length === needed) return prev;
      return Array.from({ length: needed }, (_, index) => prev[index] ?? { ...EMPTY_TRAVELER });
    });
  }, [peopleTotal]);

  useEffect(() => {
    const validCodes = new Set(seatExtraOptions.map((item) => item.code));
    setSelectedExtraCodes((prev) => prev.filter((code) => validCodes.has(code as any)));
  }, [seatExtraOptions]);

  const fetchSeatMap = useCallback(async () => {
    if (!user || !selectedPaquete?.id || !date || date === 'sin-fecha' || !seatsEnabled) return;
    setSeatLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/admin/seats?packageId=${encodeURIComponent(selectedPaquete.id)}&date=${encodeURIComponent(date)}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error || 'No se pudo cargar el mapa de butacas');
      }
      const json = await res.json();
      if (!json?.enabled) {
        setSeatData(null);
        setSelectedSeatIds([]);
        return;
      }
      setSeatData({ template: json.template, seats: json.seats });
    } catch {
      setSeatData(null);
    } finally {
      setSeatLoading(false);
    }
  }, [seatsEnabled, selectedPaquete?.id, date, user]);

  useEffect(() => {
    setSeatData(null);
    setSelectedSeatIds([]);
    if (seatsEnabled) void fetchSeatMap();
  }, [seatsEnabled, fetchSeatMap]);

  const seatLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of seatData?.seats ?? []) map.set(String(s.seatId), String(s.label));
    return map;
  }, [seatData?.seats]);

  const selectedSeatLabels = useMemo(() => {
    return selectedSeatIds.map((id) => seatLabelById.get(id) || id).filter(Boolean);
  }, [selectedSeatIds, seatLabelById]);

  const reservationHref = (id: string) => successRedirect?.replace(':id', id) ?? `/admin/ventas/${id}`;

  async function sessionToken() {
    const token = getReservationToken ? await getReservationToken() : await user?.getIdToken();
    if (!token) throw new Error('Iniciá sesión para continuar.');
    return token;
  }

  async function finishReservation(id: string, token: string, files: File[]) {
    const pending: PendingAttachment[] = [];
    const endpoint = `${reservationsEndpoint}/${encodeURIComponent(id)}/adjuntos`;
    for (const file of files) {
      try {
        await attachReservationFile(endpoint, token, file);
      } catch (error) {
        pending.push({ file, error: error instanceof Error ? error.message : 'No se pudo adjuntar el archivo.' });
      }
    }
    if (pending.length) {
      setSavedReservation({ id, pending });
      toast.warning('La reserva está creada, pero quedaron archivos pendientes.');
      return;
    }
    toast.success(files.length ? 'Reserva guardada con sus comprobantes' : 'Reserva creada exitosamente');
    router.push(reservationHref(id));
  }

  async function retryAttachments() {
    if (!savedReservation || uploadingFiles) return;
    setUploadingFiles(true);
    try {
      await finishReservation(savedReservation.id, await sessionToken(), savedReservation.pending.map(({ file }) => file));
    } catch {
      toast.error('No se pudo validar la sesión. Volvé a iniciar sesión para reintentar.');
    } finally {
      setUploadingFiles(false);
    }
  }

  const sanitizedPassengerDetails = useMemo<ReservationTravelerDetails[]>(
    () =>
      passengerDetails.map((traveler): ReservationTravelerDetails => {
        const age = traveler.age.trim() ? Number(traveler.age) : undefined;
        return {
          firstName: traveler.firstName.trim(),
          lastName: traveler.lastName.trim(),
          ...(age === undefined ? {} : { age, travelerType: age < 18 ? 'minor' : 'adult' }),
          birthDate: traveler.birthDate.trim(),
          phone: traveler.phone.trim(),
          document: traveler.document.trim(),
          nationality: traveler.nationality.trim(),
          diet: traveler.diet.trim(),
        };
      }).filter(({ firstName, lastName, age, birthDate, phone, document, nationality, diet }) =>
        Boolean(firstName || lastName || age !== undefined || birthDate || phone || document || nationality || diet)),
    [passengerDetails]
  );

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || savedReservation) return;
    const invalidContact = whatsappOnlyError({ ...form, whatsappOnly });
    if (invalidContact) { toast.error(invalidContact); return; }
    if (!selectedPaquete) {
      toast.error('Seleccioná un paquete antes de continuar');
      return;
    }
    if (noDepartures) { toast.error('No quedan salidas disponibles. Elegí otra excursión.'); return; }
    const dateError = manualDepartureError(date);
    if (dateError) { setToday(argentinaDateKey()); toast.error(dateError); return; }
    if (discount < 0 || (discount > 0 && discount >= subtotal) || !Number.isSafeInteger(discount)) {
      toast.error('El descuento debe ser menor al total de la reserva.');
      return;
    }
    if (!hideVendorSelect && (manualItems.length !== manualExtras.length || manualExtras.length > MAX_RESERVATION_ADDONS)) {
      toast.error(`Completá el título y el precio de cada adicional. Podés sumar hasta ${MAX_RESERVATION_ADDONS}.`);
      return;
    }
    if (availabilityError) {
      toast.error(availabilityError);
      return;
    }
    if (!hideVendorSelect && (pendingServices || rates.some(t => t.unavailable))) {
      toast.error('Revisá los proveedores de los adicionales antes de continuar.');
      return;
    }
    if (!hideVendorSelect) {
      try {
        for (const item of manualExtras) if (item.saveGlobal) manualGlobalAddon(item, currency);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Revisá los adicionales.');
        return;
      }
    }
    if (!hideVendorSelect && providerCatalog.status !== 'ready') {
      toast.error('Revisá que se hayan cargado los hoteles y proveedores de la excursión.');
      return;
    }
    if (!hideVendorSelect && operations.sellerHotelId && (
      !isHotelSellerAllowed(providerCatalog.sellerHotelIds, operations.sellerHotelId) ||
      !operationalHotels.some(({ id, active }) => id === operations.sellerHotelId && active)
    )) {
      toast.error('Elegí un hotel vendedor disponible para esta excursión.');
      return;
    }
    if (!hideVendorSelect && providerCatalog.providers.length > 1 && !selectedProvider) {
      toast.error('Seleccioná un proveedor para esta excursión.');
      return;
    }
    if (!user && !getReservationToken) {
      toast.error('Debes iniciar sesión para crear la reserva');
      return;
    }
    if (peopleTotal < 1) {
      toast.error('La reserva debe incluir al menos una persona');
      return;
    }
    if (seatsEnabled && initialStatus !== 'cancelled' && selectedSeatIds.length !== peopleTotal) {
      toast.error('Debés seleccionar una butaca por pasajero');
      return;
    }

    const amount = initialAmount.trim() ? Math.round(Number(initialAmount) * 100) : undefined;
    const initialPayment = hideVendorSelect
      ? { method: initialPaymentMethod, amount }
      : choosingPaidStatus && !canRegisterCourtesy
        ? { method: initialPaymentMethod, amount, occurredOn: initialPaymentDay, currency }
        : undefined;
    if (!hideVendorSelect) {
      const error = initialReservationStatusError(initialStatus, amountTotal, initialPayment, registerCourtesy);
      if (error) { toast.error(error); return; }
    }

    setSubmitting(true);
    try {
      const token = await sessionToken();
      const response = await fetch(reservationsEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          requestId: creationRequestId.current,
          packageId: selectedPaquete.id,
          date,
          peopleAdults: Math.max(0, Number(adults) || 0),
          peopleMinors: Math.max(0, Number(minors) || 0),
          customerEmail: form.customerEmail,
          ...(whatsappOnly && { whatsappOnly }),
          customerName: `${form.customerFirstName.trim()} ${form.customerLastName.trim()}`.trim(),
          customerPhone: form.customerPhone || undefined,
          customerCountry: form.customerCountry || undefined,
          customerDocument: form.customerDocument || undefined,
          customerBirthDate: form.customerBirthDate || undefined,
          customerComments: form.customerComments || undefined,
          passengerDetails: sanitizedPassengerDetails,
          ...(!hideVendorSelect ? { operations: { ...operations, providerId: selectedProvider?.id }, initialStatus,
            ...(registerCourtesy ? { complimentary: true } : {}) } : {}),
          initialPayment,
          ...(discount > 0 && { discount }),
          ...(depositPercentAdults.trim() ? { depositPercentAdults: Number(depositPercentAdults) } : {}),
          ...(depositPercentMinors.trim() ? { depositPercentMinors: Number(depositPercentMinors) } : {}),
          ...(selectedExtraCodes.length ? { selectedExtraCodes } : {}),
          ...(!hideVendorSelect && manualExtras.length > 0 && { expectedAddonRates: addonRatesRevision(rates) }),
          ...(manualExtras.length
            ? {
                manualExtras: manualExtras.map((item) => ({
                  ...(addonOrigin(item.key) && { catalogKey: item.key }),
                  ...(!hideVendorSelect && item.saveGlobal && { saveGlobal: true }),
                  ...(!hideVendorSelect && { choice: addonChoice(rates.find(rate => rate.index === indexOfService(item))) }),
                  title: item.title,
                  price: Math.max(0, Number(item.price) || 0),
                  scope: item.scope ?? 'per_person',
                })),
              }
            : {}),
          ...(seatsEnabled ? { selectedSeats: selectedSeatLabels } : {}),
          ...(vendorId ? { vendorId } : {}),
          ...(!hideReferral && (manualReferralCode.trim()
            ? { referralCode: manualReferralCode.trim() }
            : selectedReferralCode.trim()
              ? { referralCode: selectedReferralCode.trim() }
              : {})),
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        const detailMessage = errorData?.detail ? `${errorData.error} (${errorData.detail})` : (errorData?.error ?? 'No se pudo crear la reserva');
        throw new Error(detailMessage);
      }

      invalidateAdminData();
      const payload = await response.json();
      if (typeof payload.id !== 'string' || !payload.id) throw new Error('No pudimos identificar la reserva. Reintentá el guardado.');
      if (payload.notificationWarning) toast.warning(payload.notificationWarning);
      await finishReservation(payload.id, token, attachments);
    } catch (error) {
      console.error('[AdminReservaForm] Error creando reserva:', error);
      toast.error(error instanceof Error && error.message ? error.message : 'No pudimos crear la reserva, revisá los datos e intentá otra vez');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedPickupHotel = operationalHotels.find((hotel) => hotel.id === operations.pickupHotelId);

  if (savedReservation) {
    return (
      <Card>
        <CardHeader><CardTitle>Reserva creada</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p role="status">Quedaron comprobantes pendientes. Podés reintentar la carga sin volver a crear la reserva.</p>
          <ul className="list-disc space-y-1 pl-5">
            {savedReservation.pending.map(({ file, error }, index) => (
              <li key={`${file.name}-${index}`}><strong>{file.name}:</strong> {error}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={uploadingFiles} onClick={() => void retryAttachments()}>
              {uploadingFiles ? 'Subiendo archivos…' : 'Reintentar archivos pendientes'}
            </Button>
            <Button type="button" variant="outline" disabled={uploadingFiles} onClick={() => router.push(reservationHref(savedReservation.id))}>
              Abrir reserva sin los archivos pendientes
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className={!hideVendorSelect ? 'admin-reservation-page space-y-6' : 'space-y-6'}>
      <div className="admin-page-heading flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.16em] text-gray-400">
            Operación · Reservas
          </p>
          <h1 className="mt-1.5 text-[22px] font-bold tracking-[-0.02em] text-gray-900">{initialData ? 'Duplicar reserva' : 'Crear reserva manual'}</h1>
          <p className="mt-0.5 text-sm text-gray-500">
            {initialData ? 'Revisá los datos copiados y confirmá la nueva reserva; se guardará como una venta independiente.' : 'Elegí la excursión, completá los pasajeros y coordiná el retiro.'}
          </p>
        </div>
        <Button asChild variant="outline" className="shrink-0 rounded-full text-sm font-medium">
          <Link href="/admin/ventas">Ver ventas existentes</Link>
        </Button>
      </div>

      {!hideVendorSelect && <nav className="admin-editor-nav" aria-label="Secciones de la reserva">
        <a href="#reservation-excursion">Excursión</a>
        <a href="#reservation-customer">Pasajeros</a>
        <a href="#reservation-pickup">Venta y retiro</a>
        <a href="#reservation-payment">Pagos</a>
        <a href="#reservation-notes">Notas y archivos</a>
      </nav>}
      <div className={!hideVendorSelect ? 'admin-reservation-editor grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]' : 'grid gap-6 lg:grid-cols-[1.15fr_0.85fr]'}>
        <Card className="admin-reservation-main-card bg-white shadow-sm ring-1 ring-black/5">
          <CardContent className="p-5 sm:p-6">
            <form id="manual-reservation-form" onSubmit={handleSubmit} className="admin-reservation-form space-y-7">
              <section id="reservation-excursion" className="space-y-4">
                <div className="flex items-center gap-3">
                  <span role="heading" aria-level={2} className="admin-section-title text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">{hideVendorSelect ? '01 · Reserva' : '01 · Excursión y salida'}</span>
                  <div className="h-px flex-1 bg-gray-100" />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="reservation-package">{hideVendorSelect ? 'Paquete' : 'Excursión'}</Label>
                     <AdminCatalogSelect
                       id="reservation-package"
                       label={hideVendorSelect ? 'Paquete' : 'Excursión'}
                        options={paquetes.map((pkg) => ({
                          value: pkg.id, label: pkg.titulo,
                          detail: !hideVendorSelect && !pkg.visible ? [pkg.destino, 'Solo uso interno'].filter(Boolean).join(' · ') : pkg.destino,
                          keywords: pkg.slug,
                        }))}
                       placeholder="Buscá una excursión…"
                       value={selectedPackageId}
                       onValueChange={(value) => {
                           setSelectedPackageId(value);
                           setChosenDate(undefined);
                           setManualExtras(items => items.flatMap(item => {
                             const offer = globalOfferForSale(serviceId(item.key), value, directory.excursions, directory.globals);
                             if (offer) return [{ ...item, ...offer, key: offer.catalogKey, packageTitle: undefined }];
                             if (item.key.startsWith('pkg:')) return [];
                             return [item.key.startsWith(`catalog:${value}:`) ? { ...item, key: item.key.replace(/^catalog:/, 'pkg:') } : item];
                           }));
                           setDiscountInput('');
                          if (!hideVendorSelect) {
                            setOperations((current) => ({ ...current, providerId: undefined }));
                           setInitialAmount('');
                           setCourtesyChecked(false);
                         }
                       }}
                     />
                </div>
                {!hideVendorSelect && selectedPaquete && <ReservationProviderField catalog={providerCatalog}
                  value={operations.providerId} onChange={(providerId) => setOperations((current) => ({ ...current, providerId }))} disabled={submitting} />}
                   {!hideStatus && <div className="space-y-1">
                    <Label htmlFor="reservation-status">Estado inicial</Label>
                    <select
                      id="reservation-status"
                      className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                      value={initialStatus}
                      disabled={submitting}
                      onChange={(event) => {
                        setInitialStatus(event.target.value as ReservationBusinessStatus);
                        setCourtesyChecked(false);
                      }}
                    >
                      {Object.entries(reservationStatusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                    </select>
                    {initialStatus === 'cancelled' && <p className="admin-caption">Se creará cancelada, sin registrar cobros ni ocupar butacas.</p>}
                  </div>}
              </div>

               <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Fecha de la excursión</Label>
                  {dateOptions.length > 1 ? (
                    <AdminDatePicker aria-label="Fecha de la excursión" required value={date}
                      min={dateOptions[0]} max={dateOptions.at(-1)} allowedDates={dateOptions.length ? dateOptions : undefined}
                      onValueChange={setChosenDate} />
                  ) : (
                    <div className="admin-reservation-departure">
                      <CalendarDays size={16} aria-hidden="true" />
                      <output aria-label="Fecha de la excursión">{formattedDateLabel}</output>
                    </div>
                  )}
                  {noDepartures || replacedDate ? (
                    <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                      {noDepartures ? 'Ya pasaron todas las salidas. Elegí otra excursión.'
                        : `La salida del ${adminDateLabel(chosenDate)} ya no está disponible. Revisá la nueva fecha antes de guardar.`}
                    </p>
                  ) : (
                    <p className="admin-caption">{dateOptions.length === 1 ? 'Única salida disponible.' : dateOptions.length > 1
                      ? `${dateOptions.length} salidas disponibles desde el ${adminDateLabel(dateOptions[0])}.`
                      : selectedPaquete ? 'La excursión no tiene salidas programadas.' : 'Seleccioná una excursión para ver su salida.'}</p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="reservation-adults" className="text-xs text-gray-500">Adultos</Label>
                      <Input
                        id="reservation-adults"
                        type="number"
                        min={0}
                        max={50}
                        value={adults}
                        onChange={(e) => setAdults(parseInt(e.target.value || '0', 10))}
                      />
                      {!selectedPackageId && initialData?.packageId && <p className="text-sm text-slate-600">
                        La excursión original no está disponible para reservas manuales. Seleccioná otra para continuar.
                      </p>}
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="reservation-minors" className="text-xs text-gray-500">Menores</Label>
                      <Input
                        id="reservation-minors"
                        type="number"
                        min={0}
                        max={50}
                        value={minors}
                        onChange={(e) => setMinors(parseInt(e.target.value || '0', 10))}
                      />
                    </div>
                  </div>
                  <p className="text-xs text-gray-500">
                    Máximo por reserva:{' '}
                    {selectedPaquete?.bookingConfig?.maxPeoplePerBooking ?? selectedPaquete?.capacidadMaxima ?? 50}
                  </p>
                </div>
              </div>

              {selectedPaquete?.reservationPricing?.mode === 'percent' ? (
                <div className="grid gap-3 rounded-2xl bg-gray-50 p-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs text-gray-600">Adultos (%)</Label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={depositPercentAdults}
                      onChange={(e) => setDepositPercentAdults(e.target.value)}
                      placeholder="Auto"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-gray-600">Menores (%)</Label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={depositPercentMinors}
                      onChange={(e) => setDepositPercentMinors(e.target.value)}
                      placeholder="Auto"
                    />
                  </div>
                </div>
              ) : null}

              {packageAddonOptions.length > 0 ? (
                <div className="rounded-2xl bg-gray-50 p-4">
                  <Label className="text-xs text-gray-600">{hideVendorSelect ? 'Adicionales del paquete' : 'Adicionales de la excursión'}</Label>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {!hideVendorSelect && 'Podés cambiar la aplicación en cada servicio seleccionado.'}
                  </p>
                  <div className="mt-3 space-y-2">
                    {packageAddonOptions.map((addon) => {
                      const key = `pkg:${selectedPackageId}:${addon.id}`;
                      const checked = addedServices.has(serviceId(key));
                      return (
                        <label
                          key={addon.id}
                          className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition ${
                            checked ? 'border-neutral-300 bg-white' : 'border-transparent bg-white'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(next) =>
                                setManualExtras((prev) =>
                                  next
                                    ? [
                                        ...prev,
                                        {
                                          key,
                                          title: addon.title,
                                          scope: addon.scope ?? 'per_person',
                                          price: Math.max(0, Number(addon.price) || 0),
                                        },
                                      ]
                                    : prev.filter((item) => serviceId(item.key) !== serviceId(key))
                                )
                              }
                              disabled={submitting || (!checked && manualExtras.length >= MAX_RESERVATION_ADDONS)}
                              aria-label={addon.title}
                            />
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium text-gray-900">{addon.title}</span>
                              {addon.description ? (
                                <span className="block truncate text-xs text-gray-500">{addon.description}</span>
                              ) : null}
                            </span>
                          </span>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-gray-900">
                            {formatAmountCents(Math.round(addon.price * 100), currency)}
                            <span className="block text-right text-xs font-normal">{addon.scope === 'per_booking' ? 'Por reserva' : 'Por pasajero'}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className={hideVendorSelect ? 'hidden' : 'admin-reservation-addon-catalog rounded-2xl bg-gray-50 p-4'}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <Label className="text-xs text-gray-600">Catálogo de adicionales</Label>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Buscá servicios globales o de otras excursiones.
                    </p>
                  </div>
                  <AddonDisclosureButton open={showAddonCatalog} controls="reservation-addon-catalog" disabled={submitting} onToggle={() => setShowAddonCatalog((prev) => !prev)} closedLabel="Buscar adicionales" />
                </div>
                {needsDirectory && <AddonDirectoryStatus directory={directory} />}
                {showAddonCatalog ? (
                  <div id="reservation-addon-catalog" className="mt-3">
                    <div role="group" aria-label="Origen del adicional" className="mb-2 flex flex-wrap gap-1">
                      {['Todos', 'Frecuentes', 'De esta excursión', 'Globales'].map(view => <button key={view} type="button"
                        aria-pressed={catalogView === view} onClick={() => { setCatalogView(view); setCatalogLimit(30); }}
                        className={`rounded-full px-3 py-2 text-xs font-medium ${catalogView === view ? 'bg-indigo-700 text-white' : 'bg-white text-slate-700'}`}>{view}</button>)}
                    </div>
                    <Input
                      value={catalogQuery}
                      onChange={(event) => { setCatalogQuery(event.target.value); setCatalogLimit(30); }}
                      placeholder="Buscar por adicional o excursión…"
                      aria-label="Buscar por adicional, excursión, proveedor o precio"
                      disabled={submitting}
                    />
                    <p className="mt-1 text-xs text-slate-600">También podés buscar por proveedor o precio.</p>
                    <div className="mt-2 max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                      {filteredCatalog.length === 0 ? (
                        <p className="rounded-xl bg-white px-3 py-2.5 text-xs text-gray-500">
                          {loadingCatalog
                            ? 'Cargando catálogo…'
                            : catalogView === 'Frecuentes' && !catalogQuery ? 'Acá aparecerán tus favoritos y los globales que uses en reservas.' : 'Sin resultados. Probá con otro nombre o precio.'}
                        </p>
                      ) : (
                        filteredCatalog.slice(0, catalogLimit).map((entry) => {
                          const { key } = entry;
                          const added = addedServices.has(serviceId(key));
                          return (
                            <div
                              key={key}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-black/[0.04]"
                            >
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium text-gray-900">{entry.addon.title}</span>
                                <span className="block text-xs text-gray-500">{entry.global?.favorite && '★ '}{entry.packageTitle}
                                  {entry.global && ` · ${entry.addon.scope === 'per_booking' ? 'Por reserva' : 'Por pasajero'}`}</span>
                                <span className="block break-words text-xs text-indigo-800">{entry.providerLabel}</span>
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                <span className="text-sm font-semibold tabular-nums text-gray-900">
                                  {formatAmountCents(Math.round(entry.addon.price * 100), currency)}
                                </span>
                                <Button
                                  type="button"
                                  variant={added ? 'outline' : 'default'}
                                  size="sm"
                                  disabled={submitting || added || manualExtras.length >= MAX_RESERVATION_ADDONS}
                                  onClick={() =>
                                    setManualExtras((prev) =>
                                      added
                                        ? prev
                                        : [
                                            ...prev,
                                            {
                                              key,
                                              title: entry.addon.title,
                                              price: entry.addon.price,
                                              scope: entry.addon.scope ?? 'per_person',
                                              packageTitle: entry.packageTitle,
                                            },
                                          ]
                                    )
                                  }
                                >
                                  {added ? 'Sumado' : 'Sumar'}
                                </Button>
                              </span>
                            </div>
                          );
                        })
                      )}
                      {filteredCatalog.length > catalogLimit && <Button type="button" size="sm" variant="outline"
                        onClick={() => setCatalogLimit(limit => limit + 30)}>Ver más resultados ({filteredCatalog.length - catalogLimit})</Button>}
                    </div>
                  </div>
                ) : null}
              </div>
              {!hideVendorSelect && <div className="min-w-0 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">Servicios seleccionados ({manualExtras.length}) · {formatAmountCents(computedPricing?.extrasTotalAmount ?? 0, currency)}</p>
                  <Button type="button" size="sm" variant="outline" disabled={submitting || manualExtras.length >= MAX_RESERVATION_ADDONS}
                    onClick={() => setManualExtras(prev => [...prev, { key: crypto.randomUUID(), title: '', price: 0, scope: 'per_booking' }])}>
                    + Agregar adicional manual
                  </Button>
                </div>
                {manualExtras.length >= MAX_RESERVATION_ADDONS && <p className="text-xs text-slate-600">Llegaste al máximo de {MAX_RESERVATION_ADDONS} adicionales por reserva.</p>}
                {availabilityError && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{availabilityError}</p>}
                {manualExtras.map((item, position) => {
                  const origin = addonOrigin(item.key);
                  const change = (data: Partial<typeof item>) => setManualExtras(prev => prev.map((row, i) => i === position ? { ...row, ...data } : row));
                  const line = manualItems.includes(item) && providerPreview?.allocation?.lines.find(l => l.term.index === indexOfService(item));
                  const total = Math.round(item.price * 100) * (item.scope === 'per_booking' ? 1 : peopleTotal);
                  const sourceName = item.packageTitle || (item.key.startsWith('global:') ? 'Catálogo global' : paquetes.find(p => p.id === origin?.packageId)?.titulo);
                  return <fieldset key={`${item.key}:${position}`} disabled={submitting} className="min-w-0 space-y-3 rounded-xl border bg-white p-3 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <strong className="break-words">{item.title || 'Adicional manual'}</strong>
                        <p className="text-xs text-slate-600">{origin ? sourceName || origin.packageId : 'Manual'} · {formatAmountCents(total, currency)}</p>
                      </div>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Quitar ${item.title || 'adicional manual'}`}
                        onClick={() => setManualExtras(prev => prev.filter((_, i) => i !== position))}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                    {!origin && <div className="grid gap-2 sm:grid-cols-2">
                      <label>Nombre del servicio<Input required maxLength={item.saveGlobal ? 80 : 120} value={item.title} onChange={e => change({ title: e.target.value })} /></label>
                      <label>Precio unitario ({currency})<Input type="number" required min="0.01" step="0.01" value={item.price || ''}
                        onChange={e => change({ price: Number(e.target.value) })} /></label>
                    </div>}
                    <label className="grid gap-1">Aplicación
                      <select className="h-10 min-w-0 rounded-lg border bg-white px-2" value={item.scope ?? 'per_person'}
                        onChange={e => change({ scope: e.target.value === 'per_booking' ? 'per_booking' : 'per_person' })}>
                        <option value="per_booking">Una vez por reserva</option><option value="per_person">Por persona ({peopleTotal})</option>
                      </select>
                    </label>
                    {(origin?.packageId === selectedPackageId ? providerCatalog.status === 'ready' : directory.ready) &&
                      <ServiceProviderField directory={directory} local={providerCatalog.addonProviders} packageId={selectedPackageId}
                        source={origin ? item.key : 'manualService'} title={item.title} choice={item.choice} mainName={main?.name}
                        disabled={submitting} onChange={choice => change({ choice })} />}
                    {!origin && <SaveGlobalOption checked={!!item.saveGlobal} disabled={submitting} choice={item.choice}
                      onChange={saveGlobal => change({ saveGlobal })} />}
                    {line && line.service.cost !== null && <p className="rounded-lg bg-indigo-50 p-2 text-xs tabular-nums text-indigo-950">
                      {line.term.name} ({line.term.percent}%): {formatAmountCents(line.service.cost, currency)} · BAFT: {formatAmountCents(line.service.net - line.service.cost, currency)}
                    </p>}
                  </fieldset>;
                })}
                <label className="grid gap-1 text-sm">Descuento sobre la venta ({currency})
                  <Input type="number" min="0" step="0.01" placeholder="0" value={discountInput} disabled={submitting || initialStatus === 'cancelled'}
                    onChange={event => setDiscountInput(event.target.value)} />
                </label>
              </div>}
            </section>

            {seatsEnabled && date !== 'sin-fecha' ? (
              <div className="rounded-2xl bg-gray-50 p-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-sm font-semibold text-gray-900">Butacas</div>
                    <div className="text-xs text-gray-600">
                      Seleccionadas: <span className="font-semibold text-gray-900">{selectedSeatLabels.length}</span> / {peopleTotal}
                    </div>
                    {selectedSeatLabels.length > 0 ? (
                      <div className="mt-1 text-xs text-gray-600">{selectedSeatLabels.join(', ')}</div>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={seatLoading || submitting}
                      onClick={() => {
                        setSeatDialogOpen(true);
                        if (!seatData) void fetchSeatMap();
                      }}
                    >
                      Elegir butacas
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={seatLoading || submitting}
                      onClick={() => setSelectedSeatIds([])}
                    >
                      Limpiar
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

              <section id="reservation-customer" className="space-y-4">
                <div className="flex items-center gap-3">
                  <span role="heading" aria-level={2} className="admin-section-title text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">{hideVendorSelect ? '02 · Titular' : '02 · Titular y pasajeros'}</span>
                  <div className="h-px flex-1 bg-gray-100" />
                </div>
                <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
                  <div className="space-y-1.5">
                     <Label htmlFor="reservation-first-name">Nombre</Label>
                    <Input
                      id="reservation-first-name"
                      value={form.customerFirstName}
                      onChange={(event) => handleFormChange('customerFirstName', event.target.value)}
                      placeholder="Ej: Juan"
                    />
                  </div>
                  <div className="space-y-1.5">
                     <Label htmlFor="reservation-last-name">Apellido</Label>
                    <Input
                      id="reservation-last-name"
                      value={form.customerLastName}
                      onChange={(event) => handleFormChange('customerLastName', event.target.value)}
                      placeholder="Ej: Garcia"
                    />
                  </div>
                  <div className="col-span-2 space-y-1.5 md:col-span-1">
                     <Label htmlFor="reservation-email">Email (opcional)</Label>
                    <Input
                      id="reservation-email"
                      type="email"
                      value={form.customerEmail}
                      onChange={(event) => handleFormChange('customerEmail', event.target.value)}
                      placeholder="tu@email.com"
                    />
                    <CustomerEmailPreference {...form} manual whatsappOnly={whatsappOnly} onChange={setWhatsappOnly} disabled={submitting}/>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label>Nacionalidad</Label>
                     <AdminCatalogSelect label="Nacionalidad del titular" value={form.customerCountry} valueLabel={form.customerCountry}
                       onValueChange={handleNationalityChange} options={nationalityOptions} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>WhatsApp</Label>
                    <PhoneWithPrefixInput
                      value={form.customerPhone}
                      dialCode={selectedDialCode}
                      onValueChange={(next) => handleFormChange('customerPhone', next)}
                      placeholder="11 ..."
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="reservation-document">DNI / Pasaporte</Label>
                    <Input
                      id="reservation-document"
                      value={form.customerDocument}
                      onChange={(event) => handleFormChange('customerDocument', event.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                     <Label htmlFor="reservation-birth-date">Fecha de nacimiento</Label>
                    <AdminDatePicker
                      id="reservation-birth-date"
                      aria-label="Nacimiento del titular"
                      value={form.customerBirthDate}
                      onValueChange={(value) => handleFormChange('customerBirthDate', value)}
                    />
                  </div>
                </div>
              {!hideReferral && !hideVendorSelect && (
                <details className="admin-referral-disclosure">
                  <summary>Asignar vendedor o código referido <span className="admin-caption">Opcional</span></summary>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label>Vendedor referido</Label>
                  <VendorCombobox
                    value={vendorId}
                    onChange={(id, vendor) => {
                      setVendorTerms(vendor);
                      setVendorId(id);
                      setSelectedReferralCode('');
                      setManualReferralCode('');
                    }}
                  />
                    </div>
                    <div className="space-y-1">
                      <Label>Código del vendedor</Label>
                       <AdminCatalogSelect
                         label="Código del vendedor"
                         value={selectedReferralCode}
                         onValueChange={(value) => {
                           setSelectedReferralCode(value);
                           setManualReferralCode('');
                         }}
                         disabled={!vendorId || referralLinksForPackage.length === 0}
                         options={[{ value: '', label: 'Sin código' }, ...referralLinksForPackage.map((link) => ({ value: link.code, label: link.code, detail: link.experienceName }))]}
                       />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="reservation-referral-code">Código manual</Label>
                      <Input
                        id="reservation-referral-code"
                        placeholder="o ingresá un código manual"
                        value={manualReferralCode}
                        onChange={(e) => {
                          setManualReferralCode(e.target.value);
                          if (e.target.value.trim()) setSelectedReferralCode('');
                        }}
                      />
                    </div>
                  </div>
                </details>
              )}

              {passengerDetails.length > 0 ? (
                <section className="space-y-3 rounded-2xl bg-gray-50 p-4">
                  <div className="flex items-center gap-3">
                    <span role="heading" aria-level={3} className="admin-subsection-title text-sm font-semibold text-gray-900">Pasajeros adicionales</span>
                    <div className="h-px flex-1 bg-gray-100" />
                  </div>
                  <div className="space-y-3">
                    {passengerDetails.map((traveler, index) => (
                      <div key={`traveler-${index}`} className="rounded-2xl border border-gray-200 bg-white p-4">
                        <p className="text-sm font-semibold text-gray-900">Pasajero {index + 2}</p>
                        <div className="mt-3 grid gap-3 md:grid-cols-2">
                          <div className="space-y-1">
                            <Label className="text-xs text-gray-600">Nombre</Label>
                            <Input
                              value={traveler.firstName}
                              onChange={(event) =>
                                setPassengerDetails((prev) =>
                                  prev.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, firstName: event.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-gray-600">Apellido</Label>
                            <Input
                              value={traveler.lastName}
                              onChange={(event) =>
                                setPassengerDetails((prev) =>
                                  prev.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, lastName: event.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-gray-600">Edad</Label>
                            <Input
                              type="number"
                              min={0}
                              max={120}
                              value={traveler.age}
                              onChange={(event) =>
                                setPassengerDetails((prev) =>
                                  prev.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, age: event.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-gray-600">Fecha de nacimiento</Label>
                            <AdminDatePicker
                              aria-label={`Nacimiento del pasajero ${index + 2}`}
                              value={traveler.birthDate}
                              onValueChange={(value) =>
                                setPassengerDetails((prev) =>
                                  prev.map((item, itemIndex) => (itemIndex === index ? { ...item, birthDate: value } : item))
                                )
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-gray-600">Teléfono</Label>
                            <Input
                              value={traveler.phone}
                              onChange={(event) =>
                                setPassengerDetails((prev) =>
                                  prev.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, phone: event.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-gray-600">Documento</Label>
                            <Input
                              value={traveler.document}
                              onChange={(event) =>
                                setPassengerDetails((prev) =>
                                  prev.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, document: event.target.value } : item
                                  )
                                )
                              }
                            />
                          </div>
                           <div className="space-y-1"><Label className="text-xs text-gray-600">Nacionalidad</Label>
                             <AdminCatalogSelect label={`Nacionalidad del pasajero ${index + 2}`} value={traveler.nationality} valueLabel={traveler.nationality}
                               options={nationalityOptions} onValueChange={(nationality) => setPassengerDetails((prev) => prev.map((item, i) => i === index ? { ...item, nationality } : item))} />
                           </div>
                          <div className="space-y-1"><Label className="text-xs text-gray-600">Dieta / alergias</Label><Input value={traveler.diet} onChange={(e) => setPassengerDetails((prev) => prev.map((item, i) => i === index ? { ...item, diet: e.target.value } : item))} /></div>
                        </div>
                      </div>
                     ))}
                  </div>
                </section>
              ) : null}
              </section>

                 {!hideVendorSelect ? <ManualReservationFlow embedded loader={loadManualHotels} getToken={getReservationToken}
                   catalog={providerCatalog} onHotelsLoaded={setOperationalHotels} value={operations} onChange={setOperations} total={amountTotal} currency={currency} /> : <section id="reservation-payment" className="space-y-3 rounded-xl border bg-white p-5"><h2 className="font-semibold">Cobro inicial</h2><div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Medio<select className="h-10 w-full rounded border px-2" value={initialPaymentMethod} onChange={(e) => setInitialPaymentMethod(e.target.value as InitialPayment['method'])}><option value="pending">Sin cobro registrado</option><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="card">Tarjeta</option></select></label><label className="text-sm">Importe (vacío = total)<Input type="number" min="0" step="0.01" disabled={initialPaymentMethod === 'pending'} value={initialAmount} onChange={(e) => setInitialAmount(e.target.value)} /></label></div></section>}
               {!hideVendorSelect && <section id="reservation-payment" aria-labelledby="reservation-payment-title" className="space-y-4">
                 <div className="flex items-center gap-3">
                   <h2 id="reservation-payment-title" className="admin-section-title">04 · Pagos</h2>
                   <div className="h-px flex-1 bg-gray-100" />
                 </div>

                 {canRegisterCourtesy ? (
                   <label className="flex items-center gap-2 text-sm">
                     <input type="checkbox" checked={courtesyChecked} disabled={submitting} onChange={(event) => setCourtesyChecked(event.target.checked)} />
                     Registrar cortesía
                   </label>
                 ) : choosingPaidStatus ? (
                   <fieldset className="space-y-3 rounded-xl bg-slate-50 p-4" disabled={submitting}>
                     <legend className="px-1 font-semibold">Cobro inicial</legend>
                     <p className="admin-caption">
                       Registrá solo dinero que ya recibiste. Total: {formatAmountCents(amountTotal, currency)}.
                       {' '}{initialStatus === 'reserved' ? 'La seña debe ser menor al total.' : 'El cobro debe cubrir el total.'}
                     </p>
                     <div className="grid gap-3 sm:grid-cols-3">
                       <div className="space-y-1">
                         <Label htmlFor="reservation-initial-method">Medio de cobro</Label>
                         <select
                           id="reservation-initial-method"
                           className="h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
                           value={initialPaymentMethod === 'pending' ? '' : initialPaymentMethod}
                           required
                           onChange={(event) => setInitialPaymentMethod((event.target.value || 'pending') as InitialPayment['method'])}
                         >
                           <option value="">Seleccioná</option>
                           <option value="cash">Efectivo</option>
                           <option value="transfer">Transferencia</option>
                           <option value="card">Tarjeta</option>
                         </select>
                       </div>
                       <div className="space-y-1">
                         <Label htmlFor="reservation-initial-amount">Importe recibido ({currency})</Label>
                         <Input id="reservation-initial-amount" type="number" min="0.01" step="0.01" required value={initialAmount} onChange={(event) => setInitialAmount(event.target.value)} />
                       </div>
                       <div className="space-y-1">
                         <Label htmlFor="reservation-initial-day">Fecha del cobro</Label>
                         <AdminDatePicker id="reservation-initial-day" required max={argentinaDateKey()} value={initialPaymentDay} onValueChange={setInitialPaymentDay} />
                       </div>
                     </div>
                   </fieldset>
                 ) : (
                   <p className="admin-caption">
                     {initialStatus === 'cancelled'
                       ? 'No se registrará un cobro al crear la reserva cancelada.'
                       : 'La reserva se creará sin cobro inicial. Podés registrarlo después desde su detalle.'}
                   </p>
                 )}
               </section>}
               <section id="reservation-notes" className="space-y-4">
                 <div className="flex items-center gap-3">
                   <span role="heading" aria-level={2} className="admin-section-title text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">05 · Notas y comprobantes</span><span className="admin-caption">Opcional</span>
                  <div className="h-px flex-1 bg-gray-100" />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="reservation-comments">Comentarios del cliente</Label>
                  <Textarea
                    id="reservation-comments"
                    value={form.customerComments}
                    onChange={(event) => handleFormChange('customerComments', event.target.value)}
                    placeholder="Anotá condiciones especiales, requerimientos o cualquier observación"
                    className="min-h-[100px]"
                  />
                </div>

                <div className="space-y-2">
                   <AdminFilePicker
                     label="Adjuntar comprobantes y archivos"
                     description="PDF, JPG, PNG o WebP. Se suben al crear la reserva."
                     accept={RESERVATION_ATTACHMENT_ACCEPT}
                     maxSize={MAX_MULTIPART_FILE_BYTES}
                     multiple
                     maxFiles={10}
                     disabled={submitting}
                     files={attachments}
                     onFilesSelected={(files) => setAttachments((current) => [...current, ...files])}
                     onRemove={(index) => setAttachments((current) => current.filter((_, i) => i !== index))}
                     successLabel=""
                     retryable={false}
                   />
                </div>
              </section>

              {hideVendorSelect && <div className="space-y-3">
                <Button
                  type="submit"
                   disabled={submitting || noDepartures}
                  className="group h-12 w-full rounded-full bg-neutral-900 text-[15px] font-semibold tracking-[-0.01em] text-white transition-all duration-300 hover:bg-neutral-700 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-40"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Guardando reserva
                    </>
                  ) : (
                    'Crear reserva'
                  )}
                </Button>
              </div>}
            </form>
          </CardContent>
        </Card>

        <aside aria-label="Resumen de la reserva" className="admin-reservation-summary lg:sticky lg:top-6 lg:self-start">
        <Card className="bg-white shadow-sm ring-1 ring-black/5">
          <CardHeader className="space-y-1 pb-4">
            <CardTitle className="text-[15px] font-semibold text-gray-900">Resumen</CardTitle>
            <p className="text-xs text-gray-400">Revisá los datos antes de crear la reserva.</p>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="divide-y divide-gray-100 rounded-2xl border border-gray-100">
              <div className="px-4 py-2.5">
                <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Excursión</p>
                <p className="mt-0.5 text-sm font-semibold text-gray-900">
                  {selectedPaquete?.titulo ?? '—'}
                </p>
              </div>
              <div className="px-4 py-2.5">
                <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Fecha</p>
                <p className="mt-0.5 text-sm font-medium capitalize text-gray-900">{formattedDateLabel}</p>
              </div>
              <div className="px-4 py-2.5">
                <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Pasajeros</p>
                <p className="mt-0.5 text-sm font-semibold text-gray-900">{peopleTotal}</p>
              </div>
              {!hideVendorSelect && <>
                <div className="px-4 py-2.5"><p className="admin-eyebrow">Venta</p><p>{operations.sellerHotelId ? selectedSellerHotel?.name || 'Hotel por seleccionar' : 'BAFT'} · {salesChannelLabel(operations.channel)}</p></div>
                 <div className="px-4 py-2.5"><p className="admin-eyebrow">Retiro</p><p>{selectedPickupHotel?.name || operations.pickupAddress || 'Punto a confirmar'}</p><p className="admin-caption">{operations.pickupTime || 'Horario a confirmar'}</p></div>
                 <div className="px-4 py-2.5">
                   <p className="admin-eyebrow">Proveedor</p>
                    <p>{selectedProvider?.name || (providerCatalog.providers.length ? 'Por seleccionar' : 'Sin asignar')}</p>
                    {providerPreview?.allocation?.lines.map(({ term, service }) => <p className="admin-caption" key={term.index}>
                      {term.label} · {term.name}{service.cost !== null && ` (${term.percent}%): ${formatAmountCents(service.cost, currency)}`}
                    </p>)}
                   {providerPreview && (providerPreview.providerCostIssue
                     ? <p className="admin-caption text-amber-900">{rates.some(t => t.unavailable) ? 'Revisá los proveedores de los adicionales.' : providerCostIssueLabels[providerPreview.providerCostIssue]}</p>
                     : <>
                       {providerPreview.grossProfit !== null && <p className="admin-caption">BAFT retiene: {formatAmountCents(providerPreview.grossProfit, currency)}</p>}
                       <p className="admin-caption">{providerPreview.providers.length > 1 ? 'Costo de proveedores' : 'Costo del proveedor'}: {formatAmountCents(providerPreview.providerCost, currency)}</p>
                     </>)}
                   {providerPreview && <FinancialDistribution finance={providerPreview} currency={currency} referralPending={!referral && (!!vendorId || !!manualReferralCode.trim())} />}
                 </div>
              </>}
            </div>

            <div className="rounded-2xl bg-gray-50 p-4">
              <div className="admin-eyebrow flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">
                <Receipt className="h-3.5 w-3.5" />
                Precio
              </div>
              <div className="mt-3 space-y-2 text-sm">
                <p className="flex items-center justify-between gap-3">
                  <span className="text-gray-500">
                    Subtotal · {peopleTotal} {peopleTotal === 1 ? 'pasajero' : 'pasajeros'}
                  </span>
                  <span className="font-semibold tabular-nums text-gray-900">
                    {computedPricing ? formatAmountCents(computedPricing.baseSubtotalAmount, currency) : '—'}
                  </span>
                </p>
                {selectedExtras.map((extra, index) => (
                  <p key={`${extra.code}-${extra.source}-${index}`} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-gray-500">+ {extra.label}</span>
                    <span className="shrink-0 font-semibold tabular-nums text-gray-900">
                      {formatAmountCents(
                        String(extra.scope) === 'per_booking' ? extra.amount : extra.amount * Math.max(1, peopleTotal),
                        currency
                      )}
                    </span>
                  </p>
                ))}
                {discount > 0 && <p className="flex justify-between gap-3">Descuento <span>−{formatAmountCents(discount, currency)}</span></p>}
                {hideVendorSelect && computedPricing && computedPricing.extrasTotalAmount > 0 ? (
                  <p className="flex items-center justify-between gap-3 border-t border-gray-200 pt-2">
                    <span className="text-gray-500">Extras totales</span>
                    <span className="font-semibold tabular-nums text-gray-900">
                      {formatAmountCents(computedPricing.extrasTotalAmount, currency)}
                    </span>
                  </p>
                ) : null}
                <p className="flex items-baseline justify-between gap-3 border-t border-gray-200 pt-2.5">
                  <span className="text-sm font-bold text-gray-900">Total</span>
                  <span className="admin-metric text-[22px] font-black tabular-nums tracking-[-0.02em] text-gray-900">
                    {peopleTotal > 0 ? amountLabel : '—'}
                  </span>
                </p>
              </div>
            </div>

            <div className="divide-y divide-gray-100 rounded-2xl border border-gray-100">
              <div className="px-4 py-2.5">
                <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Cliente</p>
                <p className="mt-0.5 text-sm font-semibold text-gray-900">
                  {`${form.customerFirstName} ${form.customerLastName}`.trim() || '—'}
                </p>
                <p className="text-xs text-gray-500">{whatsappOnly ? 'Solo WhatsApp' : form.customerEmail || '—'}</p>
                {hideVendorSelect && <p className="text-xs text-gray-500">
                  {form.customerPhone ? `WhatsApp ${form.customerPhone}` : 'Sin teléfono'}
                  {' · '}
                  Nacimiento: {form.customerBirthDate || '—'}
                </p>}
              </div>
              {hideVendorSelect && form.customerComments.trim() ? (
                <div className="px-4 py-2.5">
                  <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Comentarios</p>
                  <p className="mt-0.5 whitespace-pre-line text-sm text-gray-600">{form.customerComments}</p>
                </div>
              ) : null}
              <div className="px-4 py-2.5">
                <p className="admin-eyebrow text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Comprobantes</p>
                {attachments.length > 0 ? (
                  <ul className="mt-0.5 space-y-0.5 text-sm text-gray-600">
                     {attachments.map((attachment, index) => (
                       <li key={`${attachment.name}-${index}`} className="truncate">
                        {attachment.name}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-0.5 text-xs text-gray-500">Sin archivos adjuntos.</p>
                )}
              </div>
            </div>
             {!hideVendorSelect && <Button form="manual-reservation-form" type="submit" disabled={submitting || noDepartures} className="admin-create-reservation w-full">{submitting ? <><Loader2 className="h-4 w-4 animate-spin" />Guardando reserva</> : 'Crear reserva'}</Button>}
          </CardContent>
        </Card>
        </aside>
      </div>

      <Dialog open={seatDialogOpen} onOpenChange={(open) => setSeatDialogOpen(open)}>
        <DialogContent className="w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] gap-0 overflow-hidden p-0 sm:max-w-4xl md:w-full md:max-w-5xl">
          <div className="flex max-h-[85vh] flex-col">
            <div className="border-b border-gray-200 px-6 py-4">
              <DialogHeader className="gap-1">
                <DialogTitle>Selección de butacas</DialogTitle>
                <div className="text-sm text-gray-500">
                  Seleccioná <span className="font-semibold text-gray-900">{peopleTotal}</span> butaca{peopleTotal === 1 ? '' : 's'} · Elegidas:{' '}
                  <span className="font-semibold text-gray-900">{selectedSeatIds.length}</span> / {peopleTotal}
                </div>
              </DialogHeader>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5">
              {seatLoading ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-sm text-gray-600">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Cargando mapa…
                  </div>
                  <div className="animate-pulse space-y-3">
                    <div className="h-4 w-40 rounded bg-gray-200" />
                    <div className="h-[320px] w-full rounded-3xl bg-gray-100" />
                    <div className="h-4 w-56 rounded bg-gray-200" />
                  </div>
                </div>
              ) : seatData ? (
                <SeatMap
                  template={seatData.template}
                  seats={seatData.seats}
                  selectedSeatIds={selectedSeatIds}
                  maxSelectable={peopleTotal}
                  onChangeSelected={setSelectedSeatIds}
                />
              ) : (
                <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">
                  No hay mapa de butacas disponible para esta salida.
                </div>
              )}
            </div>

            <div className="border-t border-gray-200 bg-white px-6 py-4">
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                <Button type="button" variant="outline" onClick={() => setSeatDialogOpen(false)}>
                  Cerrar
                </Button>
                <Button type="button" disabled={selectedSeatIds.length !== peopleTotal} onClick={() => setSeatDialogOpen(false)}>
                  Confirmar
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
