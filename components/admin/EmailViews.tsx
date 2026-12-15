'use client';

import { useEffect, useState } from 'react';
import { BarChart3, CalendarDays, ChevronLeft, ChevronRight, Inbox, Layers, Search, SlidersHorizontal, X } from 'lucide-react';
import { adminDateLabel, argentinaDateKey } from '@/lib/admin/dates';
import { clearFilters, deliveryLabels, mailDay, mailKinds, shiftDay, type MailFilters } from '@/lib/admin/mailbox';
import type { EmailQueueJob } from '@/lib/admin/email-queue';
import { operationsFetch } from '@/lib/operations/client';
import AdminDatePicker from './AdminDatePicker';
import { salesChannelLabel, salesChannelValues } from '@/lib/admin/sales-channels';

const channelOptions = Object.fromEntries([...salesChannelValues, ''].map(key => {
  const label = salesChannelLabel(key);
  return [label, label];
}));

export const mailScreens = [
  { id: 'inbox', label: 'Bandeja', icon: Inbox },
  { id: 'calendar', label: 'Calendario', icon: CalendarDays },
  { id: 'activity', label: 'Resumen', icon: BarChart3 },
] as const;
export type MailScreen = typeof mailScreens[number]['id'];

export function MailFiltersBar({ draft, search, filters, change, grouped, group, input }: {
  draft: string; search: (v: string) => void; filters: MailFilters; change: (v: MailFilters) => void;
  grouped: boolean; group: () => void; input: React.RefObject<HTMLInputElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const count = Object.keys(clearFilters).filter(k => k !== 'field' && filters[k as keyof MailFilters]).length;
  const field = (key: keyof MailFilters, label: string, values: Record<string, string>) =>
    <label>{label}<select value={filters[key]} onChange={event => change({ ...filters, [key]: event.target.value })}>
      {key !== 'field' && <option value="">Cualquiera</option>}
      {Object.entries(values).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select></label>;
  return <>
    <div className="mail-toolbar">
      <div className="mail-search">
        <Search size={17}/>
        <input type="search" ref={input} aria-label="Buscar por reserva, pasajero, excursión, teléfono o email" maxLength={254}
          value={draft} onChange={e => search(e.target.value)} placeholder="Reserva, pasajero, excursión, teléfono o email"/>
      </div>
      <button className="mail-tool" aria-expanded={open} aria-label="Filtros" onClick={() => setOpen(!open)}>
        <SlidersHorizontal size={16}/><span>Filtros</span>{!!count && <b>{count}</b>}
      </button>
      <button className="mail-tool" aria-pressed={grouped} aria-label="Agrupar por reserva" title={grouped ? 'Agrupar por fecha' : 'Agrupar por reserva'} onClick={group}>
        <Layers size={16}/><span>{grouped ? 'Por reserva' : 'Por fecha'}</span>
      </button>
    </div>
    {open && <div className="mail-filters">
      {field('type', 'Comunicación', Object.fromEntries(Object.values(mailKinds).map(v => [v, v])))}
      {field('receipt', 'Entrega', { ...deliveryLabels, none: 'Sin acuse' })}
      {field('contact', 'Destinatario', { customer: 'Cliente externo', baft: 'Cliente con email BAFT', missing: 'Titular sin email' })}
      {field('channel', 'Canal de venta', channelOptions)}
      {field('origin', 'Origen', { Manual: 'Manual', Vendedor: 'Vendedor', Web: 'Web' })}
      {field('field', 'Fecha de', { Envío: 'Envío', Compra: 'Compra', Salida: 'Salida' })}
      <div>Día<AdminDatePicker aria-label="Filtrar por día" value={filters.day} onValueChange={day => change({ ...filters, day })}/></div>
    </div>}
    {!!count && <div className="mail-applied">
      {[filters.day && `${filters.field}: ${adminDateLabel(filters.day)}`, filters.type, filters.channel, filters.origin && `Origen: ${filters.origin}`,
        filters.receipt && (deliveryLabels[filters.receipt as keyof typeof deliveryLabels] || 'Sin acuse'),
        ({ customer: 'Cliente externo', baft: 'Email BAFT', missing: 'Sin email' } as Record<string, string>)[filters.contact]]
        .filter(Boolean).map(v => <span key={v}>{v}</span>)}
      <button onClick={() => change(clearFilters)}><X size={14}/>Limpiar filtros</button>
    </div>}
  </>;
}

export function longDay(day: string, month = false) {
  if (!day) return 'Sin fecha';
  const date = new Date(`${day}T12:00:00Z`);
  const text = date.toLocaleDateString('es-AR', { timeZone: 'UTC', month: 'long', year: 'numeric', ...(!month && { weekday: 'long', day: 'numeric' }) });
  return text[0].toUpperCase() + text.slice(1);
}

export function MailCalendar({ jobs, days, date, week, select, toggle, loading, partial }: {
  jobs: EmailQueueJob[]; days: string[]; date: string; week: boolean; select: (v: string) => void; toggle: () => void; loading: boolean;
  partial: boolean;
}) {
  const today = argentinaDateKey();
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const key = mailDay(job.nextAttemptAt);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const peak = Math.max(1, ...counts.values());
  function move(dir: number) {
    select(week ? shiftDay(date, dir * 7) : new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1 + dir, 1)).toISOString().slice(0, 10));
  }
  return <section className="mail-calendar" aria-label="Calendario de envíos">
    <header>
      <button className="mail-tool" aria-label="Anterior" onClick={() => move(-1)}><ChevronLeft size={16}/></button>
      <h2>{week ? `${adminDateLabel(days[0])} – ${adminDateLabel(days[6])}` : longDay(date, true)}</h2>
      <button className="mail-tool" aria-label="Siguiente" onClick={() => move(1)}><ChevronRight size={16}/></button>
      <button className="mail-tool" onClick={() => select(today)}>Hoy</button>
      <button className="mail-tool" onClick={toggle}>{week ? 'Ver mes' : 'Ver semana'}</button>
    </header>
    <div className="mail-days">
      {['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'].map(label => <b key={label}>{label}</b>)}
      {days.map(day => {
        const count = counts.get(day) ?? 0;
        return <button key={day} aria-pressed={date === day} aria-current={day === today ? 'date' : undefined}
          aria-label={`${adminDateLabel(day)} · ${count} ${count === 1 ? 'envío' : 'envíos'}`} data-out={!week && day.slice(0, 7) !== date.slice(0, 7)}
          onClick={() => select(day)}>
          {Number(day.slice(-2))}
          {count > 0 && <span>{count}<em>{count === 1 ? ' envío' : ' envíos'}</em></span>}
          {!!count && <i style={{ width: `${Math.max(5, count / peak * 100)}%` }}/>}
        </button>;
      })}
    </div>
    <footer>{loading ? 'Consultando agenda…' : partial ? `Agenda parcial · ${jobs.length} envíos cargados. Cargá más al final de la lista.` :
      `${jobs.filter(job => week || mailDay(job.nextAttemptAt).startsWith(date.slice(0, 7))).length} envíos previstos este ${week ? 'período' : 'mes'}`} · Incluye reintentos · Hora argentina</footer>
  </section>;
}

export function MailActivity({ revision, select }: { revision: string | null; select: (day: string) => void }) {
  const [period, setPeriod] = useState(7);
  const [rows, setRows] = useState<Array<{ day: string; count: number }>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    operationsFetch<Array<{ day: string; count: number }>>('/api/admin/emails/monitor?activity=1', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setRows(data); setError(false); } })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [revision]);
  const days = rows?.slice(-period) || [];
  const peak = Math.max(...days.map(d => d.count), 1);
  return <section className="mail-activity">
    <header><h2>Actividad de envíos</h2>
      {[7, 15, 30].map(n => <button key={n} className="mail-tool" onClick={() => setPeriod(n)} aria-pressed={n === period}>{n} días</button>)}
    </header>
    {error && <p role="alert">No se pudo actualizar la actividad. Volvé a actualizar.</p>}
    {!rows && !error && <div className="h-48 motion-safe:animate-pulse bg-slate-50"/>}
    {rows && <>
      <p><strong>{days.reduce((sum, d) => sum + d.count, 0)}</strong> correos aceptados por Resend</p>
      <div className="mail-chart">
        {days.map(({ day, count }) => <button key={day} aria-label={`${adminDateLabel(day)} · ${count} aceptados`} onClick={() => select(day)}>
          <b>{count}</b><i style={{ height: `${Math.max(1, count / peak * 78)}%` }}/><span>{adminDateLabel(day).slice(0, 5)}</span>
        </button>)}
      </div>
      <footer>Hora argentina · Elegí un día para consultar sus correos.</footer>
    </>}
  </section>;
}
