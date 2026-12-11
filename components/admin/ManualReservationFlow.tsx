'use client';

import { useEffect, useState } from 'react';
import { isHotelSellerAllowed } from '@/lib/operations/hotel-commissions';
import type { Counterparty, ReservationOperationsInput } from '@/lib/operations/types';
import { salesChannels, salesChannelLabel } from '@/lib/admin/sales-channels';
import { Input } from '@/components/ui/input';
import AdminTimePicker from './AdminTimePicker';
import AdminCatalogSelect from './AdminCatalogSelect';
import type { ReservationCatalogState } from './ReservationProviderField';
import { loadReservationHotels, useReservationHotels } from './useReservationHotels';

export default function ManualReservationFlow({ value, onChange, total, currency, loader = loadReservationHotels, embedded = false, onHotelsLoaded, catalog, getToken }: {
  value: ReservationOperationsInput; onChange: (value: ReservationOperationsInput) => void;
  total: number; currency: string;
  loader?: typeof loadReservationHotels; embedded?: boolean; onHotelsLoaded?: (hotels: Counterparty[]) => void;
  catalog?: ReservationCatalogState;
  getToken?: () => Promise<string>;
}) {
  const { hotels, error, retry } = useReservationHotels(loader, getToken);
  const loading = !hotels && !error;
  const [sellerMode, setSellerMode] = useState<'direct' | 'hotel'>(value.sellerHotelId ? 'hotel' : 'direct');
  const pickupMode = value.pickupType;
  const [missingHotel, setMissingHotel] = useState(false);
  useEffect(() => { if (hotels) onHotelsLoaded?.(hotels); }, [hotels, onHotelsLoaded]);
  const seller = hotels?.find((hotel) => hotel.id === value.sellerHotelId);
  const pickup = hotels?.find((hotel) => hotel.id === value.pickupHotelId);
  const pickupOptions = (hotels ?? []).filter((hotel) => hotel.active || hotel.id === value.pickupHotelId);
  const sellerReady = !catalog || catalog.status === 'ready';
  const sellers = sellerReady ? (hotels ?? []).filter((hotel) => hotel.active && isHotelSellerAllowed(catalog?.sellerHotelIds, hotel.id)) : [];
  const sellerUnavailable = sellerReady && !loading && !error && Boolean(value.sellerHotelId) &&
    !sellers.some(({ id }) => id === value.sellerHotelId);
  const money = (amount: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(amount / 100);
  const chooseSellerMode = (mode: 'direct' | 'hotel') => {
    if (mode === sellerMode) return;
    setSellerMode(mode); setMissingHotel(false);
    onChange({ ...value, sellerHotelId: '', commissionMethod: '' });
  };
  const chooseSeller = (hotel: Counterparty) => {
    onChange({ ...value, sellerHotelId: hotel.id });
    setMissingHotel(false);
  };
  const choosePickup = (mode: 'hotel' | 'other') => {
    if (mode === pickupMode) return;
    onChange({ ...value, pickupType: mode, pickupHotelId: '', pickupAddress: '' });
    setMissingHotel(false);
  };
  const hotelOptions = (items: Counterparty[]) => items.map((hotel) => ({
    value: hotel.id, label: hotel.active ? hotel.name : `${hotel.name} (inactivo)`, detail: hotel.address,
  }));
  const hotelPlaceholder = loading ? 'Cargando hoteles…' : error ? 'No se pudieron cargar los hoteles' : 'Buscá un hotel…';
  const missing = () => { setMissingHotel(true); document.getElementById('reservation-pickup')?.scrollIntoView({ block: 'start' }); };

  return <div className={`admin-manual-flow${embedded ? ' admin-manual-flow-embedded' : ''}`}>
    <section id="reservation-pickup" className="admin-reservation-section">
       <header className="admin-reservation-section-heading"><h2>03 · Venta y retiro</h2></header>
       <div className="admin-sale-fields">
         <fieldset className="admin-choice-field"><legend>¿Quién realizó la venta?</legend><div className="admin-flow-options"><button type="button" aria-pressed={sellerMode === 'direct'} onClick={() => chooseSellerMode('direct')}>BAFT</button><button type="button" aria-pressed={sellerMode === 'hotel'} onClick={() => chooseSellerMode('hotel')}>Hotel</button></div></fieldset>
         <label>Canal de venta<select aria-label="Canal de venta" value={value.channel} onChange={(e) => onChange({ ...value, channel: e.target.value as ReservationOperationsInput['channel'] })}>{salesChannels.map((channel) => <option key={channel.value} value={channel.value}>{channel.label}</option>)}{!salesChannels.some((channel) => channel.value === String(value.channel)) && <option value={value.channel}>{salesChannelLabel(value.channel)}</option>}</select></label>
         {sellerMode === 'hotel' && <div className="admin-flow-hotel">
            <label>Hotel<AdminCatalogSelect label="Hotel que realizó la venta" value={value.sellerHotelId} valueLabel={seller?.name}
              placeholder={catalog?.status === 'loading' ? 'Cargando hoteles de la excursión…' : hotelPlaceholder}
              options={hotelOptions(sellers)} disabled={loading || error || !sellerReady || !sellers.length}
              required onValueChange={(id) => { const hotel = sellers.find((item) => item.id === id); if (hotel) chooseSeller(hotel); }} onInvalid={() => setMissingHotel(true)} /></label>
           <label>Medio de pago de la reserva<select aria-label="Medio de pago de la reserva" value={value.commissionMethod} required onChange={(e) => onChange({ ...value, commissionMethod: e.target.value as ReservationOperationsInput['commissionMethod'] })}><option value="">Seleccioná</option><option value="cash">Pesos / efectivo</option><option value="transfer">Transferencia / depósito</option><option value="card">Tarjeta de crédito</option></select></label>
          <input className="admin-date-validation" aria-hidden="true" tabIndex={-1} value={value.sellerHotelId} onChange={() => {}} required onInvalid={(e) => { e.preventDefault(); missing(); }} />
          {(loading || catalog?.status === 'loading') && <p role="status">Cargando hoteles…</p>}
          {catalog?.status === 'error' && <p role="alert">No se pudo cargar la lista de la excursión. <button type="button" onClick={catalog.retry}>Reintentar</button></p>}
          {!loading && !error && sellerReady && !sellers.length && <p>{catalog?.sellerHotelIds
            ? 'No hay hoteles vendedores activos confirmados para esta excursión.'
            : 'No hay hoteles activos cargados. Creá o activá un hotel en Hoteles para seleccionarlo.'}</p>}
          {sellerUnavailable && <p role="alert">El hotel elegido ya no está disponible para esta excursión. Elegí otro hotel o seleccioná BAFT.</p>}
        </div>}
      </div>
      {error && <p role="alert">No se pudieron cargar los hoteles. Podés reintentar sin perder lo ingresado. <button type="button" onClick={retry}>Reintentar</button></p>}
      {missingHotel && sellerMode === 'hotel' && !value.sellerHotelId && <p role="alert">Seleccioná el hotel vendedor antes de continuar.</p>}
      {missingHotel && pickupMode === 'hotel' && !value.pickupHotelId && <p role="alert">Seleccioná el hotel de retiro antes de continuar.</p>}
      <div className="admin-pickup-fields">
        <div className="admin-pickup-location">
          <fieldset className="admin-choice-field"><legend>Punto de retiro</legend><div className="admin-flow-options"><button type="button" aria-pressed={pickupMode === 'hotel'} onClick={() => choosePickup('hotel')}>Hotel</button><button type="button" aria-pressed={pickupMode === 'other'} onClick={() => choosePickup('other')}>Otro</button></div></fieldset>
           {pickupMode === 'hotel' && <label>Hotel de retiro<AdminCatalogSelect label="Hotel de retiro" value={value.pickupHotelId} placeholder={hotelPlaceholder} options={hotelOptions(pickupOptions)} disabled={loading || error || !pickupOptions.length} required onValueChange={(id) => { const hotel = pickupOptions.find((item) => item.id === id); if (hotel) { onChange({ ...value, pickupType: 'hotel', pickupHotelId: hotel.id, pickupAddress: hotel.address }); setMissingHotel(false); } }} /></label>}
          {pickupMode !== 'other' ? <div className="admin-flow-selected"><strong>{pickup?.name || 'Seleccioná el hotel para completar el retiro'}</strong><p>{value.pickupAddress || 'Dirección a confirmar'}</p><input className="admin-date-validation" aria-hidden="true" tabIndex={-1} value={value.pickupHotelId} onChange={() => {}} required onInvalid={(e) => { e.preventDefault(); missing(); }} /></div> : <label>Punto de encuentro (opcional)<Input aria-label="Punto de encuentro" placeholder="Dirección o lugar de encuentro" value={value.pickupAddress} onChange={(e) => onChange({ ...value, pickupAddress: e.target.value })} /></label>}
        </div>
        <div className="admin-pickup-time"><label htmlFor="reservation-pickup-time">Horario de retiro</label><AdminTimePicker id="reservation-pickup-time" label="Horario de retiro" appearance="field" value={value.pickupTime} onValueChange={(pickupTime) => onChange({ ...value, pickupTime })} /><p className="admin-caption">Formato de 24 horas. Si todavía no lo conocés, queda a confirmar.</p></div>
      </div>
    </section>
    {!embedded && <aside className="admin-flow-summary" aria-label="Resumen de venta y retiro"><h3>Resumen de la reserva</h3><p>Venta: <strong>{sellerMode === 'hotel' ? seller?.name || 'Hotel por seleccionar' : 'BAFT'}</strong> · {salesChannelLabel(value.channel)}</p><p>Retiro: <strong>{pickup?.name || value.pickupAddress || 'A confirmar'}</strong> · {value.pickupTime || 'Horario a confirmar'}</p><p>Total <strong>{money(total)}</strong></p></aside>}
  </div>;
}
