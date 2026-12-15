'use client';
import ReservationItineraryEditor from '@/components/admin/ReservationItineraryEditor';
import { adminCreationTime } from '@/lib/admin/dates';
import ReservationOperationsPanel from '@/components/admin/ReservationOperationsPanel';
import SellerCorrectionDialog from '@/components/admin/SellerCorrectionDialog';
import ReservationCommunicationPanel from '@/components/admin/ReservationCommunicationPanel';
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
import { BriefcaseBusiness, ExternalLink } from 'lucide-react';
import { Drawer, Panel, ReservationWorkspace } from './Workspace';
import { AuditTrail, OperationDetails, ReservationActivity } from './Details';
import { toast } from 'sonner';
import { operationsFetch } from '@/lib/operations/client';
import { movementLabels, methodLabel, movementOf } from './model';
import { useReservationDetail } from './useReservationDetail';
import { PassengerDetails } from './PassengerDetails';
import { PaymentLedger, PaymentEditor } from './PaymentLedger';
import { DocumentsManager } from './DocumentsManager';
import { reservationActions } from './reservationActions';
import { ReservationOverview } from './ReservationOverview';
import { ReservationSidebar } from './ReservationSidebar';
export default function ReservationDetail({
  id,
  user,
  request = operationsFetch,
}: {
  id: string;
  user: { getIdToken: () => Promise<string> };
  request?: typeof operationsFetch;
}) {
  const state = useReservationDetail(id, user);
  const { loading, reserva, finance, load } = state;
  if (loading) {
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-4">
        <div className="h-4 w-24 animate-pulse rounded bg-slate-200" />
        <div className="h-8 w-2/3 animate-pulse rounded-lg bg-slate-200" />
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="h-56 animate-pulse rounded-2xl bg-white ring-1 ring-black/5 lg:col-span-2" />
          <div className="h-56 animate-pulse rounded-2xl bg-white ring-1 ring-black/5" />
        </div>
        <div className="h-48 animate-pulse rounded-2xl bg-white ring-1 ring-black/5" />
      </div>
    );
  }

  if (!reserva || !finance)
    return (
      <div role="alert">
        No se pudo cargar la reserva. <button onClick={() => void load(true, true, true)}>Reintentar</button>
      </div>
    );

  const loaded = { ...state, user, request, reserva, finance };
  const controller = { ...loaded, ...reservationActions(loaded) };
  const {
    section,
    navigate,
    editing,
    setEditing,
    operationOpened,
    discard,
    setDiscard,
    removeFile,
    setRemoveFile,
    setSummary,
    drawer,
    setDrawer,
    stale,
    statusLink,
    status,
    setStatus,
    setStatusNote,
    editingDate,
    setEditingDate,
    busy,
    confirmCancel,
    setConfirmCancel,
    attachments,
    uploading,
    removingIds,
    payments,
    paymentsLoading,
    otherPurchases,
    operationDraft,
    setOperationDraft,
    sellerReview,
    setSellerReview,
    savingChanges,
    showMovementForm,
    setShowMovementForm,
    editingMovementId,
    setEditingMovementId,
    correctionReason,
    setCorrectionReason,
    form,
    setForm,
    setShowAddonForm,
    setEditingAddonIndex,
    addonDeleteTarget,
    setAddonDeleteTarget,
    setPendingAddonRemoval,
    setAddonPickedKey,
    setAddonTitle,
    setAddonPrice,
    showCustomerEditor,
    setShowCustomerEditor,
    customerDraft,
    setCustomerDraft,
    customerPassengersDraft,
    setCustomerPassengersDraft,
    venta,
    moneyDetails,
    paymentRows,
    authed,
    patchReservation,
    edit,
    reset,
    saveAllChanges,
    startEditMovement,
    uploadFiles,
    deleteAttachment,
    savedOperations,
    hasUnsavedChanges,
    movementDirty,
    cashRefundWithHotel,
    sellerChanged,
  } = controller;
  const method =
    finance.accreditedPaymentMethods.map(methodLabel).join(' · ') || methodLabel(venta?.paymentMethodLabel ?? reserva.paymentMethod);
  const operationsProps = {
    reservation: reserva,
    payments,
    paymentMethods: finance.accreditedPaymentMethods,
    statusLink,
    moneyDetails,
    value: operationDraft,
    onChange: setOperationDraft,
    onCancel: () => setOperationDraft(savedOperations),
    disabled: savingChanges,
  };
  const documents = (
    <DocumentsManager {...{ reserva, user, section, navigate, attachments, uploading, uploadFiles, removingIds, setRemoveFile }} />
  );
  const access = (mode: 'Resumen' | 'Operación' | 'Documentos') => <ReservationOperationsPanel {...operationsProps} mode={mode} />;
  const side = <ReservationSidebar controller={controller} access={access} documents={documents} method={method} />;
  return (
    <>
      {stale && (
        <div role="alert" className="admin-access-notice">
          Información sin actualizar. Revisá los movimientos antes de continuar.
          <button onClick={() => void load(false)}>Actualizar reserva</button>
        </div>
      )}
      <ReservationWorkspace
        reservation={reserva}
        finance={finance}
        section={section}
        navigate={navigate}
        side={side}
        editing={editing}
        edit={edit}
        cancel={() => (hasUnsavedChanges ? setDiscard(true) : reset())}
        save={() => void saveAllChanges()}
        dirty={hasUnsavedChanges}
        busy={busy || savingChanges || uploading || !!removingIds.length || stale}
      >
        {section === 'Resumen' && <ReservationOverview controller={controller} />}
        {section === 'Pasajeros' && (
          <PassengerDetails
            {...{
              reserva,
              otherPurchases,
              showCustomerEditor,
              customerDraft,
              setCustomerDraft,
              customerPassengersDraft,
              setCustomerPassengersDraft,
              savingChanges,
            }}
          />
        )}
        <div hidden={section !== 'Operación'} className="rd-operations">
          {editing && operationOpened ? (
            <Panel icon={BriefcaseBusiness} title="Operación y retiro">
              <ReservationOperationsPanel
                {...operationsProps}
                mode="edit"
                getProviderToken={request !== operationsFetch ? user.getIdToken : undefined}
              />
            </Panel>
          ) : (
            <OperationDetails r={reserva} method={method} />
          )}
        </div>
        {section === 'Operación' && (
          <Panel icon={ExternalLink} title="Accesos de la reserva" hint="Documentación y comunicación con el cliente.">
            {access('Operación')}
          </Panel>
        )}
        {section === 'Pagos' && (
          <PaymentLedger
            {...{
              reserva,
              finance,
              moneyDetails,
              savingChanges,
              stale,
              paymentsLoading,
              paymentRows,
              edit,
              showMovementForm,
              setShowMovementForm,
              setDrawer,
              setForm,
              startEditMovement,
            }}
          />
        )}
        {section === 'Documentos' && documents}
        <div id="rd-mail-history" className="rd-card rd-comms" hidden={section !== 'Comunicaciones'}>
          <ReservationCommunicationPanel
            request={request}
            reservationId={reserva.id}
            onSummary={setSummary}
            sourceUpdatedAt={adminCreationTime(reserva.updatedAt)}
            disabled={busy || savingChanges}
          />
        </div>
        {section === 'Historial' && (
          <ReservationActivity
            r={reserva}
            rows={paymentRows}
            describe={(p) =>
              [movementLabels[movementOf(p)], methodLabel(p.method), p.status === 'voided' ? 'Anulado' : ''].filter(Boolean).join(' · ')
            }
          />
        )}
        <div hidden={section !== 'Historial'}>
          <AuditTrail key={adminCreationTime(reserva.updatedAt)} id={reserva.id} request={request} />
        </div>
      </ReservationWorkspace>
      {editingDate && (
        <Drawer title="Fecha y pasajeros" close={() => { if (!controller.lock.current) setEditingDate(false); }}>
            <ReservationItineraryEditor
              reservation={reserva}
              onClose={() => setEditingDate(false)}
              submit={async (body) => {
                if (controller.lock.current) throw new Error('Ya hay una actualización en curso.');
                controller.lock.current = true;
                try {
                  const token = await authed();
                  if (!token) throw new Error('Sesión expirada');
                  const result = await patchReservation(token, body);
                  if (!(body.itinerary as { preview?: boolean }).preview) {
                    const updated = await load(false, true, true);
                    setEditingDate(false);
                    setShowCustomerEditor(false);
                    setEditing(false);
                    if (updated) toast.success('Viaje actualizado');
                    else toast.warning('El viaje se guardó. Actualizá para ver los datos confirmados.');
                  }
                  return result.itinerary;
                } finally {
                  controller.lock.current = false;
                }
              }}
            />
        </Drawer>
      )}

      {drawer && showMovementForm && (
        <PaymentEditor
          {...{
            reserva,
            editingMovementId,
            savingChanges,
            form,
            setForm,
            correctionReason,
            setCorrectionReason,
            cashRefundWithHotel,
            sellerChanged,
            setEditingMovementId,
            setShowMovementForm,
            setDrawer,
            movementDirty,
          }}
        />
      )}
      {sellerReview && (
        <SellerCorrectionDialog
          draft={sellerReview}
          onClose={() => setSellerReview(null)}
          onConfirm={saveAllChanges}
          saving={savingChanges}
        />
      )}

      <AlertDialog open={discard} onOpenChange={setDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Descartar los cambios?</AlertDialogTitle>
            <AlertDialogDescription>Se restaurarán los valores guardados.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Volver</AlertDialogCancel>
            <AlertDialogAction onClick={reset}>Descartar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={!!removeFile}
        onOpenChange={(open) => {
          if (!open) setRemoveFile(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar comprobante?</AlertDialogTitle>
            <AlertDialogDescription>Se quitará {removeFile?.name} de esta reserva.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Volver</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (removeFile) void deleteAttachment(removeFile.id);
              }}
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent className="rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cancelar la venta?</AlertDialogTitle>
            <AlertDialogDescription>Se marca como cancelada y queda en el historial.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Volver</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 hover:bg-rose-700"
              onClick={(event) => {
                event.preventDefault();
                setConfirmCancel(false);
                edit();
                setStatus('cancelled');
                setStatusNote('Cancelada desde el panel');
              }}
            >
              Cancelar venta
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={!!addonDeleteTarget}
        onOpenChange={(open) => {
          if (!open && !savingChanges) setAddonDeleteTarget(null);
        }}
      >
        <AlertDialogContent className="rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>¿Quitar este adicional?</AlertDialogTitle>
            <AlertDialogDescription>
              Se quitará “{addonDeleteTarget?.label}” de la venta y el total se recalculará. La acción quedará registrada en el
              historial.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={savingChanges}>Volver</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 hover:bg-rose-700"
              disabled={savingChanges}
              onClick={(event) => {
                event.preventDefault();
                if (addonDeleteTarget) {
                  setPendingAddonRemoval(addonDeleteTarget);
                  setAddonDeleteTarget(null);
                  setShowAddonForm(false);
                  setEditingAddonIndex(null);
                  setAddonTitle('');
                  setAddonPrice('');
                  setAddonPickedKey('');
                  toast.info('La baja quedó pendiente; confirmala con Guardar cambios');
                }
              }}
            >
              Marcar para quitar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
