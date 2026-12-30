'use client';
import AddonDisclosureButton from '@/components/admin/AddonDisclosureButton';
import Link from 'next/link';
import type { Reservation } from '@/components/landing-reserva/types';
import { Button } from '@/components/ui/button';
import AdminCatalogSelect from '@/components/admin/AdminCatalogSelect';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CalendarDays, Layers, Pencil, Trash2 } from 'lucide-react';
import { Panel } from './Workspace';
import { CustomerSummary, TripOverview } from './Details';
import { reservationOperationLabels } from '@/lib/admin/reservation-operation-labels';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import AdminTimePicker from '../AdminTimePicker';
import { toast } from 'sonner';
import { reservationExtraLineAmount } from '@/lib/reservas/extra-pricing';
import { formatSaleAmount as formatAmount } from '@/lib/utils/currency';
import { addonOrigin, MAX_RESERVATION_ADDONS } from '@/lib/operations/addon-rates';
import { AddonDirectoryStatus, FinancialDistribution, ProviderBalance, SaveGlobalOption, ServiceProviderField } from '../ReservationAddonServices';
import { formatDate } from './model';
import type { ReservationController } from './reservationActions';
export function ReservationOverview({ controller }: { controller: ReservationController }) {
  const {
    navigate,
    editing,
    reserva,
    status,
    setEditingDate,
    operationDraft,
    setOperationDraft,
    savingChanges,
    form,
    showAddonForm,
    saveGlobal, setSaveGlobal,
    setShowAddonForm,
    editingAddonIndex,
    setEditingAddonIndex,
    addonScope,
    setAddonScope,
    setAddonDeleteTarget,
    pendingAddonRemoval,
    setPendingAddonRemoval,
    loadingAddons,
    addonPickedKey,
    pickAddon,
    setAddonPickedKey,
    addonTitle,
    setAddonTitle,
    addonPrice,
    setAddonPrice,
    venta,
    finance,
    availableAddons,
    openAddonEditor,
    savedOperations,
    operationFields,
    serviceExecuted,
    hasUnsavedChanges,
    addonDirty,
    addonEditDirty,
    addonAddDirty,
    choice, setChoice, serviceInfo, savedFinance, servicePreview, directory, serviceSource, serviceIndex, movementPreview,
  } = controller;
  const r = reserva as Reservation & Record<string, unknown>;
  const seats: string[] = Array.isArray(r.selectedSeats) ? r.selectedSeats.map(String) : [];
  const extras = (Array.isArray(r.selectedExtras) ? (r.selectedExtras as Array<Record<string, unknown>>) : [])
    .map((extra, index) => ({ extra, index }))
    .filter(({ extra }) => String(extra.label ?? '').trim());
  const extrasTotalForDisplay = extras.reduce((sum, { extra }) => sum + reservationExtraLineAmount(extra, reserva.people), 0);
  const baseSubtotal = Number(r.baseSubtotalAmount ?? Math.max(0, Number(r.amountTotal ?? 0) - extrasTotalForDisplay));
  const operation = reservationOperationLabels(reserva);
  const packageId = reserva.packageId || reserva.experienceId;
  const atLimit = (reserva.selectedExtras ?? []).filter(item => item.source !== 'seatLayout').length >= MAX_RESERVATION_ADDONS;
  const serviceLabel = (index: number) => {
    const origin = addonOrigin(reserva.selectedExtras?.[index]?.source);
    const rate = reserva.operations?.addonProviders?.find(t => t.index === index);
    const provider = rate?.name || (reserva.operations?.providers.length === 1 ? reserva.operations.providers[0].name : '');
    const source = origin && origin.packageId !== packageId ? serviceInfo?.titles[origin.packageId] || origin.packageId : '';
    const line = savedFinance.allocation?.lines.find(l => l.term.index === index);
    return <span className={`block text-xs ${rate?.unavailable ? 'text-amber-900' : 'text-slate-600'}`}>
      {[source, provider, rate?.unavailable ? 'Revisar proveedor' : rate ? `${rate.percent}%` : 'Tarifa habitual',
        line?.service.cost != null ? `Costo: ${formatAmount(line.service.cost, finance.currency)}` : ''].filter(Boolean).join(' · ')}
    </span>;
  };
  const proposedLine = servicePreview.after?.allocation?.lines.find(l => l.term.index === serviceIndex);
  const canEditTrip = !serviceExecuted && reserva.status !== 'cancelled' && !savingChanges && !hasUnsavedChanges;
  return (
    <>
      <Panel
        icon={CalendarDays}
        title="Viaje y servicio"
        hint={editing ? 'Modo edición global.' : 'Fecha, pasajeros y detalles del servicio contratado.'}
      >
        {editing ? (
          <fieldset disabled={savingChanges} className="rd-grid rd-editor">
            <label>
              Fecha de salida
              <button disabled={!canEditTrip} onClick={() => setEditingDate(true)}>
                {formatDate(reserva.date)}
              </button>
            </label>
            <div data-changed={savedOperations.pickupTime !== operationFields.pickupTime}>
              Horario
              <AdminTimePicker
                value={operationDraft.pickupTime}
                onValueChange={(pickupTime) => setOperationDraft({ ...operationDraft, pickupTime })}
              />
            </div>
            <label>
              Pasajeros
              <button disabled={!canEditTrip} onClick={() => setEditingDate(true)}>
                {reserva.people} persona{reserva.people !== 1 && 's'}
              </button>
            </label>
            <label>
              Proveedor<button onClick={() => navigate('Operación')}>{operation.providers}</button>
            </label>
            <label>
              {operation.pickupLabel}
              <button onClick={() => navigate('Operación')}>{operation.pickup}</button>
            </label>
            <label>
              Canal<button onClick={() => navigate('Operación')}>{salesChannelLabel(operationDraft.channel)}</button>
            </label>
            {hasUnsavedChanges && <small>Guardá los cambios antes de modificar la fecha o la cantidad de pasajeros.</small>}
          </fieldset>
        ) : (
          <TripOverview r={reserva} />
        )}
        {seats.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2.5 sm:col-span-2">
            <div>
              <dt className="text-xs text-slate-500">Butacas asignadas</dt>
              <dd className="mt-1 font-medium text-slate-900">{seats.join(', ')}</dd>
            </div>
            {reserva.date !== 'sin-fecha' && (
              <Button asChild size="sm" variant="outline">
                <Link
                  href={`/admin/butacas?packageId=${encodeURIComponent(String(reserva.packageId ?? reserva.experienceId))}&date=${encodeURIComponent(String(reserva.date))}`}
                >
                  Ver mapa de butacas
                </Link>
              </Button>
            )}
          </div>
        )}
      </Panel>
      <Panel icon={Layers} title="Detalle del importe" hint="Conceptos que forman el total de la venta." className="rd-breakdown">
        {!editing ? (
          <>
            {baseSubtotal > 0 && (
              <div className="rd-row">
                Excursión · {reserva.people} persona{reserva.people !== 1 && 's'}
                <strong>{formatAmount(baseSubtotal, finance.currency)}</strong>
              </div>
            )}
            {extras.map(({ extra, index }) => (
              <div className="rd-row" key={index}>
                <span>{String(extra.label)}{serviceLabel(index)}</span>
                <strong>{formatAmount(reservationExtraLineAmount(extra, reserva.people), finance.currency)}</strong>
              </div>
            ))}
            {finance.adjustments !== 0 && (
              <div className="rd-row">
                Ajustes<strong>{formatAmount(finance.adjustments, finance.currency)}</strong>
              </div>
            )}
            <div className="rd-row rd-total">
              Total<strong>{formatAmount(finance.billedTotal, finance.currency)}</strong>
            </div>
          </>
        ) : (
          <>
            {extras.length === 0 && (
              <p className="rounded-lg bg-slate-50 px-3 py-3 text-sm text-slate-500">Esta venta no tiene adicionales.</p>
            )}
            {baseSubtotal > 0 && (
              <p className="flex justify-between gap-3 border-b border-slate-100 py-2 text-sm">
                <span className="text-slate-600">
                  Excursión · {reserva.people} {reserva.people === 1 ? 'persona' : 'personas'}
                </span>
                <span className="shrink-0 font-medium tabular-nums text-slate-900">{formatAmount(baseSubtotal, finance.currency)}</span>
              </p>
            )}
            {extras.map(({ extra: rec, index }) => {
              const amt = reservationExtraLineAmount(rec, reserva.people);
              return (
                <div
                  key={`${String(rec.label)}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-800">{String(rec.label ?? 'Adicional')}</p>
                    {serviceLabel(index)}
                    <p className="text-[11px] text-slate-500">
                      {String(rec.scope ?? 'per_booking') === 'per_person'
                        ? `Por persona · ${reserva.people} pasajero${reserva.people === 1 ? '' : 's'}`
                        : 'Por reserva'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold tabular-nums text-slate-900">{formatAmount(amt, finance.currency)}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Editar adicional ${String(rec.label ?? '')}`}
                      disabled={savingChanges || addonDirty}
                      onClick={() => openAddonEditor(index, rec)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-slate-400 hover:text-rose-600"
                      aria-label={`Quitar adicional ${String(rec.label ?? '')}`}
                      disabled={savingChanges || Boolean(pendingAddonRemoval) || addonEditDirty || addonAddDirty}
                      onClick={() => setAddonDeleteTarget({ index, label: String(rec.label ?? ''), amount: Number(rec.amount ?? 0) })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
              <div>
                <p className="text-xs text-slate-500">Total actualizado</p>
                <p className="mt-0.5 text-lg font-bold tabular-nums text-slate-950">
                  {formatAmount((servicePreview.after ?? movementPreview)?.sale.billedTotal ?? finance.billedTotal, finance.currency)}
                </p>
              </div>
              <AddonDisclosureButton
                open={showAddonForm}
                controls="sale-addon-form"
                onToggle={() => {
                  if (showAddonForm && (addonAddDirty || addonEditDirty)) {
                    toast.info('Usá Cancelar para descartar el cambio del adicional');
                    return;
                  }
                  setChoice(null);
                  setSaveGlobal(false);
                  if (showAddonForm) {
                    setEditingAddonIndex(null);
                    setAddonTitle('');
                    setAddonPrice('');
                  } else {
                    setEditingAddonIndex(null);
                    setAddonScope('per_booking');
                    setAddonTitle('');
                    setAddonPrice('');
                    setAddonPickedKey('');
                  }
                  setShowAddonForm((v) => !v);
                }}
                disabled={savingChanges || Boolean(pendingAddonRemoval) || (atLimit && !showAddonForm)}
              />
              {atLimit && <p className="text-xs text-slate-600">Máximo de {MAX_RESERVATION_ADDONS} adicionales por reserva.</p>}
              {pendingAddonRemoval && (
                <span className="admin-sale-pending-removal">Se quitará “{pendingAddonRemoval.label}” al guardar.</span>
              )}
              {pendingAddonRemoval && (
                <Button type="button" size="sm" variant="ghost" disabled={savingChanges} onClick={() => setPendingAddonRemoval(null)}>
                  Deshacer
                </Button>
              )}
            </div>
            {pendingAddonRemoval && servicePreview.error && <p role="alert" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
              {servicePreview.error}
            </p>}
            {showAddonForm && (
              <div id="sale-addon-form" className="mt-3 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200">
                <p className="text-sm font-semibold text-slate-900">
                  {editingAddonIndex === null ? 'Agregar adicional' : 'Editar adicional'}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {editingAddonIndex === null
                    ? 'Elegí un concepto del catálogo o escribí uno propio.'
                    : 'Cambiar el proveedor conserva el precio de venta. El cambio quedará asentado en el historial.'}
                </p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {editingAddonIndex === null && (
                    <div className="space-y-1 sm:col-span-2">
                      <Label htmlFor="reservation-addon">Buscar adicional</Label>
                      <AdminCatalogSelect
                        id="reservation-addon"
                        label="Buscar adicional"
                        value={addonPickedKey}
                        onValueChange={pickAddon}
                        disabled={savingChanges || loadingAddons || Boolean(pendingAddonRemoval)}
                        placeholder={loadingAddons ? 'Cargando adicionales…' : 'Ej. almuerzo, traslado, fotos…'}
                        options={availableAddons.map((entry) => ({
                          value: entry.key,
                          label: entry.addon.title,
                          detail: [entry.global?.favorite ? '★ Favorito' : entry.frequent ? 'Frecuente' : '', entry.packageTitle, entry.providerLabel,
                            entry.global && (entry.addon.scope === 'per_booking' ? 'Por reserva' : 'Por pasajero'),
                            formatAmount(Math.round(entry.addon.price * 100), finance.currency)].filter(Boolean).join(' · '),
                          keywords: entry.keywords,
                        }))}
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label>Título</Label>
                    <Input
                      value={addonTitle}
                      onChange={(e) => setAddonTitle(e.target.value)}
                      placeholder="Ej. traslado, almuerzo…"
                      disabled={savingChanges || Boolean(pendingAddonRemoval)}
                      maxLength={120}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Precio unitario ({String(reserva.currency).toUpperCase()})</Label>
                    <Input
                      value={addonPrice}
                      onChange={(e) => setAddonPrice(e.target.value)}
                      placeholder="0,00"
                      inputMode="decimal"
                      disabled={savingChanges || Boolean(pendingAddonRemoval)}
                    />
                  </div>
                  <label className="space-y-1 text-sm sm:col-span-2">
                    Aplicación
                    <select
                      className="h-10 w-full rounded-md border bg-white px-3"
                      value={addonScope}
                      onChange={(e) => setAddonScope(e.target.value as 'per_booking' | 'per_person')}
                      disabled={savingChanges || Boolean(pendingAddonRemoval)}
                    >
                      <option value="per_booking">Una vez por reserva</option>
                      <option value="per_person">
                        Por persona ({reserva.people} pasajero{reserva.people === 1 ? '' : 's'})
                      </option>
                    </select>
                  </label>
                  <div className="space-y-2 sm:col-span-2">
                    <AddonDirectoryStatus directory={directory} />
                    {directory.ready && <ServiceProviderField directory={directory} source={serviceSource} title={addonTitle}
                      packageId={packageId} mainName={reserva.operations?.providers[0]?.name}
                      choice={choice} onChange={setChoice} disabled={savingChanges} />}
                    {editingAddonIndex === null && !addonPickedKey && <SaveGlobalOption checked={saveGlobal}
                      disabled={savingChanges} choice={choice} onChange={setSaveGlobal} />}
                    {servicePreview.error && directory.ready && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{servicePreview.error}</p>}
                    {proposedLine && proposedLine.service.cost !== null && <p className="text-xs text-indigo-900">
                      {proposedLine.term.name} ({proposedLine.term.percent}%): {formatAmount(proposedLine.service.cost, finance.currency)}
                      {' · '}BAFT: {formatAmount(proposedLine.service.net - proposedLine.service.cost, finance.currency)}
                    </p>}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <p className="text-xs text-slate-500">
                    {addonAddDirty || addonEditDirty
                      ? 'El cambio está pendiente y se aplicará con el botón Guardar.'
                      : 'Completá los campos; se guardarán junto con el resto de la venta.'}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={savingChanges}
                    onClick={() => {
                      setShowAddonForm(false);
                      setEditingAddonIndex(null);
                      setAddonTitle('');
                      setAddonPrice('');
                      setAddonPickedKey('');
                      setAddonScope('per_booking');
                    }}
                  >
                    Cancelar
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>
      <Panel icon={Layers} title="Servicios y proveedores" hint="Los pagos y saldos se agrupan por proveedor.">
        <div className="space-y-3">
          {savedFinance.providers.length === 0 && <p className="text-sm text-slate-600">Sin proveedores asignados.</p>}
          {savedFinance.providers.map((provider, index) => {
            const cost = reserva.status === 'cancelled' && !savedFinance.serviceExecuted ? 0 : provider.amount;
            return <div key={provider.providerId || `pending-${index}`} className="space-y-1 rounded-xl border p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{provider.name}</strong>
                <span>{cost === null ? 'Por revisar' : `Costo: ${formatAmount(cost, finance.currency)}`}</span>
              </div>
              {provider.services.map((service, i) => <p key={i} className="text-xs text-slate-600">
                {service.label}{service.percent !== null && service.cost !== null && ` · ${service.percent}%`}
                {service.cost !== null && ` · ${formatAmount(service.cost, finance.currency)}`}
              </p>)}
              <ProviderBalance ledger={serviceInfo?.ledger} reservationId={reserva.id} providerId={provider.providerId}
                finance={savedFinance} cost={cost} currency={finance.currency} />
            </div>;
          })}
          {editing && <Button type="button" variant="outline" size="sm" onClick={() => navigate('Operación')}>Editar proveedor principal</Button>}
          {(servicePreview.after || movementPreview) && <p className="text-xs font-medium text-indigo-800">Vista previa con cambios pendientes</p>}
          <FinancialDistribution finance={servicePreview.after ?? movementPreview ?? savedFinance} currency={finance.currency} />
        </div>
      </Panel>
      {!editing && <CustomerSummary r={reserva} />}
    </>
  );
}
