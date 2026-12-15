'use client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import AdminCatalogSelect from '@/components/admin/AdminCatalogSelect';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Check, CircleCheck, FileText, Info, Receipt, Tag, Zap } from 'lucide-react';
import { Note, Panel } from './Workspace';
import { CommunicationTimeline, Contact } from './Details';
import { toast } from 'sonner';
import VendorCombobox from '@/components/admin/VendorCombobox';
import ReservationStatusBadge from '@/components/admin/ReservationStatusBadge';
import { formatSaleAmount as formatAmount } from '@/lib/utils/currency';
import { formatDateTime, movementLabels, methodLabel, movementOf } from './model';
import type { ReservationController } from './reservationActions';
export function ReservationSidebar({
  controller,
  access,
  documents,
  method,
}: {
  controller: ReservationController;
  access: (mode: 'Resumen' | 'Operación' | 'Documentos') => React.ReactNode;
  documents: React.ReactNode;
  method: string;
}) {
  const {
    section,
    navigate,
    editing,
    summary,
    lock,
    reserva,
    serviceDueAt,
    status,
    statusNote,
    setStatusNote,
    busy,
    setBusy,
    setConfirmCancel,
    attachments,
    savingChanges,
    vendorId,
    setVendorId,
    linksLoading,
    pickedCode,
    setPickedCode,
    manualCode,
    setManualCode,
    form,
    load,
    venta,
    finance,
    paymentRows,
    linksForPackage,
    authed,
    patchReservation,
    savedOperations,
    operationFields,
    providerRate,
    providerId,
    currentBusinessStatus,
    serviceExecuted,
    hasUnsavedChanges,
    dirtySections,
    statusDirty,
  } = controller;
  const communication = (
    <CommunicationTimeline
      id={reserva.id}
      mode={section === 'Historial' || section === 'Comunicaciones' ? section : 'Resumen'}
      data={summary}
      open={() => navigate('Comunicaciones')}
    />
  );
  const service = (
    <>
      {serviceExecuted && (
        <div className="flex flex-wrap items-center gap-2">
          <span>Servicio</span>
          <ReservationStatusBadge status="realized" />
          {reserva.serviceExecutedAt && <span className="text-xs text-slate-500">{formatDateTime(reserva.serviceExecutedAt)}</span>}
        </div>
      )}
      {!serviceExecuted && reserva.status !== 'cancelled' && (
        <p className="text-xs text-slate-500">
          {serviceDueAt === null
            ? 'Servicio pendiente, sin marcado automático programado.'
            : `Servicio pendiente. Marcado automático a partir del ${formatDateTime(serviceDueAt)}.`}
        </p>
      )}
    </>
  );

  const latest = paymentRows.find((p) => movementOf(p) === 'payment' && p.status !== 'voided');
  const changes = [
    ...Object.entries(savedOperations).flatMap(([key, before]) => {
      const after = operationFields[key as keyof typeof operationFields];
      if (key === 'serviceExecuted' || before === after) return [];
      const names: Record<string, string> = {
        pickupTime: 'Horario de retiro',
        pickupAddress: 'Dirección',
        pickupType: 'Tipo de retiro',
        pickupHotelId: 'Hotel de retiro',
        channel: 'Canal',
        sellerHotelId: 'Quién realizó la venta',
        commissionMethod: 'Medio de comisión',
        notes: 'Notas',
        diet: 'Dieta',
        automaticEmails: 'Correos automáticos',
      };
      const display = (value: unknown) => (typeof value === 'boolean' ? (value ? 'Sí' : 'No') : String(value || '—'));
      return [{ label: names[key] || key, value: display(before) + ' → ' + display(after) }];
    }),
    ...(providerId || providerRate ? [{ label: 'Proveedor', value: 'Proveedor o tarifa modificados' }] : []),
    ...dirtySections
      .filter((s) => s !== 'Operación')
      .map((label) => ({
        label,
        value:
          label === 'Movimientos'
            ? movementLabels[form.movementType] + ' · ' + form.amount
            : label === 'Estado'
              ? 'Cancelación'
              : 'Cambios pendientes',
      })),
  ];
  const pending = editing && (
    <>
      <Panel
        icon={Info}
        title="Cambios sin guardar"
        hint={changes.length + (changes.length === 1 ? ' cambio pendiente.' : ' cambios pendientes.')}
      >
        {changes.map((c) => (
          <div className="rd-change" key={c.label}>
            <small>{c.label}</small>
            <div>{c.value}</div>
          </div>
        ))}
      </Panel>
      <Note title="Edición global">
        Podés cambiar de pestaña sin perder los cambios. Guardar confirma la modificación; Cancelar restaura los valores originales.
      </Note>
    </>
  );
  return (
    <>
      {pending}
      {section === 'Resumen' && !editing && (
        <>
          <Panel
            icon={CircleCheck}
            title="Estado de la reserva"
            hint="Se actualiza a partir de los cobros acreditados."
            action={<ReservationStatusBadge status={currentBusinessStatus} />}
          />
          {communication}
          <Panel icon={Zap} title="Accesos rápidos">
            {access('Resumen')}
          </Panel>
        </>
      )}
      {section === 'Pasajeros' && <Contact r={reserva} />}
      {section === 'Operación' && (
        <>
          <Panel icon={Tag} title="Vendedor referido" hint="Atribución de esta reserva.">
            {reserva.referredBy && ['pending', 'accrued', 'paid', 'cancelled'].includes(String(reserva.referredBy.payoutStatus)) && (
              <Badge variant="outline">
                {
                  { pending: 'Pendiente', accrued: 'Devengada', paid: 'Pagada', cancelled: 'Cancelada' }[
                    reserva.referredBy.payoutStatus
                  ]
                }
              </Badge>
            )}
            <div className="mt-3 rounded-xl bg-slate-50 p-3.5">
              {reserva.referredBy ? (
                <>
                  <p className="text-sm font-semibold text-slate-900">
                    {String(reserva.referredBy.vendorName ?? '').trim() || 'Vendedor referido'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Código:{' '}
                    <span className="font-mono font-medium text-slate-700">
                      {String(reserva.referredBy.code ?? '').trim() || 'Sin código asociado'}
                    </span>
                  </p>
                  {Number.isFinite(Number(reserva.referredBy.commissionAmount)) && (
                    <p className="mt-2 text-xs text-slate-600">
                      Comisión calculada:{' '}
                      <strong className="text-slate-900">
                        {formatAmount(
                          Number(reserva.referredBy.commissionAmount),
                          String(reserva.referredBy.commissionCurrency || reserva.currency)
                        )}
                      </strong>
                      {reserva.referredBy.commissionType === 'percent' && Number.isFinite(Number(reserva.referredBy.commissionValue))
                        ? ` · ${Number(reserva.referredBy.commissionValue)}%`
                        : ''}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-slate-700">BAFT · Venta directa</p>
                  <p className="mt-1 text-xs text-slate-500">Sin comisión de referido.</p>
                </>
              )}
            </div>

            {editing ? (
              <div className="mt-4 space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">Vendedor o agencia</span>
                  <VendorCombobox
                    value={vendorId}
                    includeId={reserva.referredBy?.vendorId}
                    disabled={savingChanges}
                    onChange={(id) => {
                      setVendorId(id);
                      setPickedCode('');
                      setManualCode('');
                    }}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">Código asociado</span>
                  <AdminCatalogSelect
                    label="Código asociado"
                    value={pickedCode}
                    onValueChange={(v) => {
                      setPickedCode(v);
                      setManualCode('');
                    }}
                    disabled={!vendorId || linksLoading || savingChanges}
                    options={[
                      { value: '', label: 'Sin código' },
                      ...(reserva.referredBy?.code && !linksForPackage.some((link) => link.code === reserva.referredBy?.code)
                        ? [{ value: reserva.referredBy.code, label: reserva.referredBy.code, detail: 'Código actual' }]
                        : []),
                      ...linksForPackage.map((link) => ({ value: link.code, label: link.code })),
                    ]}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">O ingresar código manual</span>
                  <Input
                    value={manualCode}
                    onChange={(e) => {
                      setManualCode(e.target.value);
                      if (e.target.value.trim()) setPickedCode('');
                    }}
                    placeholder="Escribí el código"
                    maxLength={60}
                    disabled={savingChanges}
                  />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-500">La atribución se guardará con el botón Guardar.</p>
                  {reserva.referredBy && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={savingChanges}
                      onClick={() => {
                        setVendorId('');
                        setPickedCode('');
                        setManualCode('');
                      }}
                    >
                      Quitar atribución
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="rd-row">
                  Vendedor o agencia<strong>{reserva.referredBy?.vendorName || (reserva.referredBy ? 'Sin nombre' : 'BAFT')}</strong>
                </div>
                <div className="rd-row">
                  Código asociado<strong>{reserva.referredBy?.code || 'Sin código'}</strong>
                </div>
                <div className="rd-row">
                  Código manual<strong>{manualCode || '—'}</strong>
                </div>
              </>
            )}
          </Panel>
          <Note title="Estado del servicio">{service}</Note>
        </>
      )}
      {section === 'Pagos' && (
        <>
          <Panel icon={Receipt} title="Detalle del pago">
            <div className="rd-row">
              Medio de pago<strong>{latest ? methodLabel(latest.method) : method}</strong>
            </div>
            <div className="rd-row">
              Fecha de cobro<strong>{latest ? formatDateTime(latest.occurredAt ?? latest.createdAt) : '—'}</strong>
            </div>
            <div className="rd-row">
              Registrado por<strong>{latest?.recordedBy || '—'}</strong>
            </div>
          </Panel>
          {documents}
          <Note title="Importante">Los movimientos se ordenan de forma cronológica y quedan vinculados a esta reserva.</Note>
        </>
      )}
      {section === 'Documentos' && (
        <>
          <Panel icon={FileText} title="Documentación del viaje" hint="Acciones disponibles en la reserva.">
            {access('Documentos')}
          </Panel>
          <Note title="Archivos adjuntos">
            {attachments.length} comprobante{attachments.length !== 1 && 's'} en esta reserva.
          </Note>
        </>
      )}
      {section === 'Comunicaciones' && communication}
      {section === 'Historial' && (
        <>
          <Panel icon={Check} title="Estado de la reserva" hint="Se actualiza a partir de los cobros acreditados.">
            <ReservationStatusBadge status={currentBusinessStatus} />
            <div className="mt-4 space-y-2.5">
              {service}
              {statusDirty && (
                <>
                  <p className="text-xs text-slate-500">Cancelación pendiente de guardar</p>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-600">Nota de cancelación (opcional)</span>
                    <Textarea
                      value={statusNote}
                      onChange={(e) => setStatusNote(e.target.value)}
                      placeholder="Agregá contexto para el equipo"
                      rows={2}
                      disabled={savingChanges}
                    />
                  </label>
                </>
              )}
              <div className="flex gap-2">
                {reserva.status !== 'cancelled' && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-rose-600 hover:text-rose-700"
                    disabled={busy || savingChanges || statusDirty}
                    onClick={() => setConfirmCancel(true)}
                  >
                    Marcar como cancelada
                  </Button>
                )}
                {reserva.status !== 'cancelled' &&
                  !reserva.complimentary &&
                  finance.billedTotal === 0 &&
                  finance.totalPaid === 0 &&
                  finance.pendingAmount === 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || savingChanges || hasUnsavedChanges}
                      onClick={async () => {
                        if (lock.current) return;
                        lock.current = true;
                        setBusy(true);
                        try {
                          const token = await authed();
                          if (!token) return;
                          await patchReservation(token, { complimentary: true });
                          await load(false);
                          toast.success('Cortesía registrada');
                        } catch (error) {
                          toast.error(error instanceof Error ? error.message : 'No se pudo registrar la cortesía');
                        } finally {
                          lock.current = false;
                          setBusy(false);
                        }
                      }}
                    >
                      Registrar cortesía
                    </Button>
                  )}
              </div>
            </div>
          </Panel>
          {communication}
        </>
      )}
    </>
  );
}
