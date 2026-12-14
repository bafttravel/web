'use client';
import { useState } from 'react';
import { isHotelSellerAllowed } from '@/lib/operations/hotel-commissions';
import type { Counterparty, ReservationOperations, ReservationOperationsInput } from '@/lib/operations/types';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AdminTimePicker from './AdminTimePicker';
import AdminCatalogSelect from './AdminCatalogSelect';
import { salesChannels, salesChannelLabel } from '@/lib/admin/sales-channels';
import type { ReservationCatalogState } from './ReservationProviderField';
import { useReservationHotels } from './useReservationHotels';

export default function ReservationOperationsFields({ value, onChange, catalog, existing, getToken, suggestedCommissionMethod = '' }: {
  value: ReservationOperationsInput;
  onChange: (value: ReservationOperationsInput) => void;
  catalog: ReservationCatalogState;
  existing?: ReservationOperations;
  getToken?: () => Promise<string>;
  suggestedCommissionMethod?: ReservationOperationsInput['commissionMethod'];
}) {
  const { hotels, error, retry } = useReservationHotels(undefined, getToken);
  const [choosingHotel, setChoosingHotel] = useState(false);
  const sellingHotel = Boolean(value.sellerHotelId) || choosingHotel;
  const ready = catalog.status === 'ready' && hotels !== undefined && !error;
  const sellers = ready ? hotels.filter((hotel) => hotel.active && isHotelSellerAllowed(catalog.sellerHotelIds, hotel.id)) : [];
  const savedSeller = Boolean(value.sellerHotelId) && existing?.sellerHotelId === value.sellerHotelId;
  const sellerName = savedSeller ? existing?.sellerHotelName : hotels?.find(({ id }) => id === value.sellerHotelId)?.name;
  const outsideList = ready && Boolean(value.sellerHotelId) && !sellers.some(({ id }) => id === value.sellerHotelId);
  const selectHotel = (id: string) => { const hotel = hotels?.find((h) => h.id === id); onChange({ ...value, pickupHotelId: id, pickupAddress: hotel?.address ?? '' }); };
  const hotelOptions = (items: Counterparty[]) => items.map((hotel) => ({
    value: hotel.id, label: hotel.active ? hotel.name : `${hotel.name} (inactivo)`, detail: hotel.address,
  }));
  return <div className="space-y-4">
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">No se pudieron cargar los hoteles.{' '}
      <button type="button" className="underline" onClick={retry}>Reintentar</button></p>}
    <fieldset className="space-y-3 rounded-xl border border-slate-200 p-4">
      <legend className="px-1 text-sm font-semibold text-slate-900">Venta y comisión</legend>
      <div className="grid gap-4 md:grid-cols-2">
        <fieldset className="admin-choice-field"><legend>¿Quién realizó la venta?</legend><div className="admin-flow-options">
          <button type="button" aria-pressed={!sellingHotel} onClick={() => { setChoosingHotel(false); onChange({ ...value, sellerHotelId: '', commissionMethod: '' }); }}>BAFT</button>
          <button type="button" aria-pressed={sellingHotel} onClick={() => setChoosingHotel(true)}>Hotel</button>
        </div></fieldset>
        {sellingHotel && <div className="space-y-1 text-sm">
          <label>Hotel<AdminCatalogSelect label="Hotel que realizó la venta" required value={value.sellerHotelId}
            valueLabel={sellerName || value.sellerHotelId} disabled={!ready || !sellers.length}
            options={hotelOptions(sellers)} onValueChange={(sellerHotelId) => onChange({ ...value, sellerHotelId,
              commissionMethod: value.commissionMethod || suggestedCommissionMethod,
            })} /></label>
          {catalog.status === 'error' && <p role="alert">No se pudo cargar la lista de la excursión.{' '}
            <button type="button" className="underline" onClick={catalog.retry}>Reintentar</button></p>}
          {(catalog.status === 'loading' || (!hotels && !error)) && <p role="status">Cargando hoteles de la excursión…</p>}
          {outsideList ? <p>{savedSeller ? 'Este hotel ya no está disponible para la excursión. Se conserva en esta reserva mientras no lo cambies.'
            : 'El hotel elegido ya no está disponible para esta excursión. Elegí otro hotel o seleccioná BAFT.'}</p>
            : ready && !sellers.length && <p>No hay hoteles vendedores disponibles para esta excursión.</p>}
        </div>}
        <label className="space-y-1 text-sm">Canal de venta<select className="h-10 w-full rounded-md border bg-white px-2" value={value.channel} onChange={(e) => onChange({ ...value, channel: e.target.value as ReservationOperationsInput['channel'] })}>{salesChannels.map((channel) => <option key={channel.value} value={channel.value}>{channel.label}</option>)}{!salesChannels.some((channel) => channel.value === String(value.channel)) && <option value={value.channel}>{salesChannelLabel(value.channel)}</option>}</select></label>
        {sellingHotel && <label className="space-y-1 text-sm">Medio de pago de la reserva<select aria-label="Medio de pago de la reserva" className="h-10 w-full rounded-md border bg-white px-2" required value={value.commissionMethod} onChange={(e) => onChange({ ...value, commissionMethod: e.target.value as ReservationOperationsInput['commissionMethod'] })}><option value="">Seleccioná</option><option value="cash">Pesos / efectivo</option><option value="transfer">Transferencia / depósito</option><option value="card">Tarjeta de crédito</option></select></label>}
      </div>
    </fieldset>
    <fieldset className="space-y-3 rounded-xl border border-slate-200 p-4">
      <legend className="px-1 text-sm font-semibold text-slate-900">Punto de retiro</legend>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">Dónde se retira al pasajero<select className="h-10 w-full rounded-md border bg-white px-2" value={value.pickupType} onChange={(e) => onChange({ ...value, pickupType: e.target.value as 'hotel' | 'other', pickupHotelId: '', pickupAddress: '' })}><option value="hotel">En un hotel</option><option value="other">En otro lugar</option></select></label>
        {value.pickupType === 'hotel' && <label className="space-y-1 text-sm">Hotel de retiro<AdminCatalogSelect label="Hotel de retiro" required value={value.pickupHotelId}
          valueLabel={existing?.pickupHotelId === value.pickupHotelId ? existing?.pickupHotelName : undefined}
          options={hotelOptions((hotels ?? []).filter((hotel) => hotel.active || hotel.id === value.pickupHotelId))} onValueChange={selectHotel} /></label>}
        {value.pickupType === 'hotel' ? <p className="text-sm">{value.pickupAddress || 'Dirección a confirmar'}</p> : <div><Label htmlFor="pickup-address">Dirección / punto de encuentro</Label><Input id="pickup-address" value={value.pickupAddress} placeholder="Ingresá el punto de encuentro" onChange={(e) => onChange({ ...value, pickupAddress: e.target.value })} /></div>}
        <div><Label htmlFor="pickup-time">Horario de retiro (24 h)</Label><AdminTimePicker id="pickup-time" label="Horario de retiro" value={value.pickupTime} onValueChange={(pickupTime) => onChange({ ...value, pickupTime })} /></div>
      </div>
    </fieldset>
    <fieldset className="space-y-3 rounded-xl border border-slate-200 p-4">
      <legend className="px-1 text-sm font-semibold text-slate-900">Información operativa</legend>
      <div><Label htmlFor="operational-notes">Indicaciones para el equipo</Label><textarea id="operational-notes" className="min-h-20 w-full rounded-md border bg-white p-2 text-sm" value={value.notes} onChange={(e) => onChange({ ...value, notes: e.target.value })} /></div>
      <div><Label htmlFor="passenger-diet">Dieta / alergias del titular</Label><Input id="passenger-diet" value={value.diet} onChange={(e) => onChange({ ...value, diet: e.target.value })} /></div>
    </fieldset>
  </div>;
}
