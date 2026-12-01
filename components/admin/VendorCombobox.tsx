'use client';

import { useEffect, useRef, useState } from 'react';
import { fetchAdminVendors, type AdminVendorOption } from '@/lib/admin-vendors-client';
import { directReservationSeller } from '@/lib/reservas/seller';
import AdminCatalogSelect from './AdminCatalogSelect';

type Props = {
  value: string;
  onChange: (vendorId: string, vendor: AdminVendorOption | null) => void;
  disabled?: boolean;
  placeholder?: string;
  includeId?: string;
  className?: string;
};

export default function VendorCombobox({ value, onChange, disabled, placeholder = directReservationSeller.name, includeId, className }: Props) {
  const [vendors, setVendors] = useState<AdminVendorOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const initialValue = useRef(value);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    fetchAdminVendors(includeId || initialValue.current || undefined)
      .then((options) => { if (active) setVendors(options); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'No se pudieron cargar los vendedores'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [includeId, attempt]);

  return <div className={className}>
    <AdminCatalogSelect label="Vendedor o agencia" value={value} disabled={disabled || loading}
      valueLabel={value ? 'Vendedor asignado' : placeholder}
      onValueChange={(id) => onChange(id, vendors.find((vendor) => vendor.id === id) ?? null)}
      options={[
        { value: '', label: placeholder, detail: 'Venta directa' },
        ...vendors.map((vendor) => ({
          value: vendor.id, label: vendor.active ? vendor.name : `${vendor.name} (deshabilitado)`,
          detail: [vendor.email, vendor.dni && `DNI ${vendor.dni}`].filter(Boolean).join(' · '),
        })),
      ]} />
    {loading && <p role="status" className="mt-1 text-xs text-slate-500">Cargando vendedores…</p>}
    {error && <p role="alert" className="mt-1 text-xs text-rose-700">{error} <button type="button" className="underline" disabled={disabled} onClick={() => setAttempt((n) => n + 1)}>Reintentar</button></p>}
  </div>;
}
