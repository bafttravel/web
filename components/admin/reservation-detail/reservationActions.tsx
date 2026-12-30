'use client';
import { attachReservationFile } from '@/lib/reservas/attachment-client';
import { resolveAdminMovementDate } from '@/lib/admin/dates';
import { commissionPaymentMethod, recordedPaymentCollector, reservationFinancials, type BusinessReservation } from '@/lib/operations/calculations';
import { addonChoice, addonEditSource, addonRatesRevision, selectedAddonRates } from '@/lib/operations/addon-rates';
import { proposeAddonChange } from '@/lib/operations/addon-change';
import { manualGlobalAddon } from '@/lib/operations/global-addons';
import { providerRatesRevision } from '@/lib/operations/reservation-provider';
import { EMPTY_RESERVATION_OPERATIONS, type PaymentRecord } from '@/lib/operations/types';
import { serviceCatalog } from '../ReservationAddonServices';
import { addonChoiceSchema } from '@/lib/operations/schemas';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import type { Reservation } from '@/components/landing-reserva/types';
import { toast } from 'sonner';
import { reservationBusinessStatus, reservationServiceExecuted } from '@/lib/reservas/business-status';
import { reservationExtraLineAmount, reservationExtraUnitAmount } from '@/lib/reservas/extra-pricing';
import { reservationProviderRateSchema } from '@/lib/operations/schemas';
import { operationsFetch } from '@/lib/operations/client';
import { invalidateAdminData } from '@/lib/admin/session-cache';
import type { SellerCorrectionConfirmation } from '@/lib/operations/seller-correction';
import {
  customerDraftFrom,
  operationDraftFrom,
  argentinaToday,
  movementDateInput,
  movementOf,
  canCorrectMovement,
  moneyToCents,
  passengerDraftShape,
} from './model';
import { useReservationDetail } from './useReservationDetail';

type DetailState = ReturnType<typeof useReservationDetail>;
export type LoadedReservation = DetailState & {
  reserva: NonNullable<DetailState['reserva']>;
  finance: NonNullable<DetailState['finance']>;
  user: { getIdToken: () => Promise<string> };
  request: typeof operationsFetch;
};
export type ReservationController = LoadedReservation & ReturnType<typeof reservationActions>;

export function reservationActions(state: LoadedReservation) {
  const {
    user,
    request,
    navigate,
    editing,
    setEditing,
    setDiscard,
    setDrawer,
    stale,
    lock,
    revision,
    reserva,
    setReserva,
    status,
    setStatus,
    statusNote,
    setStatusNote,
    setEditingDate,
    setUploading,
    setRemovingIds,
    setPaymentsLoading,
    operationDraft,
    setOperationDraft,
    setSellerReview,
    setSavingChanges,
    vendorId,
    setVendorId,
    referralReady,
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
    saveGlobal,
    setShowAddonForm,
    editingAddonIndex,
    setEditingAddonIndex,
    addonScope,
    setAddonScope,
    pendingAddonRemoval,
    setPendingAddonRemoval,
    setAddonPickedKey,
    addonPickedKey,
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
  } = state;
  const currentBusinessStatus = reservationBusinessStatus(reserva, finance);
  const serviceExecuted = reservationServiceExecuted(reserva);
  const manual = reserva.createdByAdmin === true || reserva.paymentMethod === 'admin';

  const authed = async () => {
    if (!user) {
      toast.error('Sesión expirada');
      return null;
    }
    return user.getIdToken();
  };

  const customerPassengers = customerPassengersDraft
    .map(passengerDraftShape)
    .filter((passenger) => Object.values(passenger).some((value) => value !== undefined && value !== ''));
  const originalPassengers = (reserva.passengerDetails ?? [])
    .map((passenger) => passengerDraftShape(passenger as unknown as Record<string, unknown>))
    .filter((passenger) => Object.values(passenger).some((value) => value !== undefined && value !== ''));
  const customerDirty =
    showCustomerEditor &&
    (JSON.stringify(customerDraft) !== JSON.stringify(customerDraftFrom(reserva)) ||
      JSON.stringify(customerPassengers) !== JSON.stringify(originalPassengers));
  const statusDirty = status !== null;
  const savedOperations = operationDraftFrom(reserva);
  const { providerRate, providerId, providerName, ...operationFields } = operationDraft;
  const operationFieldsDirty = (Object.keys(operationFields) as Array<keyof typeof operationFields>).some(
    (key) => key !== 'serviceExecuted' && operationFields[key] !== savedOperations[key]
  );
  const sellerChanged = operationFields.sellerHotelId !== savedOperations.sellerHotelId;
  const operationDirty = operationFieldsDirty || !!providerId || !!providerRate;
  const referralCodeDraft = manualCode.trim() || pickedCode.trim();
  const referralDirty =
    referralReady &&
    (vendorId !== String(reserva.referredBy?.vendorId ?? '') || referralCodeDraft !== String(reserva.referredBy?.code ?? ''));
  const currentExtras = Array.isArray(reserva.selectedExtras) ? (reserva.selectedExtras as Array<Record<string, unknown>>) : [];
  const editedExtra = editingAddonIndex === null ? null : (currentExtras[editingAddonIndex] ?? null);
  const originalUnit = editedExtra && reservationExtraUnitAmount(editedExtra, reserva.people);
  // Some historical per-person subtotals do not divide into whole cents.
  const keepOriginalPrice = editedExtra && addonScope === editedExtra.scope && originalUnit != null &&
    moneyToCents(addonPrice) === Math.round(originalUnit);
  const editedAddonAmount = keepOriginalPrice ? Math.round(reservationExtraLineAmount(editedExtra, reserva.people))
    : moneyToCents(addonPrice) * (addonScope === 'per_person' ? Math.max(1, reserva.people || 1) : 1);
  const selectedRate = reserva.operations?.addonProviders?.find(t => t.index === editingAddonIndex);
  const { choice, directory, serviceInfo } = state;
  const choiceDirty = JSON.stringify(choice) !== JSON.stringify(addonChoice(selectedRate));
  const addonEditDirty = Boolean(
    showAddonForm &&
    editedExtra &&
    (choiceDirty || addonTitle.trim() !== String(editedExtra.label ?? '').trim() ||
      editedAddonAmount !== Math.round(reservationExtraLineAmount(editedExtra, reserva.people)) ||
      addonScope !== (String(editedExtra.scope ?? 'per_booking') === 'per_person' ? 'per_person' : 'per_booking'))
  );
  const addonAddDirty = Boolean(showAddonForm && editingAddonIndex === null && (addonTitle.trim() || addonPrice.trim()));
  const addonDirty = Boolean(pendingAddonRemoval || addonEditDirty || addonAddDirty);
  const sale = reserva as unknown as BusinessReservation;
  const records = state.payments.map(p => ({ ...p, reservationId: reserva.id })) as PaymentRecord[];
  const ledger = serviceInfo?.ledger ?? [];
  const savedFinance = reservationFinancials(sale, records, ledger);
  const movementAmount = moneyToCents(form.amount);
  const previewRecords = showMovementForm && movementAmount > 0
    ? [...records.filter(p => p.id !== editingMovementId), { id: 'preview', reservationId: reserva.id, method: form.method,
        movementType: form.movementType, status: form.movementType === 'payment' ? 'paid' : 'recorded', amount: movementAmount, currency: reserva.currency }]
    : records;
  const packageId = reserva.packageId || reserva.experienceId;
  const serviceIndex = pendingAddonRemoval?.index ?? editingAddonIndex ?? currentExtras.length;
  const editedService = editingAddonIndex === null ? undefined : sale.selectedExtras?.[editingAddonIndex];
  const serviceSource = editedService ? addonEditSource(editedService, directory.excursions.get(packageId)?.addonProviders, selectedRate)
    : addonPickedKey || 'manualService';
  const expectedRates = providerRatesRevision(reserva.operations);
  const previewServices = () => {
    const catalog = serviceCatalog(serviceInfo);
    if (addonDirty) {
      if (!pendingAddonRemoval && !directory.ready) return { error: 'Esperá a que se carguen los proveedores y las tarifas.' };
      if (!pendingAddonRemoval && choice && !addonChoiceSchema.safeParse(choice).success)
        return { error: 'Usá un porcentaje entre 0 y 100 con hasta dos decimales.' };
      const extras = [...(sale.selectedExtras ?? [])];
      if (pendingAddonRemoval) extras.splice(serviceIndex, 1);
      else extras[serviceIndex] = { ...editedExtra, label: addonTitle.trim(), amount: editedAddonAmount,
        unitAmount: keepOriginalPrice ? originalUnit : moneyToCents(addonPrice), scope: addonScope, source: serviceSource };
      try {
        if (addonAddDirty && saveGlobal) manualGlobalAddon({ title: addonTitle, price: moneyToCents(addonPrice) / 100,
          scope: addonScope, choice, catalogKey: addonPickedKey }, finance.currency);
        const { after, update } = proposeAddonChange(sale, {
          extras, index: serviceIndex, choice, removed: !!pendingAddonRemoval,
          ...(pendingAddonRemoval ? catalog : { parties: directory.parties, excursions: directory.excursions }),
        }, previewRecords, ledger);
        return { after, expectedAddonRates: addonRatesRevision(update.operations.addonProviders),
          choice: addonChoice(update.operations.addonProviders.find(t => t.index === serviceIndex)) };
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Revisá los datos del adicional.' };
      }
    }
    if (providerRate && providerId) {
      const main = { providerId, name: providerName || 'Nuevo proveedor', rule: providerRate.rule };
      const rates = selectedAddonRates(sale.selectedExtras, packageId, main, catalog.excursions.get(packageId)?.addonProviders,
        catalog.excursions, { parties: catalog.parties, previous: sale.operations?.addonProviders });
      const operations = { ...EMPTY_RESERVATION_OPERATIONS, version: 1 as const, sellerHotelName: '', pickupHotelName: '', commissions: null,
        ...sale.operations, providers: [main], costsComplete: providerRate.confirmZero, addonProviders: rates };
      return { after: reservationFinancials({ ...sale, operations }, previewRecords, ledger), expectedAddonRates: addonRatesRevision(rates) };
    }
    return {};
  };
  const servicePreview = previewServices();
  const movementPreview = previewRecords !== records
    ? servicePreview.after ?? reservationFinancials(sale, previewRecords, ledger) : null;
  const financialPreview = servicePreview.after ?? (currentExtras.length && movementPreview && movementPreview.netSale !== savedFinance.netSale
    ? movementPreview : null);
  const movementDirty = Boolean(
    editingMovementId || (showMovementForm && (form.amount.trim() || form.reference.trim() || form.message.trim()))
  );
  const dirtySections = [
    statusDirty && 'Estado',
    customerDirty && 'Cliente y pasajeros',
    operationDirty && 'Operación',
    referralDirty && 'Referido',
    addonDirty && 'Adicionales',
    movementDirty && 'Movimientos',
  ].filter(Boolean) as string[];
  const hasUnsavedChanges = dirtySections.length > 0;

  const patchReservation = async (token: string, body: Record<string, unknown>) => {
    const response = await fetch('/api/admin/reservas', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reservationId: reserva.id, ...body }),
    }).catch(async (error: unknown) => {
      if (body.addPaymentEvent || body.correctPaymentEvent) {
        await load(false);
        navigate('Pagos');
        throw new Error('Se perdió la conexión. Verificá los movimientos antes de volver a guardar.');
      }
      throw error;
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || 'No se pudieron guardar los cambios');
    invalidateAdminData();
    return result;
  };

  const cashRefundWithHotel =
    form.movementType === 'refund' && commissionPaymentMethod(form.method) === 'cash' && !!operationFields.sellerHotelId;

  const saveAllChanges = async (sellerCorrection?: SellerCorrectionConfirmation, servicesConfirmed = false) => {
    if (lock.current || stale || !hasUnsavedChanges) return;
    if (customerDirty) {
      if (
        (!manual && (!customerDraft.customerName.trim() || !customerDraft.customerEmail.trim())) ||
        (customerDraft.customerEmail.trim() && !/^\S+@\S+\.\S+$/.test(customerDraft.customerEmail.trim()))
      ) {
        toast.error('Revisá el nombre y el email del cliente');
        return;
      }
    }
    if (operationFieldsDirty && operationFields.sellerHotelId && !operationFields.commissionMethod) {
      toast.error('Elegí el medio de pago de comisión para el hotel vendedor');
      return;
    }
    if (operationFieldsDirty && operationFields.pickupType === 'hotel' && !operationFields.pickupHotelId) {
      toast.error('Elegí el hotel donde se retirará al pasajero');
      return;
    }
    if (providerId && !providerRate) {
      toast.error('Falta configurar la tarifa del proveedor para esta moneda.');
      return;
    }
    if (providerRate) {
      const rate = reservationProviderRateSchema.safeParse(providerRate);
      if (!rate.success) {
        toast.error(
          providerRate.rule.value === 0 && !providerRate.confirmZero
            ? 'Confirmá la comisión cero en la excursión'
            : 'Ingresá una comisión válida para BAFT'
        );
        return;
      }
    }
    if (addonDirty && pendingAddonRemoval && (addonEditDirty || addonAddDirty)) {
      toast.error('Confirmá una acción de adicional por vez');
      return;
    }
    if (addonEditDirty || addonAddDirty) {
      if (!addonTitle.trim()) {
        toast.error('Ingresá el título del adicional');
        return;
      }
      if (!moneyToCents(addonPrice)) {
        toast.error('Ingresá un precio válido para el adicional');
        return;
      }
      if (addonEditDirty && !editedExtra) {
        toast.error('El adicional cambió. Actualizá la venta e intentá otra vez.');
        return;
      }
    }
    if (movementDirty) {
      if (!moneyToCents(form.amount)) {
        toast.error('Ingresá un monto válido para el movimiento');
        return;
      }
      const movementDate = resolveAdminMovementDate(form.occurredAt);
      if ('error' in movementDate) {
        toast.error(movementDate.error);
        return;
      }
      if (editingMovementId && correctionReason.trim().length < 3) {
        toast.error('Indicá el motivo de la corrección (al menos 3 caracteres)');
        return;
      }
    }
    if (addonDirty && providerId) {
      toast.error('Guardá por separado el proveedor principal y los adicionales para revisar cada saldo.');
      return;
    }
    if (servicePreview.error) {
      toast.error(servicePreview.error);
      return;
    }
    if (financialPreview && !servicesConfirmed && !sellerCorrection) {
      state.setReviewServices(true);
      return;
    }
    const reviewedRate = providerRate && { ...providerRate, expectedAddonRates: servicePreview.expectedAddonRates };
    if (sellerChanged && !sellerCorrection) {
      setSellerReview({ reservationId: reserva.id, operations: operationFields, providerId, providerRate: reviewedRate });
      return;
    }

    lock.current = true;
    revision.current++;
    setPaymentsLoading(false);
    let committed = false;
    setSavingChanges(true);
    let operationSaved = false;
    try {
      const token = await authed();
      if (!token) return;
      if (operationDirty) {
        const result = await request<{ operations: NonNullable<Reservation['operations']> }>('/api/admin/reservation-operations', {
          method: 'PATCH',
          body: JSON.stringify({
            reservationId: reserva.id,
            operations: operationFieldsDirty ? operationFields : undefined,
            providerId,
            providerRate: reviewedRate,
            sellerCorrection,
          }),
        });
        setReserva((current) => (current ? { ...current, operations: result.operations } : current));
        setOperationDraft(operationDraftFrom({ ...reserva, operations: result.operations }));
        setSellerReview(null);
        operationSaved = true;
        committed = true;
      }

      if (status) {
        await patchReservation(token, { status, note: statusNote.trim() || undefined });
        setStatus(null);
        setStatusNote('');
        committed = true;
      }

      if (customerDirty) {
        await patchReservation(token, { updateCustomer: { ...customerDraft, passengerDetails: customerPassengers } });
        setShowCustomerEditor(false);
        committed = true;
      }

      if (pendingAddonRemoval) {
        await patchReservation(token, {
          removeAddonExtra: {
            expectedRates, expectedAddonRates: servicePreview.expectedAddonRates,
            index: pendingAddonRemoval.index,
            expectedLabel: pendingAddonRemoval.label,
            expectedAmount: pendingAddonRemoval.amount,
          },
        });
        setPendingAddonRemoval(null);
        committed = true;
      } else if (addonEditDirty && editedExtra && editingAddonIndex !== null) {
        await patchReservation(token, {
          updateAddonExtra: {
            expectedRates, expectedAddonRates: servicePreview.expectedAddonRates, choice: servicePreview.choice,
            index: editingAddonIndex,
            expectedLabel: String(editedExtra.label ?? ''),
            expectedAmount: Number(editedExtra.amount ?? 0),
            title: addonTitle.trim(),
            amount: editedAddonAmount,
            scope: addonScope,
          },
        });
        setShowAddonForm(false);
        setEditingAddonIndex(null);
        setAddonTitle('');
        setAddonPrice('');
        setAddonPickedKey('');
        setAddonScope('per_booking');
        committed = true;
      } else if (addonAddDirty) {
        await patchReservation(token, {
          addAddonExtra: { title: addonTitle.trim().slice(0, 120), price: moneyToCents(addonPrice) / 100, scope: addonScope,
            ...(saveGlobal && { saveGlobal: true }),
            expectedRates, expectedAddonRates: servicePreview.expectedAddonRates, choice: servicePreview.choice,
            ...(addonPickedKey && { catalogKey: addonPickedKey }) },
        });
        setShowAddonForm(false);
        setEditingAddonIndex(null);
        setAddonTitle('');
        setAddonPrice('');
        setAddonPickedKey('');
        setAddonScope('per_booking');
        committed = true;
      }

      if (movementDirty) {
        const movement = {
          movementType: form.movementType,
          amount: moneyToCents(form.amount),
          method: form.method,
          reference: form.reference.trim() || undefined,
          message: form.message.trim(),
          occurredOn: form.occurredAt,
          ...(cashRefundWithHotel && form.collectedBy ? { collectedBy: form.collectedBy } : {}),
        };
        await patchReservation(
          token,
          editingMovementId
            ? {
                correctPaymentEvent: { ...movement, paymentId: editingMovementId, reason: correctionReason.trim() },
              }
            : {
                addPaymentEvent: { ...movement, currency: reserva.currency },
              }
        );
        setForm({ movementType: 'payment', amount: '', method: 'transfer', reference: '', message: '', occurredAt: argentinaToday() });
        setEditingMovementId('');
        setCorrectionReason('');
        setShowMovementForm(false);
        committed = true;
      }

      if (referralDirty) {
        if (!vendorId && !referralCodeDraft && reserva.referredBy) {
          await patchReservation(token, { clearReferredBy: true });
        } else {
          await patchReservation(token, {
            ...(vendorId ? { vendorId } : {}),
            ...(referralCodeDraft ? { referralCode: referralCodeDraft } : {}),
          });
        }

        committed = true;
      }
      const updated = await load(false, true, true);
      if (!updated) {
        toast.warning('Cambios enviados. Actualizá para verificar la reserva.');
        return;
      }
      setVendorId(updated.referredBy?.vendorId ?? '');
      setPickedCode(updated.referredBy?.code ?? '');
      setManualCode('');
      setEditing(false);
      setShowCustomerEditor(false);
      setShowAddonForm(false);
      setShowMovementForm(false);
      setDrawer(false);
      toast.success('Todos los cambios quedaron guardados');
    } catch (error) {
      if (sellerCorrection && !operationSaved) throw error;

      if (committed) {
        await load(false);
        toast.warning('Se guardaron algunos cambios. Revisá los pendientes antes de continuar.');
      }
      toast.error(error instanceof Error ? error.message : 'No se pudieron guardar todos los cambios');
    } finally {
      lock.current = false;
      setSavingChanges(false);
    }
  };

  const openCustomerEditor = () => {
    setCustomerDraft(customerDraftFrom(reserva));
    setCustomerPassengersDraft(
      Array.from({ length: Math.max(reserva.passengerDetails?.length ?? 0, reserva.people - 1) }, (_, index) => ({
        ...reserva.passengerDetails?.[index],
      }))
    );
    setShowCustomerEditor(true);
  };

  const startEditMovement = (movement: ReservaPaymentEvent) => {
    if (!canCorrectMovement(movement)) return;
    setEditingMovementId(movement.id);
    setCorrectionReason('');
    setForm({
      movementType: movementOf(movement),
      amount: (Number(movement.amount ?? 0) / 100).toFixed(2),
      method: String(movement.method ?? 'transfer'),
      collectedBy: recordedPaymentCollector(reserva.operations?.sellerHotelId, movement),
      reference: String(movement.reference ?? ''),
      message: String(movement.message ?? ''),
      occurredAt: movementDateInput(movement.occurredAt ?? movement.createdAt),
    });
    setShowMovementForm(true);
  };

  const uploadFiles = async (files: File[]) => {
    if (!files?.length || lock.current) return;
    lock.current = true;
    setUploading(true);
    try {
      const token = await authed();
      if (!token) throw new Error('Iniciá sesión para adjuntar archivos');
      for (const file of files) {
        try {
          await attachReservationFile(`/api/admin/reservas/${encodeURIComponent(reserva.id)}/adjuntos`, token, file);
        } catch (error) {
          throw new Error(`${file.name}: ${error instanceof Error ? error.message : 'No se pudo adjuntar el archivo.'}`);
        }
      }
      toast.success(files.length === 1 ? 'Comprobante adjuntado' : 'Comprobantes adjuntados');
      await load(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudieron adjuntar los archivos.';
      toast.error(message);
      await load(false);
      throw new Error(message);
    } finally {
      lock.current = false;
      setUploading(false);
    }
  };

  const deleteAttachment = async (id: string) => {
    if (lock.current) return;
    lock.current = true;
    setRemovingIds((p) => [...p, id]);
    try {
      const token = await authed();
      if (!token) return;
      const result = await patchReservation(token, { removeAttachments: [{ id }] });
      if (result?.fileDeletionWarnings) toast.warning('Se quitó de la reserva, pero no se pudo borrar el archivo de R2.');
      else toast.success('Comprobante eliminado');
      await load(false);
    } catch {
      toast.error('No pudimos eliminar el comprobante');
    } finally {
      lock.current = false;
      setRemovingIds((p) => p.filter((x) => x !== id));
    }
  };

  const edit = () => {
    if (!editing) {
      setEditing(true);
      openCustomerEditor();
    }
  };
  const reset = () => {
    setOperationDraft(savedOperations);
    setVendorId(reserva.referredBy?.vendorId ?? '');
    setPickedCode(reserva.referredBy?.code ?? '');
    setManualCode('');
    setStatus(null);
    setStatusNote('');
    setEditing(false);
    setShowCustomerEditor(false);
    setEditingDate(false);
    setPendingAddonRemoval(null);
    setShowAddonForm(false);
    setEditingAddonIndex(null);
    setAddonPickedKey('');
    setShowMovementForm(false);
    setEditingMovementId('');
    setCorrectionReason('');
    setDrawer(false);
    setDiscard(false);
  };

  return {
    financialPreview,
    authed,
    patchReservation,
    edit,
    reset,
    saveAllChanges,
    startEditMovement,
    uploadFiles,
    deleteAttachment,
    savedOperations,
    savedFinance, servicePreview, serviceSource, serviceIndex, movementPreview,
    operationFields,
    operationDirty,
    providerRate,
    providerId,
    currentBusinessStatus,
    serviceExecuted,
    hasUnsavedChanges,
    dirtySections,
    statusDirty,
    addonDirty,
    addonEditDirty,
    addonAddDirty,
    movementDirty,
    cashRefundWithHotel,
    sellerChanged,
  };
}
