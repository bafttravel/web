'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell, Building2, CheckSquare, ChevronDown, Ellipsis, Inbox, Mail, RotateCw, Send, Square, Ticket, X, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { adminDateLabel, adminTimeLabel, argentinaDateKey, dateOnly } from '@/lib/admin/dates';
import { emailQueueTabs, type EmailQueueAction, type EmailQueueActionResult, type EmailQueueJob, type EmailQueueList, type EmailQueueQuery, type EmailQueueView } from '@/lib/admin/email-queue';
import { calendarRange, clearFilters, mailDate, mailDay, mailKinds, matchesMail, shiftDay, type MailFilters } from '@/lib/admin/mailbox';
import { operationsFetch } from '@/lib/operations/client';
import { canCancelEmailJob } from '@/lib/sales/email-jobs';
import { isCorporateEmail } from '@/lib/reservas/customer-contact';
import { EmailMonitor } from './EmailMonitor';
import { EmailDrawer, mailStatus } from './EmailDrawer';
import { longDay, MailActivity, MailCalendar, MailFiltersBar, mailScreens, type MailScreen } from './EmailViews';
import './mailbox.css';

export type EmailQueueLoader = (query: EmailQueueQuery) => Promise<EmailQueueList>;
export type EmailQueuePerformer = (action: EmailQueueAction) => Promise<EmailQueueActionResult>;

const loadEmailQueue: EmailQueueLoader = ({ view, search, cursor, reservationId, range }) => {
  const params = new URLSearchParams({ view, ...(search && { q: search }), ...(cursor && { cursor }), ...(reservationId && { reservationId }),
    ...(range && { range: range.field, from: range.from, until: range.until }) });
  return operationsFetch(`/api/admin/emails?${params}`);
};

const postEmailAction: EmailQueuePerformer = async action => {
  const post: EmailQueuePerformer = body => operationsFetch('/api/admin/emails', { method: 'POST', body: JSON.stringify(body) });
  if (action.action !== 'cancel' || action.jobIds.length <= 1000) return post(action);
  const totals = { cancelled: 0, skipped: 0, failed: 0 };
  for (let start = 0; start < action.jobIds.length; start += 1000) {
    const jobIds = action.jobIds.slice(start, start + 1000);
    const result = await post({ action: 'cancel', jobIds }).catch(() => ({ failed: jobIds.length } as EmailQueueActionResult));
    totals.cancelled += result.cancelled ?? 0;
    totals.skipped += result.skipped ?? 0;
    totals.failed += result.failed ?? 0;
  }
  return totals;
};

type RequestAction = EmailQueueAction | { action: 'retries'; jobIds: string[] };
type Confirmation = { action: RequestAction; job?: EmailQueueJob; code?: string };
type Preferences = { screen: MailScreen; view: EmailQueueView; search: string; filters: MailFilters; grouped: boolean; date: string; week: boolean; compact: boolean };

function MailRow({ job, open, selected, check, ask, disabled }: {
  job: EmailQueueJob; open: () => void; selected: boolean; check: () => void;
  ask: (action: RequestAction, job: EmailQueueJob) => void; disabled: boolean;
}) {
  const p = job.passenger;
  const kind = mailKinds[job.type] || 'Correo';
  const Icon = kind === 'Voucher' ? Ticket : job.type.startsWith('cliente_') ? Mail : Bell;
  const internal = job.type.startsWith('cliente_') && isCorporateEmail(job.to);
  const name = p?.name || job.to || 'Sin destinatario';
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const when = mailDate(job);
  return <li className="mail-row" data-selected={selected}>
    <div>{canCancelEmailJob(job.status) && <input type="checkbox" checked={selected} onChange={check}
      aria-label={`Seleccionar ${kind} para ${job.to}, reserva ${job.reservationCode || 'sin código'}`}/>}</div>
    <button className="mail-open" onClick={open} aria-label={`Ver detalle · ${kind} · ${job.reservationCode || name}`}>
      <span className="mail-avatar" data-color={name.charCodeAt(0) % 5}>{initials}</span>
      <span className="mail-person"><b title={name}>{name}</b>
        <small title={job.to}>{internal && <Building2 aria-label="Destino interno BAFT" size={13}/>}{p?.name ? job.to : kind}</small>
      </span>
      <span className="mail-trip"><b>{job.reservationCode ? `#${job.reservationCode}` : 'Sin reserva'}</b><small title={p?.excursion}>{p?.excursion || '—'}</small></span>
      <span className="mail-kind"><Icon size={15}/>{kind}{dateOnly(p?.departure) && <small> · Sale {adminDateLabel(p?.departure).slice(0, 5)}</small>}</span>
      <span className="mail-departure">{p?.departure ? adminDateLabel(p.departure) : '—'}</span>
      <span className="mail-when">{when ? adminTimeLabel(when) : '—'}<small>{when && adminDateLabel(mailDay(when))}</small></span>
      <span className="mail-status" data-status={job.receipt?.status || job.status}>{mailStatus(job)}</span>
    </button>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild><button className="mail-more" aria-label={`Acciones de ${kind} ${job.reservationCode || ''}`}><Ellipsis size={18}/></button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={open}><Mail/>Ver detalle</DropdownMenuItem>
        {job.reservationId && <DropdownMenuItem asChild><Link href={`/admin/ventas/${encodeURIComponent(job.reservationId)}`}>Abrir reserva</Link></DropdownMenuItem>}
        {job.status === 'pending' && <DropdownMenuItem disabled={disabled} onSelect={() => ask({ action: 'sendNow', jobId: job.id }, job)}><Send/>Enviar ahora</DropdownMenuItem>}
        {job.status === 'failed' && <DropdownMenuItem disabled={disabled} onSelect={() => ask({ action: 'retry', jobId: job.id }, job)}><RotateCw/>Reintentar</DropdownMenuItem>}
        {canCancelEmailJob(job.status) && <DropdownMenuItem variant="destructive" onSelect={() => ask({ action: 'cancel', jobIds: [job.id] }, job)}><XCircle/>Cancelar envío</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  </li>;
}

export default function EmailQueueManager({ loader = loadEmailQueue, performer = postEmailAction, reservationId, initialView = 'queue' }: {
  loader?: EmailQueueLoader; performer?: EmailQueuePerformer; reservationId?: string; initialView?: EmailQueueView;
}) {
  const live = loader === loadEmailQueue;
  const [prefs, setPrefs] = useState<Preferences>(() => ({ view: initialView, search: '', filters: clearFilters,
    grouped: false, screen: 'inbox', week: false, date: argentinaDateKey(), compact: false }));
  const { view, filters, screen, search, date, week, grouped } = prefs;
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<{ key: string; list: EmailQueueList }>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [details, setDetails] = useState<EmailQueueJob | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [acting, setActing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sequence = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const calendar = screen === 'calendar';
  const { from, until, days } = calendarRange(date, week);
  const sentDay = !reservationId && view === 'sent' && filters.field === 'Envío' && filters.day && /^\d{4}-\d\d-\d\d$/.test(filters.day) ? filters.day : '';
  const range: EmailQueueQuery['range'] = calendar ? { from, until, field: 'nextAttemptAt' }
    : sentDay ? { from: sentDay, until: shiftDay(sentDay, 1), field: 'sentAt' } : undefined;
  const exact = !reservationId && !range && /^#?\d{6}$/.test(search.trim()) ? search.trim() : '';
  const key = JSON.stringify({ view: calendar ? 'queue' : view, search: exact, reservationId, range });
  const list = result?.key === key ? result.list : null;
  const scanning = !!(search && !exact || Object.keys(clearFilters).some(k => k !== 'field' && filters[k as keyof MailFilters]));
  const batches = calendar || scanning ? 5 : 1;

  useEffect(() => {
    const saved = window.history.state?.baftMail;
    if (saved?.url === location.href) setPrefs(saved.prefs);
    setReady(true);
  }, []);
  useEffect(() => {
    if (ready) history.replaceState({ ...history.state, baftMail: { url: location.href, prefs } }, '');
  }, [prefs, ready]);

  function update(changes: Partial<Preferences>) {
    setPrefs(prev => ({ ...prev, ...changes }));
    setSelection([]); setCollapsed([]);
  }
  function jump(next: EmailQueueView, day = '', receipt = '') {
    update({ view: next, screen: 'inbox', search: '', filters: { ...clearFilters, day, receipt } });
  }

  const load = useCallback(async (refresh = false, append?: EmailQueueList) => {
    if (!ready) return;
    if (refresh) setRevision(new Date().toISOString());
    const request = ++sequence.current;
    setError('');
    if (screen === 'activity') { setLoading(false); return; }
    setLoading(true);
    const query: EmailQueueQuery = JSON.parse(key);
    try {
      let fresh = await loader({ ...query, cursor: append?.nextCursor ?? undefined });
      const loaded = [...(append?.jobs ?? []), ...fresh.jobs];
      for (let i = 1; i < batches && fresh.nextCursor; i++) {
        if (request !== sequence.current) return;
        const more = await loader({ ...query, cursor: fresh.nextCursor });
        if (more.nextCursor === fresh.nextCursor) throw new Error('La lista cambió. Volvé a actualizar.');
        loaded.push(...more.jobs);
        fresh = more;
      }
      if (request === sequence.current) {
        setExpanded(!!append);
        setResult({ key, list: { ...fresh, jobs: [...new Map(loaded.map(j => [j.id, j])).values()] } });
      }
    } catch (e) {
      if (request === sequence.current) setError(e instanceof Error ? e.message : 'No pudimos cargar los correos.');
    } finally { if (request === sequence.current) setLoading(false); }
  }, [ready, key, screen, batches, loader]);

  useEffect(() => {
    const pending = sequence;
    const timer = setTimeout(() => void load(), exact ? 250 : 0);
    return () => { clearTimeout(timer); pending.current++; };
  }, [load, exact]);
  useEffect(() => {
    if (acting || selection.length || details || confirmation || loading || expanded) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !document.querySelector('[role=dialog]')) void load(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [load, acting, selection.length, details, confirmation, loading, expanded]);

  const { jobs, groups } = useMemo(() => {
    const jobs = (list?.jobs ?? []).filter(job => calendar ? mailDay(job.nextAttemptAt) === date : matchesMail(job, filters, exact ? '' : search));
    const ascending = calendar || view === 'queue';
    jobs.sort((a,b) => (ascending ? 1 : -1) * (mailDate(a) || '').localeCompare(mailDate(b) || ''));
    const groups = new Map<string, EmailQueueJob[]>();
    for (const job of jobs) {
      const group = grouped && !calendar ? `Reserva ${job.reservationCode || 'sin código'}` : longDay(mailDay(mailDate(job)));
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(job);
    }
    return { jobs, groups };
  }, [list, calendar, date, filters, exact, search, grouped, view]);
  const selectable = [...groups].flatMap(([title, rows]) => collapsed.includes(title) ? [] : rows.filter(job => canCancelEmailJob(job.status)).map(job => job.id));
  const selected = selectable.filter(id => selection.includes(id));
  const allSelected = selected.length > 0 && selected.length === selectable.length;
  const disabled = acting || !result?.list.sendingAvailable;
  const reservation = list?.reservation;
  const ask = (action: RequestAction, job?: EmailQueueJob, code?: string) => {
    opener.current = document.activeElement as HTMLElement;
    setConfirmation({ action, job, code });
  };
  async function execute(action: RequestAction) {
    if (acting) return;
    setActing(true);
    try {
      if (action.action === 'retries') {
        let failed = 0;
        for (const jobId of action.jobIds) {
          try { await performer({ action: 'retry', jobId }); } catch { failed++; }
        }
        if (failed) toast.error(`${failed} correos requieren revisión.`);
        else toast.success('Se procesaron los reintentos.');
      } else {
        const response = await performer(action);
        if (action.action === 'cancel') {
          if (response.cancelled) toast.success(response.cancelled === 1 ? 'Se canceló el envío.' : `Se cancelaron ${response.cancelled} envíos.`);
          if (response.skipped) toast.info(`Correos omitidos por cambio de estado: ${response.skipped}.`);
          if (response.failed) toast.error(`No se pudieron cancelar ${response.failed} correos.`);
        } else toast.success(response.deferred ? 'El voucher conserva la programación de la salida.' : 'Correo aceptado por Resend.');
      }
      setSelection([]);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No pudimos completar la acción.'); }
    finally { setActing(false); setConfirmation(null); setDetails(null); await load(true); }
  }
  function restoreFocus(event: Event) {
    event.preventDefault();
    if (opener.current?.isConnected) opener.current.focus();
    else input.current?.focus();
  }
  const action = confirmation?.action;
  const cancel = action?.action === 'cancel';
  const retry = action?.action === 'retry' || action?.action === 'retries';
  const count = action && 'jobIds' in action ? action.jobIds.length : 1;

  return <div className="mail-center" data-compact={prefs.compact && screen === 'inbox'} data-grouped={grouped}>
    <EmailMonitor revision={revision} live={live && !reservationId} refresh={() => void load(true)} loading={loading}
      disabled={acting} jump={jump} compact={prefs.compact} toggleCompact={screen === 'inbox'
        ? () => setPrefs(prev => ({ ...prev, compact: !prev.compact })) : undefined}/>
    {result && !result.list.sendingAvailable && <p role="status" className="mail-caution">El envío no está disponible. Podés gestionar los pendientes.</p>}
    {reservationId && <Link className="underline" href="/admin/emails">Ver todos los correos</Link>}
    <div className="mail-sheet">
      {!reservationId && <nav className="mail-tabs" aria-label="Vistas de correos">
        {mailScreens.filter(s => live || s.id !== 'activity').map(({ id, label, icon: Icon }) =>
          <button key={id} aria-pressed={screen === id} onClick={() => update({ screen: id })}><Icon size={16}/>{label}</button>)}
      </nav>}
      {screen === 'activity' ? <MailActivity revision={revision} select={day => jump('sent', day)}/> : <>
        {calendar ? <MailCalendar date={date} days={days} jobs={list?.jobs || []} loading={loading} week={week} partial={!!list?.nextCursor}
          select={value => update({ date: value })} toggle={() => update({ week: !week })}/> :
          <>
            <MailFiltersBar draft={search} input={input} search={s => update({ search: s })} filters={filters}
              change={v => update({ filters: v, ...(v.receipt && { view: 'sent' as const }) })} grouped={grouped} group={() => update({ grouped: !grouped })}/>
            <nav className="mail-states" aria-label="Estados de correo">
              {emailQueueTabs.map(tab => <button key={tab.id} aria-label={tab.label} aria-current={view === tab.id ? 'page' : undefined}
                onClick={() => update({ view: tab.id, filters: { ...filters, receipt: '' } })}>
                {tab.id === 'problems' ? <><span>Con problema</span><span>Fallos</span></> : tab.label}
                {view === tab.id && list && <b>{jobs.length}{list.nextCursor && '+'}</b>}
              </button>)}
            </nav>
          </>}
        {reservation && <section className="mail-scope">
          <h3>Reserva {reservation.code}</h3><span>{reservation.excursion}</span>
          <Link href={`/admin/ventas/${encodeURIComponent(reservation.id)}`}>Abrir reserva</Link>
          {!!reservation.cancellableJobIds.length && <button disabled={acting} onClick={() => ask({ action: 'cancel', jobIds: reservation.cancellableJobIds }, undefined, reservation.code)}>
            Cancelar pendientes de la reserva ({reservation.cancellableJobIds.length})</button>}
        </section>}
        {error && <div className="mail-caution" role="alert">{error} <button className="underline" onClick={() => void load(true)}>Reintentar consulta</button></div>}
        <section aria-label="Listado de correos" aria-busy={loading}>
          {loading && !list && <div className="space-y-3 p-5 motion-safe:animate-pulse" role="status"><span className="sr-only">Cargando correos…</span>
            {[0,1,2,3].map(i => <div key={i} className="h-10 rounded-lg bg-slate-100"/>)}</div>}
          {list && !loading && !jobs.length && <div className="mail-empty"><Inbox size={30}/>
            <strong>{list.nextCursor ? 'Sin coincidencias en este tramo' : calendar ? `Sin envíos para el ${adminDateLabel(date)}` : 'No hay correos en esta vista'}</strong>
            {!calendar && (search || scanning) && <button onClick={() => jump(view)}>Limpiar búsqueda y filtros</button>}
          </div>}
          {!!jobs.length && <>
            <div className="mail-columns">
              <button aria-label={allSelected ? 'Quitar selección' : 'Seleccionar correos visibles'} disabled={!selectable.length}
                onClick={() => setSelection(allSelected ? [] : selectable)}>{allSelected ? <CheckSquare size={16}/> : <Square size={16}/>}</button>
              <span>Pasajero y destino</span><span>Reserva y excursión</span><span>Tipo</span><span className="mail-departure">Salida</span>
              <span>Envío</span><span>Estado</span>
            </div>
            {[...groups].map(([title, rows]) => <div key={title}>
              <button className="mail-group" aria-expanded={!collapsed.includes(title)} onClick={() => {
                setCollapsed(prev => prev.includes(title) ? prev.filter(k => k !== title) : [...prev, title]);
                setSelection(prev => prev.filter(id => !rows.some(r => r.id === id)));
              }}><ChevronDown size={14}/>{title}<b>{rows.length}</b></button>
              {!collapsed.includes(title) && <ul>{rows.map(job => <MailRow key={job.id} job={job}
                selected={selected.includes(job.id)} check={() => setSelection(prev => prev.includes(job.id) ? prev.filter(id => id !== job.id) : [...prev, job.id])}
                open={() => { opener.current = document.activeElement as HTMLElement; setDetails(job); }} ask={ask} disabled={disabled}/>)}</ul>}
            </div>)}
          </>}
          {list?.nextCursor && <button className="mail-load" disabled={loading} onClick={() => void load(false, list)}>
            {loading ? 'Cargando…' : calendar ? 'Cargar más envíos de la agenda' : scanning ? `Buscar en más correos · ${list.jobs.length} revisados` : 'Ver más correos'}</button>}
          {!!selected.length && <div className="mail-bulk">
            <button aria-label="Deseleccionar" onClick={() => setSelection([])}><X size={16}/></button>
            <button onClick={() => ask({ action: 'cancel', jobIds: selected })}>Cancelar seleccionados ({selected.length})</button>
            {view === 'problems' && !calendar && <button disabled={disabled} onClick={() => ask({ action: 'retries', jobIds: selected })}>Reintentar seleccionados ({selected.length})</button>}
          </div>}
        </section>
      </>}
    </div>
    {details && <EmailDrawer job={details} live={live} close={() => setDetails(null)} focus={restoreFocus}
      reload={() => { setDetails(null); void load(true); }} actions={canCancelEmailJob(details.status) && <>
        <Button variant="destructive" onClick={() => ask({ action: 'cancel', jobIds: [details.id] }, details)}>Cancelar envío</Button>
        <Button disabled={disabled} onClick={() => ask({ action: details.status === 'failed' ? 'retry' : 'sendNow', jobId: details.id }, details)}>
          {details.status === 'failed' ? 'Reintentar' : 'Enviar ahora'}</Button>
      </>}/>}
    <Dialog open={!!confirmation} onOpenChange={open => { if (!open && !acting) setConfirmation(null); }}>
      <DialogContent showCloseButton={!acting} onCloseAutoFocus={restoreFocus}>
        <DialogHeader>
          <DialogTitle>{cancel ? count === 1 ? 'Cancelar envío' : `Cancelar ${count} envíos` : retry ? `Reintentar ${count === 1 ? 'envío' : `${count} correos`}` : 'Enviar correo ahora'}</DialogTitle>
          <DialogDescription>{cancel ? 'Los correos pendientes o con problema dejarán de enviarse y quedarán en el historial.' :
            'Se verificará el destinatario antes de enviar. Los vouchers futuros mantienen su programación.'}</DialogDescription>
        </DialogHeader>
        {confirmation?.job && <p className="break-all">{mailKinds[confirmation.job.type]} · {confirmation.job.to} · {confirmation.job.reservationCode}</p>}
        {confirmation?.code && <p>Reserva {confirmation.code} · Todas las pestañas</p>}
        <DialogFooter><Button variant="outline" disabled={acting} onClick={() => setConfirmation(null)}>Volver</Button>
          <Button variant={cancel ? 'destructive' : 'default'} disabled={acting} onClick={() => action && void execute(action)}>
            {acting ? 'Procesando…' : cancel ? 'Confirmar cancelación' : retry ? 'Confirmar reintentos' : 'Confirmar envío'}
          </Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
