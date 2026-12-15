'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import type { ReservaPaymentEvent } from '@/lib/reservas';
import type { Reservation, ReservationAttachment } from '@/components/landing-reserva/types';

import { type Section } from './Workspace';

import type { ReservationCommunication } from '@/lib/admin/reservation-communication';

import { toast } from 'sonner';
import { fetchAdminVendorLinks, type AdminVendorLink } from '@/lib/admin-vendors-client';

import { getAllPaquetesAdmin } from '@/lib/paquetes';
import { getPackageAddonOptions } from '@/lib/packages/resolve-departure';

import { buildVentaStatuses } from '@/lib/sales/status';

import { reservationExtraUnitAmount } from '@/lib/reservas/extra-pricing';
import { computeVentaFinance } from '@/lib/sales/finance';
import { reservationBreakdown, reservationMoneyDetails } from '@/lib/sales/reservation-breakdown';

import { EMPTY_RESERVATION_OPERATIONS } from '@/lib/operations/types';
import type { ReservationOperationDraft } from '@/lib/operations/reservation-provider';

import type { SellerCorrectionRequest } from '@/lib/operations/seller-correction';

import { type PaymentFormState, type CustomerEditDraft, operationDraftFrom, toMs, argentinaToday } from './model';

export function useReservationDetail(id: string, user: { getIdToken: () => Promise<string> }) {
  const router = useRouter();
  const [section, navigate] = useState<Section>('Resumen');
  const [editing, setEditing] = useState(false);
  const [operationOpened, setOperationOpened] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [removeFile, setRemoveFile] = useState<ReservationAttachment | null>(null);
  const [summary, setSummary] = useState<ReservationCommunication | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [stale, setStale] = useState(false);
  const lock = useRef(false);
  const revision = useRef(0);
  const [reserva, setReserva] = useState<(Reservation & { legacyBaseUnitAmount?: number }) | null>(null);
  const [serviceDueAt, setServiceDueAt] = useState<number | null>(null);
  const [statusLink, setStatusLink] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<'cancelled' | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [editingDate, setEditingDate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [attachments, setAttachments] = useState<ReservationAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [removingIds, setRemovingIds] = useState<string[]>([]);
  const [payments, setPayments] = useState<ReservaPaymentEvent[]>([]);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [otherPurchases, setOtherPurchases] = useState<Reservation[]>([]);
  const [operationDraft, setOperationDraft] = useState<ReservationOperationDraft>({ ...EMPTY_RESERVATION_OPERATIONS });
  const [sellerReview, setSellerReview] = useState<SellerCorrectionRequest | null>(null);
  const [savingChanges, setSavingChanges] = useState(false);
  const [vendorId, setVendorId] = useState('');
  const [referralReady, setReferralReady] = useState(false);
  const [links, setLinks] = useState<AdminVendorLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [pickedCode, setPickedCode] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [showMovementForm, setShowMovementForm] = useState(false);
  const [editingMovementId, setEditingMovementId] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [form, setForm] = useState<PaymentFormState>({
    movementType: 'payment',
    amount: '',
    method: 'transfer',
    reference: '',
    message: '',
    occurredAt: argentinaToday(),
  });
  const [showAddonForm, setShowAddonForm] = useState(false);
  const [editingAddonIndex, setEditingAddonIndex] = useState<number | null>(null);
  const [addonScope, setAddonScope] = useState<'per_booking' | 'per_person'>('per_booking');
  const [addonDeleteTarget, setAddonDeleteTarget] = useState<{ index: number; label: string; amount: number } | null>(null);
  const [pendingAddonRemoval, setPendingAddonRemoval] = useState<{ index: number; label: string; amount: number } | null>(null);
  const [addonCatalog, setAddonCatalog] = useState<
    Array<{ key: string; packageTitle: string; addon: { id: string; title: string; price: number } }>
  >([]);
  const [loadingAddons, setLoadingAddons] = useState(false);
  const [addonPickedKey, setAddonPickedKey] = useState('');
  const [addonTitle, setAddonTitle] = useState('');
  const [addonPrice, setAddonPrice] = useState('');
  const [showCustomerEditor, setShowCustomerEditor] = useState(false);
  const [customerDraft, setCustomerDraft] = useState<CustomerEditDraft>({
    customerName: '',
    whatsappOnly: false,
    customerEmail: '',
    customerPhone: '',
    customerCountry: '',
    customerDocument: '',
    customerBirthDate: '',
    customerComments: '',
  });
  const [customerPassengersDraft, setCustomerPassengersDraft] = useState<Array<Record<string, unknown>>>([]);

  const load = useCallback(
    async (withSkeleton = false, syncStatus = false, syncOperations = false, background = false) => {
      const version = ++revision.current;
      if (!user) return;
      if (withSkeleton) setLoading(true);
      try {
        if (!background) setPaymentsLoading(true);
        const response = await fetch(`/api/admin/reservas/${encodeURIComponent(id)}?payments=1`, {
          headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          cache: 'no-store',
        });
        if (version !== revision.current) return;
        if (response.status === 404) {
          toast.error('Venta no encontrada');
          router.replace('/admin/ventas');
          return;
        }
        if (!response.ok) throw new Error('No se pudo cargar la venta');
        const {
          reservation: data,
          payments: movements,
          serviceDueAt: dueAt,
          statusLink: lookupUrl,
        } = (await response.json()) as {
          reservation: Reservation & { legacyBaseUnitAmount?: number };
          payments: ReservaPaymentEvent[];
          serviceDueAt: number | null;
          statusLink: string | null;
        };
        if (version !== revision.current) return;
        setStale(false);
        setReserva(data);
        if (withSkeleton) {
          setVendorId(data.referredBy?.vendorId ?? '');
          setPickedCode(data.referredBy?.code ?? '');
          setReferralReady(true);
        }
        setServiceDueAt(dueAt);
        setStatusLink(lookupUrl);
        if (syncStatus) setStatus(null);
        if (syncOperations) setOperationDraft(operationDraftFrom(data));
        setAttachments(data.attachments ?? []);
        setPayments(movements);
        return data;
      } catch {
        if (version !== revision.current) return;
        setStale(true);
        if (!background) toast.error('No pudimos cargar la venta');
      } finally {
        if (version === revision.current) {
          if (withSkeleton) setLoading(false);
          if (!background) setPaymentsLoading(false);
        }
      }
    },
    [id, router, user]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void load(true, true, true), 0);
    return () => clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (serviceDueAt === null || busy || savingChanges || uploading || paymentsLoading || removingIds.length) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() >= serviceDueAt) void load(false, false, false, true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [serviceDueAt, busy, savingChanges, uploading, paymentsLoading, removingIds.length, load]);

  // Catálogo de adicionales de esta + todas las excursiones (edición de la
  // venta: permite sumar un adicional creado para otro paquete).
  useEffect(() => {
    if (!showAddonForm || addonCatalog.length || editingAddonIndex !== null) return;
    let off = false;
    setLoadingAddons(true);
    getAllPaquetesAdmin()
      .then((all) => {
        if (off) return;
        const entries: Array<{ key: string; packageTitle: string; addon: { id: string; title: string; price: number } }> = [];
        const currentId = String(reserva?.packageId ?? reserva?.experienceId ?? '');
        for (const pkg of all) {
          if (!pkg) continue;
          const isCurrent = currentId && pkg.id === currentId;
          const options = getPackageAddonOptions(pkg);
          for (const option of options) {
            entries.push({
              key: `${isCurrent ? 'pkg' : 'catalog'}:${pkg.id}:${option.id}`,
              packageTitle: isCurrent ? 'Esta excursión' : String(pkg.titulo ?? 'Sin título'),
              addon: { id: option.id, title: option.title, price: option.price },
            });
          }
        }
        entries.sort((a, b) => a.addon.title.localeCompare(b.addon.title, 'es'));
        setAddonCatalog(entries);
      })
      .catch(() => {
        if (!off) setAddonCatalog([]);
      })
      .finally(() => {
        if (!off) setLoadingAddons(false);
      });
    return () => {
      off = true;
    };
  }, [reserva?.experienceId, reserva?.packageId, showAddonForm, editingAddonIndex, addonCatalog.length]);

  useEffect(() => {
    if (section === 'Operación' && editing) setOperationOpened(true);
  }, [section, editing]);

  useEffect(() => {
    let off = false;
    if (!editing || !vendorId) {
      setLinks([]);
      setLinksLoading(false);
      return;
    }
    setLinksLoading(true);
    fetchAdminVendorLinks(vendorId)
      .then((l) => {
        if (!off) setLinks(l);
      })
      .catch((e) => {
        if (!off) {
          setLinks([]);
          toast.error(e?.message || 'No pudimos cargar los códigos del vendedor');
        }
      })
      .finally(() => {
        if (!off) setLinksLoading(false);
      });
    return () => {
      off = true;
    };
  }, [editing, vendorId]);

  useEffect(() => {
    let off = false;
    (async () => {
      setOtherPurchases([]);
      if (!reserva?.customerEmail || !user) return;
      try {
        const token = await user.getIdToken();
        const res = await fetch(`/api/admin/reservas/history?email=${encodeURIComponent(reserva.customerEmail)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const payload = await res.json();
        if (!off) setOtherPurchases((payload.reservations ?? []).filter((r: Reservation) => r.id !== reserva.id).slice(0, 4));
      } catch {
        /* noop */
      }
    })();
    return () => {
      off = true;
    };
  }, [reserva?.customerEmail, reserva?.id, user]);

  const venta = useMemo(() => (reserva ? buildVentaStatuses(reserva) : null), [reserva]);
  const finance = useMemo(
    () => (reserva ? computeVentaFinance(reserva as Reservation & Record<string, unknown>, payments) : null),
    [reserva, payments]
  );
  const moneyDetails = useMemo(
    () => (reserva && finance ? reservationMoneyDetails(reservationBreakdown(reserva, finance)) : null),
    [reserva, finance]
  );

  const paymentRows = useMemo(
    () => payments.slice().sort((a, b) => toMs(b.occurredAt ?? b.createdAt) - toMs(a.occurredAt ?? a.createdAt)),
    [payments]
  );

  const linksForPackage = useMemo(() => {
    const pid = String(reserva?.packageId ?? reserva?.experienceId ?? '').trim();
    if (!pid) return links;
    return links.filter((l) => {
      const lp = String(l.packageId ?? l.experienceId ?? '').trim();
      return !lp || lp === pid;
    });
  }, [links, reserva?.experienceId, reserva?.packageId]);

  const availableAddons = useMemo(() => {
    const existingLabels = new Set(
      ((reserva?.selectedExtras ?? []) as Array<{ label?: string }>).map((x) =>
        String(x?.label ?? '')
          .trim()
          .toLowerCase()
      )
    );
    return addonCatalog.filter((entry) => !existingLabels.has(entry.addon.title.trim().toLowerCase()));
  }, [addonCatalog, reserva?.selectedExtras]);

  useEffect(() => {
    if (!addonPickedKey) return;
    const picked = addonCatalog.find((entry) => entry.key === addonPickedKey);
    if (picked) {
      setAddonTitle(picked.addon.title);
      setAddonPrice(String(picked.addon.price));
    }
  }, [addonCatalog, addonPickedKey]);

  const openAddonEditor = (index: number, extra: Record<string, unknown>) => {
    const scope = String(extra.scope ?? 'per_booking') === 'per_person' ? 'per_person' : 'per_booking';
    const unitAmount = reservationExtraUnitAmount(extra, reserva?.people ?? 1);
    setEditingAddonIndex(index);
    setAddonScope(scope);
    setAddonTitle(String(extra.label ?? ''));
    setAddonPrice((unitAmount / 100).toFixed(2));
    setAddonPickedKey('');
    setShowAddonForm(true);
  };

  return {
    section,
    navigate,
    editing,
    setEditing,
    operationOpened,
    discard,
    setDiscard,
    removeFile,
    setRemoveFile,
    summary,
    setSummary,
    drawer,
    setDrawer,
    stale,
    lock,
    revision,
    reserva,
    setReserva,
    serviceDueAt,
    statusLink,
    loading,
    status,
    setStatus,
    statusNote,
    setStatusNote,
    editingDate,
    setEditingDate,
    busy,
    setBusy,
    confirmCancel,
    setConfirmCancel,
    attachments,
    uploading,
    setUploading,
    removingIds,
    setRemovingIds,
    payments,
    paymentsLoading,
    setPaymentsLoading,
    otherPurchases,
    operationDraft,
    setOperationDraft,
    sellerReview,
    setSellerReview,
    savingChanges,
    setSavingChanges,
    vendorId,
    setVendorId,
    referralReady,
    linksLoading,
    pickedCode,
    setPickedCode,
    manualCode,
    setManualCode,
    showMovementForm,
    setShowMovementForm,
    editingMovementId,
    setEditingMovementId,
    correctionReason,
    setCorrectionReason,
    form,
    setForm,
    showAddonForm,
    setShowAddonForm,
    editingAddonIndex,
    setEditingAddonIndex,
    addonScope,
    setAddonScope,
    addonDeleteTarget,
    setAddonDeleteTarget,
    pendingAddonRemoval,
    setPendingAddonRemoval,
    loadingAddons,
    addonPickedKey,
    setAddonPickedKey,
    addonTitle,
    setAddonTitle,
    addonPrice,
    setAddonPrice,
    showCustomerEditor,
    setShowCustomerEditor,
    customerDraft,
    setCustomerDraft,
    customerPassengersDraft,
    setCustomerPassengersDraft,
    load,
    venta,
    finance,
    moneyDetails,
    paymentRows,
    linksForPackage,
    availableAddons,
    openAddonEditor,
  };
}
