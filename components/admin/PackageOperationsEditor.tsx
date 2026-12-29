'use client';
import { useEffect, useState } from 'react';
import { Building2, Clock3, Plus, Truck } from 'lucide-react';
import { operationsFetch } from '@/lib/operations/client';
import { EMPTY_RULE, type Counterparty } from '@/lib/operations/types';
import type { PackageOperationsFormValue } from '@/lib/operations/schemas';
import ProviderTermsEditor, { ProviderCoverage } from './ProviderTermsEditor';
import AdminCatalogSelect from './AdminCatalogSelect';
import PackageHotelCommissions from './PackageHotelCommissions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import AdminTimePicker from './AdminTimePicker';
import { MAX_SERVICE_COMPLETION_DELAY_HOURS } from '@/lib/reservas/service-completion';
import { useCatalogRefresh } from './useCatalogRefresh';

export default function PackageOperationsEditor({ value, onChange, readOnly, directory, addons = [] }: {
  directory?: Counterparty[]; readOnly?: boolean; value: PackageOperationsFormValue;
  addons?: { id: string; title: string }[];
  onChange: (value: PackageOperationsFormValue) => void;
}) {
  const [parties, setParties] = useState<Counterparty[] | null>(directory??null);
  const [error, setError] = useState('');
  const { attempt, retry } = useCatalogRefresh();
  useEffect(() => {
    if(directory)return;
    const controller = new AbortController();
    operationsFetch<{ counterparties: Counterparty[] }>('/api/admin/counterparties', { signal: controller.signal })
      .then(({ counterparties }) => {
        if (controller.signal.aborted) return;
        setParties(counterparties);
        setError('');
      })
      .catch(() => { if (!controller.signal.aborted) setError('No se pudo cargar el directorio de hoteles y proveedores.'); });
    return () => controller.abort();
  }, [attempt,directory]);
  const updateProviders = (providers: PackageOperationsFormValue['providers']) => onChange({ ...value, providers, costsComplete: false });
  const linked = new Map<string, string[]>();
  for (const { addonId, providerId } of value.addonProviders ?? []) {
    const item = addons.find(addon => addon.id === addonId);
    if (item) linked.set(providerId, [...linked.get(providerId) ?? [], item.title.trim() || 'Adicional sin título']);
  }
  return <section className="admin-excursion-operations" aria-label="Operación y costos">
    <header className="admin-excursion-operations-heading">
      <div>
        <h2>Operación y costos</h2>
        <p>Los cambios de comisión se aplican a todas las ventas de esta excursión, incluidas las ya liquidadas. Quedan registrados en Auditoría.</p>
      </div>
      <span>Ventas usa la lista vigente de hoteles incluidos</span>
    </header>

    {parties && error && <div className="admin-operation-catalog-error">
      <p role="alert">No se pudo actualizar el directorio. Podés reintentar sin perder la edición.</p>
      <Button type="button" variant="outline" onClick={retry}>Reintentar</Button>
    </div>}
    {parties ? <PackageHotelCommissions readOnly={readOnly} hotels={parties.filter(({ kind }) => kind === 'hotel')} value={value.hotels}
      sellerHotelIds={value.sellerHotelIds} onSellersChange={(sellerHotelIds) => onChange({ ...value, sellerHotelIds })}
      onChange={(hotels) => onChange({ ...value, hotels })} />
      : <section className="admin-operation-module" aria-label="Comisiones de hoteles">
        <header className="admin-operation-module-heading">
          <span className="admin-operation-icon"><Building2 aria-hidden="true" size={20} /></span>
          <h3 className="admin-section-title">Comisiones de hoteles</h3>
        </header>
        {error ? <div className="admin-operation-catalog-error">
          <p role="alert">{error}</p>
          <Button type="button" variant="outline" onClick={() => { setError(''); retry(); }}>Reintentar</Button>
        </div> : <p role="status" className="admin-operation-description">Cargando el directorio…</p>}
      </section>}

    <section className="admin-operation-module" aria-label="Proveedores y comisión de BAFT">
      <header className="admin-operation-module-heading">
        <span className="admin-operation-icon"><Truck aria-hidden="true" size={20} /></span>
        <div>
          <h3 className="admin-section-title">Proveedores y comisión de BAFT</h3>
          <p className="admin-operation-description">Elegí un proveedor principal por reserva. La comisión de BAFT se calcula sobre la venta neta de sus servicios. Los adicionales con proveedor propio se liquidan por separado.</p>
        </div>
      </header>
      {!value.providers.length && <p className="admin-operation-module-empty">Todavía no hay proveedores configurados.</p>}
      {value.providers.map((row, index) => readOnly ? <div key={row.providerId} className="pk-facts">
        <div className="pk-fact pk-wide"><small>Proveedor</small>{parties?.find(p=>p.id===row.providerId)?.name ?? row.providerId}</div>
        <div className="pk-fact pk-wide"><small>Comisión de BAFT</small><ProviderCoverage terms={row} /></div>
      </div> : <div key={row.providerId || index} className="admin-operation-provider">
        <div className="admin-operation-provider-heading">
          <AdminCatalogSelect label="Proveedor" className="flex-1" value={row.providerId} disabled={linked.has(row.providerId)}
            onValueChange={(providerId) => updateProviders(value.providers.map((r, i) => i === index ? { ...r, providerId } : r))}
            options={(parties ?? []).filter((p) => p.kind === 'provider' && (p.active || p.id === row.providerId) && !value.providers.some((r, i) => i !== index && r.providerId === p.id))
              .map((p) => ({ value: p.id, label: p.active ? p.name : `${p.name} (inactivo)`, detail: p.taxId }))} />
          <Button type="button" variant="outline" disabled={linked.has(row.providerId)} onClick={() => updateProviders(value.providers.filter((_, i) => i !== index))}>Quitar</Button>
        </div>
        {linked.has(row.providerId) && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <strong>En uso: {linked.get(row.providerId)?.join(', ')}.</strong> Para cambiar o quitar este proveedor, reasigná esos servicios en{' '}
          <a className="font-medium underline" href="#adicionales-section">Adicionales</a>.
        </p>}
        <ProviderTermsEditor terms={row} confirmed={value.costsComplete}
          onChange={(terms) => updateProviders(value.providers.map((r, i) => i === index ? terms : r))} />
      </div>)}
      {!readOnly && value.providers.some(({ rule, overrides }) => rule.value === 0 || overrides?.some(item => item.rule.value === 0)) && <label className="flex items-center gap-2">
        <input type="checkbox" checked={value.costsComplete} onChange={(event) => onChange({ ...value, costsComplete: event.target.checked })} />
        Confirmo que en las tarifas con comisión cero el proveedor recibe el 100% de la venta neta de sus servicios
      </label>}
      {!readOnly && <div>
        <Button type="button" variant="outline" onClick={() => updateProviders([...value.providers, { providerId: '', rule: { ...EMPTY_RULE, type: 'per_person' } }])}>
          <Plus aria-hidden="true" /> Agregar proveedor
        </Button>
      </div>}
    </section>

    <section className="admin-operation-module" aria-label="Servicio realizado automáticamente">
      <header className="admin-operation-module-heading">
        <span className="admin-operation-icon"><Clock3 aria-hidden="true" size={20} /></span>
        <div>
          <h3 className="admin-section-title">Servicio realizado automáticamente</h3>
          <p className="admin-operation-description">Por defecto, el servicio se marca 3 horas después de su inicio.</p>
        </div>
      </header>
      {readOnly ? <div className="pk-stack">
        <div className="pk-fact"><small>Hora de inicio de la excursión</small>{value.serviceStartTime || 'Sin configurar'}</div>
        <div className="pk-fact"><small>Horas después del inicio</small>{value.serviceCompletionDelayHours} horas</div>
      </div> : <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="package-service-start-time" className="block">Hora de inicio de la excursión</label>
          <AdminTimePicker id="package-service-start-time" label="Hora de inicio de la excursión" appearance="field"
            value={value.serviceStartTime} onValueChange={(serviceStartTime) => onChange({ ...value, serviceStartTime })} />
        </div>
        <label className="space-y-1">
          <span>Horas después del inicio</span>
          <Input type="number" min={0} max={MAX_SERVICE_COMPLETION_DELAY_HOURS} step={1} required
            value={Number.isNaN(value.serviceCompletionDelayHours) ? '' : value.serviceCompletionDelayHours}
            onChange={(event) => onChange({ ...value, serviceCompletionDelayHours: event.currentTarget.valueAsNumber })} />
        </label>
      </div>}
      <p className="admin-operation-description">El retiro no cuenta como inicio. Sin hora de inicio ni de salida, el servicio se marca 24 horas después de las 00:00 del día de la excursión.</p>
    </section>
  </section>;
}
