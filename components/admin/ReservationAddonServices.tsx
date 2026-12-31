'use client';

import { useEffect, useMemo, useState } from 'react';
import { adminResource } from '@/lib/admin/session-cache';
import { operationsFetch } from '@/lib/operations/client';
import { addonOrigin, matchingAddonRates, reservationCatalogEntries, type AddonParty, type AddonChoice, type AddonDirectory } from '@/lib/operations/addon-rates';
import { globalCatalog, globalSourceId } from '@/lib/operations/global-addons';
import { providerCostIssueLabels, type reservationFinancials } from '@/lib/operations/calculations';
import { currencyCode } from '@/lib/operations/currency';
import { providerPaymentsTotal } from '@/lib/operations/finance';
import type { LedgerEntry, ReservationCatalog } from '@/lib/operations/types';
import { formatSaleAmount } from '@/lib/utils/currency';
import AdminCatalogSelect, { normalizeCatalogSearch } from './AdminCatalogSelect';
import { useCatalogRefresh } from './useCatalogRefresh';

const directoryCache = adminResource<AddonDirectory>(30_000);
export type ServiceInfo = AddonDirectory & { titles: Record<string, string>; ledger: LedgerEntry[] };

export function readAddonDirectory(getToken?: () => Promise<string>) {
  const load = async () => {
    const result = await operationsFetch<AddonDirectory>('/api/admin/reservation-addons', {}, getToken);
    if (!Array.isArray(result.providers) || !Array.isArray(result.excursions)) throw new Error('Catálogo inválido');
    return result;
  };
  return getToken ? load() : directoryCache.read(load);
}

export function serviceCatalog(info?: AddonDirectory) {
  return {
    parties: new Map(info?.providers.map(p => [p.id, { ...p, kind: 'provider' as const }])),
    excursions: new Map(info?.excursions.map(row => [row.id, row])),
  };
}

export function useAddonDirectory(enabled: boolean, getToken?: () => Promise<string>, local?: ReservationCatalog['addonProviders']) {
  const [data, setData] = useState<AddonDirectory>();
  const [error, setError] = useState(false);
  const { attempt, retry } = useCatalogRefresh(enabled);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    readAddonDirectory(getToken).then(result => {
      if (!cancelled) { setData(result); setError(false); }
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [enabled, attempt, getToken]);
  const parties = useMemo(() => {
    const map = new Map<string, AddonParty>();
    for (const row of local ?? []) map.set(row.providerId, { kind: 'provider', name: row.name, active: row.active !== false });
    for (const row of data?.providers ?? []) map.set(row.id, { kind: 'provider', name: row.name, active: row.active });
    return map;
  }, [data, local]);
  const excursions = useMemo(() => {
    const result = new Map(data?.excursions.map(row => [row.id, row]));
    for (const service of data?.globals ?? []) {
      const id = globalSourceId(service.id);
      result.set(id, { ...globalCatalog(service), id });
    }
    return result;
  }, [data]);
  return useMemo(() => ({ parties, excursions, globals: data?.globals ?? [], entries: data?.entries ?? [], packages: data?.packages ?? [], trash: data?.trash ?? [], loaded: !!data, ready: !!data && !error, error,
    retry: () => { setError(false); directoryCache.clear(); retry(); } }), [data, error, parties, excursions, retry]);
}

export type DirectoryState = ReturnType<typeof useAddonDirectory>;

export function AddonDirectoryStatus({ directory }: { directory: DirectoryState }) {
  if (directory.ready) return null;
  return directory.error ? <p role="alert" className="text-sm text-rose-800">No se pudieron cargar las tarifas.{' '}
    <button type="button" className="underline" onClick={directory.retry}>Reintentar</button></p>
    : <p className="text-xs text-slate-600" role="status">Cargando tarifas y proveedores…</p>;
}

export function useAddonCatalog(directory: DirectoryState, packageId?: string, mainName?: string, currency?: string) {
  return useMemo(() => {
    const origins = new Map<string, string[]>();
    for (const { packageId, packageTitle, addon } of directory.entries) {
      const link = directory.excursions.get(packageId)?.addonLinks?.find(t => t.addonId === addon.id);
      if (link) {
        const titles = origins.get(link.globalId) ?? [];
        titles.push(packageTitle);
        origins.set(link.globalId, titles);
      }
    }
    const entries = reservationCatalogEntries(directory.entries, directory.globals, directory.excursions, packageId, currency);
    return entries.map(({ packageId: source, packageTitle, addon, current, key, global }) => {
      const config = directory.excursions.get(source);
      const terms = config?.addonProviders?.filter(t => t.addonId === addon.id) ?? [];
      const independent = terms.some(t => t.independent);
      const ids = new Set([...terms.map(t => t.providerId), ...(!independent ? config?.providerIds ?? [] : [])]);
      const names = Array.from(ids, id => directory.parties.get(id)).filter(p => p?.active).map(p => p?.name).join(', ');
      const providerLabel = independent ? names || 'Sin proveedores activos' : mainName ? `Proveedor de la excursión · ${mainName}` : 'Proveedor de la excursión';
      const linked = global && origins.get(global.id)?.join(' ');
      const keywords = normalizeCatalogSearch(`${addon.title} ${packageTitle} ${linked || ''} ${providerLabel} ${names} ${addon.price} ${addon.price.toLocaleString('es-AR')}`);
      return { key, packageTitle: current ? `Esta excursión · ${packageTitle}` : packageTitle, addon, providerLabel, keywords,
        current, global, frequent: !!global?.favorite || (global?.uses ?? 0) > 0 };
    });
  }, [directory, packageId, mainName, currency]);
}

export function SaveGlobalOption({ checked, onChange, disabled, choice }: {
  checked: boolean; onChange: (value: boolean) => void; disabled: boolean; choice?: AddonChoice | null;
}) {
  return <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 p-3 text-sm">
    <label className="flex items-start gap-2 font-medium text-indigo-950">
      <input type="checkbox" className="mt-1 size-4 shrink-0 accent-indigo-700" disabled={disabled}
        checked={checked} onChange={event => onChange(event.target.checked)} />
      Guardar en el catálogo global para futuras reservas
    </label>
    {checked && <p className="mt-1 text-xs text-slate-700">{choice?.providerId
      ? 'Se creará junto con la venta, con este precio unitario, aplicación, proveedor y porcentaje.'
      : 'Elegí un proveedor del servicio e indicá el porcentaje a pagar.'}</p>}
  </div>;
}

export function ServiceProviderField({ directory, source, title, packageId, local, choice, onChange, disabled, mainName }: {
  directory: DirectoryState; source?: string | null; title: string; packageId: string; local?: ReservationCatalog['addonProviders'];
  choice?: AddonChoice | null; onChange: (value: AddonChoice | null) => void; disabled: boolean; mainName?: string;
}) {
  const origin = addonOrigin(source);
  const id = origin?.packageId ?? packageId;
  const terms = matchingAddonRates({ source, label: title }, (id === packageId ? local : undefined) ?? directory.excursions.get(id)?.addonProviders);
  const independent = terms.filter(row => row.independent);
  const manual = !terms.length && (!source || source === 'manualService' || source === 'manualExtra');
  const options = manual ? Array.from(directory.parties, ([value, party]) => ({ value, label: party.name, active: party.active }))
    .filter(p => p.active).sort((a, b) => a.label.localeCompare(b.label, 'es'))
    : independent.flatMap(t => {
      const party = directory.parties.get(t.providerId);
      return party?.active ? [{ value: t.providerId, label: party.name, detail: `${t.percent}% a pagar` }] : [];
    });
  const single = !manual && options.length === 1 && (!choice || choice.providerId === options[0].value);
  const selected = choice?.providerId || (single ? options[0].value : '');
  const available = options.some(p => p.value === selected);
  if (!manual && !independent.length) return <p className="text-xs text-slate-600">Proveedor de la excursión{mainName && ` · ${mainName}`}</p>;
  return <div className="grid min-w-0 gap-2 text-sm">
    <p className="text-xs font-medium text-indigo-800">{manual ? 'Proveedor del servicio' : 'Proveedor independiente'}</p>
    {single ? <p><strong>{options[0].label}</strong> · Asignación automática</p> : <>
      <AdminCatalogSelect label={`Proveedor de ${title || 'adicional'}`} disabled={disabled} value={selected} options={options}
        placeholder={manual ? 'Proveedor de la excursión' : 'Elegí quién presta el servicio…'}
        onValueChange={providerId => onChange(providerId ? { providerId,
          ...(manual ? { manualPercent: choice?.manualPercent ?? 100 } : { expectedPercent: independent.find(t => t.providerId === providerId)?.percent }) } : null)} />
      {manual && choice && <button type="button" disabled={disabled} className="justify-self-start text-xs text-indigo-800 underline"
        onClick={() => onChange(null)}>Usar el proveedor de la excursión</button>}
      {!available && (!manual || !!choice) && <p role="alert" className="text-xs text-amber-900">{selected
        ? 'El proveedor anterior ya no está disponible. Revisá la asignación.' : options.length ? 'Elegí un proveedor para continuar.' : 'No hay proveedores activos para este servicio.'}</p>}
    </>}
    {manual && choice && <label className="grid gap-1">Porcentaje a pagar (%)
      <input type="number" min={0} max={100} step="0.01" required disabled={disabled} inputMode="decimal"
        className="h-10 w-full rounded-lg border bg-white px-3" value={Number.isFinite(choice.manualPercent) ? choice.manualPercent : ''}
        onChange={e => onChange({ providerId: selected, manualPercent: e.currentTarget.valueAsNumber })} />
    </label>}
  </div>;
}

export function ProviderBalance({ ledger = [], reservationId, providerId, finance, cost, currency }: {
  ledger?: LedgerEntry[]; reservationId: string; providerId: string; finance: ReturnType<typeof reservationFinancials>;
  cost: number | null; currency: string;
}) {
  const code = currencyCode(currency);
  const wrongCurrency = !code || ledger.some(p => p.counterpartyId === providerId && currencyCode(p.currency) !== code);
  const paid = providerPaymentsTotal(ledger, reservationId, providerId, code);
  const balance = wrongCurrency || cost === null || !finance.providerBalancesComplete ? null : cost - paid;
  return <span className={`block text-xs tabular-nums ${balance === null || balance < 0 ? 'text-amber-900' : 'text-slate-600'}`}>
    Pagado: {wrongCurrency ? 'Revisar moneda' : formatSaleAmount(paid, code)}
    {balance === null ? ' · Saldo por revisar' : ` · ${balance < 0 ? 'Excedente' : 'Saldo'}: ${formatSaleAmount(Math.abs(balance), code)}`}
  </span>;
}

export function FinancialDistribution({ finance, currency, referralPending }: {
  finance: ReturnType<typeof reservationFinancials>; currency: string; referralPending?: boolean;
}) {
  const money = (value: number | null) => value === null ? 'Por revisar' : formatSaleAmount(value, currency);
  const issue = finance.providerCostIssue;
  return <details className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
    <summary className="cursor-pointer font-semibold">Distribución financiera</summary>
    <div className="mt-2 space-y-2 tabular-nums">
      <p>Venta neta: {money(finance.netSale)}</p>
      {finance.providers.map((p, i) => <p key={p.providerId || `pending-${i}`} className="flex flex-wrap justify-between gap-1">
        <span className="break-words">{p.name}</span><strong>{money(p.amount)}</strong>
      </p>)}
      {issue && <p className="text-xs text-amber-900">{providerCostIssueLabels[issue]}</p>}
      <p>Costo de proveedores: {money(issue ? null : finance.providerCost)}</p>
      {finance.passThrough > 0 && <p>Adicionales sin proveedor: {money(finance.passThrough)}</p>}
      <p>Ganancia bruta BAFT: {money(finance.grossProfit)}</p>
      <p>Comisión del hotel: {money(finance.commissionComplete ? finance.hotelCommission : null)}</p>
      {!!finance.vendorCommission && <p>Comisión del vendedor: {money(finance.vendorCommission)}</p>}
      <p className="border-t pt-2 font-semibold">{referralPending ? 'Antes de comisión del vendedor' : 'Ganancia neta BAFT'}: {money(finance.result)}</p>
    </div>
  </details>;
}
