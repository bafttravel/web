'use client';

import { useState } from 'react';
import type { Reservation } from '@/components/landing-reserva/types';
import AdminDatePicker from '@/components/admin/AdminDatePicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type ItineraryPreview = {
  revision: string;
  total: number;
  balance: number;
  beforeTotal: number;
  beforeBalance: number;
  currency: string;
  requiresSeats: boolean;
  available: string[];
  defaultSeats: string[];
};

export default function ReservationItineraryEditor({ reservation, submit, onClose }: {
  reservation: Reservation;
  submit: (payload: Record<string, unknown>) => Promise<ItineraryPreview>;
  onClose: () => void;
}) {
  const previousMinors = reservation.peopleMinors ?? 0;
  const [date, setDate] = useState(reservation.date);
  const [adults, setAdults] = useState(String(reservation.peopleAdults ?? reservation.people - previousMinors));
  const [minors, setMinors] = useState(String(previousMinors));
  const [removed, setRemoved] = useState<number[]>([]);
  const [seats, setSeats] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<ItineraryPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const people = Number(adults) + Number(minors);
  const passengers = reservation.passengerDetails ?? [];
  const decreasing = people < reservation.people;
  const canPreview = people >= 1 && people <= 50 && Number.isInteger(people)
    && Number(adults) >= 0 && Number(minors) >= 0
    && (date !== reservation.date || people !== reservation.people || Number(minors) !== previousMinors);

  const money = (cents: number, currency: string) => /^[A-Z]{3}$/i.test(currency)
    ? new Intl.NumberFormat('es-AR', { style: 'currency', currency }).format(cents / 100)
    : `${(cents / 100).toFixed(2)} ${currency}`;

  async function save(commit: boolean) {
    setError('');
    setBusy(true);
    try {
      const result = await submit({
        itinerary: { date, adults: Number(adults), minors: Number(minors), removePassengerIndices: removed,
          ...(commit ? { revision: preview?.revision, seats } : { preview: true }) },
        note: note.trim() || undefined,
      });
      if (!commit) {
        setPreview(result);
        setSeats(result.defaultSeats);
      }
    } catch (error) {
      setPreview(null);
      setError(error instanceof Error ? error.message : 'No pudimos actualizar el viaje.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="space-y-3 rounded-lg border p-3" onSubmit={(event) => { event.preventDefault(); void save(Boolean(preview)); }}>
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="space-y-1 text-sm">Fecha de salida<AdminDatePicker aria-label="Nueva fecha de salida" value={date === 'sin-fecha' ? '' : date} onValueChange={(value) => { setDate(value || 'sin-fecha'); setPreview(null); }} disabled={busy} /></label>
      <label className="space-y-1 text-sm">Adultos<Input type="number" min={0} max={50} step={1} value={adults} disabled={busy} onChange={(event) => { setAdults(event.target.value); setRemoved([]); setPreview(null); }} /></label>
      <label className="space-y-1 text-sm">Menores<Input type="number" min={0} max={50} step={1} value={minors} disabled={busy} onChange={(event) => { setMinors(event.target.value); setRemoved([]); setPreview(null); }} /></label>
    </div>
    {decreasing && passengers.length > 0 && <fieldset className="space-y-1 text-sm">
      <legend>Fichas de acompañantes a quitar</legend>
      {passengers.map((passenger, index) => <label key={index} className="flex items-center gap-2">
        <input type="checkbox" disabled={busy} checked={removed.includes(index)} onChange={(event) => {
          setRemoved(event.target.checked ? [...removed, index] : removed.filter((item) => item !== index));
          setPreview(null);
        }} />
        {[passenger.firstName, passenger.lastName].filter(Boolean).join(' ') || `Acompañante ${index + 1}`}
      </label>)}
    </fieldset>}
    <label className="block text-sm">Motivo (opcional)<Input maxLength={500} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} /></label>
    {preview && <div className="space-y-2 rounded-md bg-slate-50 p-3 text-sm" aria-live="polite">
      <p>Pasajeros: {reservation.people} → <strong>{people}</strong></p>
      <p>Total: {money(preview.beforeTotal, preview.currency)} → <strong>{money(preview.total, preview.currency)}</strong></p>
      <p>Saldo: {money(preview.beforeBalance, preview.currency)} → <strong>{money(Math.abs(preview.balance), preview.currency)}{preview.balance < 0 && ' a favor'}</strong></p>
      {preview.requiresSeats && <fieldset className="flex flex-wrap gap-2">
        <legend>Butacas disponibles ({seats.length} de {people})</legend>
        {preview.available.map((seat) => <label className="rounded border px-2 py-1" key={seat}>
          <input type="checkbox" className="mr-1" checked={seats.includes(seat)} disabled={busy || (seats.length >= people && !seats.includes(seat))}
            onChange={(event) => setSeats(event.target.checked ? [...seats, seat] : seats.filter((item) => item !== seat))} />
          {seat}
        </label>)}
      </fieldset>}
    </div>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    <div className="flex gap-2">
      <Button type="submit" size="sm" disabled={busy || !canPreview || Boolean(preview?.requiresSeats && seats.length !== people)}>
        {busy ? 'Procesando…' : preview ? 'Guardar cambios del viaje' : 'Revisar cambios'}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
    </div>
  </form>;
}
