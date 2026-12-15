'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowRight, CalendarClock, CheckCheck, CircleAlert, ClipboardCheck, MessageCircle, RefreshCw, Rows2, Rows4, Send, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import CustomerEmailPreference from './CustomerEmailPreference';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { adminDateLabel, adminDateTimeLabel, argentinaDateKey } from '@/lib/admin/dates';
import { emailRequestUrl, isCorporateEmail, whatsappOnlyError } from '@/lib/reservas/customer-contact';
import { needsAttention, type EmailOverview, type EmailReviewPage, type ReviewContact, type EmailReviewRow } from '@/lib/admin/email-monitor';
import type { EmailQueueView } from '@/lib/admin/email-queue';
import { deliveryLabels } from '@/lib/admin/mailbox';
import { operationsFetch } from '@/lib/operations/client';

const path = '/api/admin/emails/monitor';

export function ContactEditor({ contact, save, cancel, busy }: {
  contact: ReviewContact; save: (draft: ReviewContact) => Promise<void>; cancel: () => void; busy: boolean;
}) {
  const [draft, setDraft] = useState(contact);
  const changedEmail = draft.customerEmail.trim().toLowerCase() !== contact.customerEmail.trim().toLowerCase();
  const notify = changedEmail && !!draft.customerEmail.trim();
  const invalid = whatsappOnlyError(draft) || (!draft.manual && !draft.customerEmail.trim()) ||
    (changedEmail && isCorporateEmail(draft.customerEmail));
  const unchanged = !changedEmail && draft.customerPhone.trim() === contact.customerPhone && draft.whatsappOnly === contact.whatsappOnly;
  return <form className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3" onSubmit={event => {
    event.preventDefault();
    if (!busy && !invalid && !unchanged) void save(draft);
  }}>
    <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
      <label>Correo del titular
        <Input type="email" autoComplete="off" required={!draft.manual} maxLength={200} value={draft.customerEmail}
          onChange={e => setDraft({ ...draft, customerEmail: e.target.value, whatsappOnly: false })}/>
      </label>
      <label>WhatsApp con código de país
        <Input type="tel" autoComplete="off" maxLength={40} value={draft.customerPhone} placeholder="+54 9 …"
          onChange={e => setDraft({ ...draft, customerPhone: e.target.value })}/>
      </label>
    </fieldset>
    <CustomerEmailPreference {...draft} disabled={busy} onChange={whatsappOnly => setDraft({ ...draft, whatsappOnly })}/>
    {changedEmail && <p className="text-xs text-slate-700">
      {contact.customerEmail && 'Se invalidan los enlaces y envíos pendientes del correo anterior. '}
      {notify && 'Se preparará la confirmación y, si corresponde, el voucher para el nuevo correo.'}
    </p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" size="sm" disabled={busy || !!invalid || unchanged}>
        {busy ? 'Guardando…' : notify ? 'Guardar y preparar envíos' : 'Guardar contacto'}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={cancel}>Cancelar</Button>
    </div>
  </form>;
}

export function Handover({ row, done, disabled }: {
  row: Pick<EmailReviewRow, 'id' | 'code' | 'handover' | 'contact'>; done: () => void; disabled?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (row.handover) return <span className="text-sm text-emerald-800">Entregada por WhatsApp · {adminDateTimeLabel(row.handover.at)} · {row.handover.by}</span>;
  if (!row.contact) return null;
  async function submit() {
    setBusy(true);
    try {
      await operationsFetch(path, { method: 'POST', body: JSON.stringify({ action: 'handover', reservationId: row.id, revision: row.contact!.revision }) });
      toast.success('Entrega registrada en la reserva.');
      setConfirm(false);
      done();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo registrar la entrega.'); }
    finally { setBusy(false); }
  }
  return <>
    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirm(true)}><CheckCheck size={16}/>Entregada por WhatsApp</Button>
    <Dialog open={confirm} onOpenChange={open => { if (!busy) setConfirm(open); }}>
      <DialogContent><DialogHeader><DialogTitle>¿Entregaste la documentación de {row.code}?</DialogTitle>
        <DialogDescription>Se registrarán tu cuenta y la hora de entrega por WhatsApp. Los correos programados siguen activos. Esta acción no envía mensajes.</DialogDescription>
      </DialogHeader><Button disabled={busy} onClick={() => void submit()}>Confirmar entrega por WhatsApp</Button></DialogContent>
    </Dialog>
  </>;
}

function EmailReview({ close, refresh, urgent }: { close: () => void; refresh: () => void; urgent: boolean }) {
  const [page, setPage] = useState<EmailReviewPage>({ scanned: 0, rows: [], cursor: null });
  const [state, setState] = useState<'running' | 'done' | 'failed'>('running');
  const [editing, setEditing] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState(urgent ? 'urgent' : 'all');
  const [search, setSearch] = useState('');
  const groups = [
    { key: 'all', label: 'Todas', rows: page.rows.filter(r => r.issues.length) },
    { key: 'urgent', label: 'Hoy o mañana', rows: page.rows.filter(needsAttention) },
    { key: 'missing', label: 'Sin email', rows: page.rows.filter(r => r.contact && !r.contact.customerEmail.trim()) },
    { key: 'corporate', label: 'Email de BAFT', rows: page.rows.filter(r => r.contact && isCorporateEmail(r.contact.customerEmail)) },
    { key: 'phone', label: 'Revisar teléfono', rows: page.rows.filter(r => r.issues.includes('Revisar teléfono de WhatsApp')) },
    { key: 'handover', label: 'Entregadas por WhatsApp', rows: page.rows.filter(r => r.handover) },
  ];
  const visible = groups.find(group => group.key === filter)!.rows.filter(row =>
    [row.code, row.name, row.excursion, row.contact?.customerEmail, row.contact?.customerPhone].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  async function reload(id: string) {
    refresh();
    try {
      const fresh = await operationsFetch<EmailReviewPage>(`${path}?review=1&reservation=${encodeURIComponent(id)}`);
      setPage(prev => ({ ...prev, rows: prev.rows.flatMap(row => row.id === id ? fresh.rows : [row]) }));
    } catch { setState('failed'); }
  }
  async function save(draft: ReviewContact) {
    setSaving(true);
    setError('');
    try {
      const { customerEmail, customerPhone, whatsappOnly, revision } = draft;
      const result = await operationsFetch<{ warning?: string }>('/api/admin/reservas', {
        method: 'PATCH', body: JSON.stringify({ reservationId: editing, updateContact: { customerEmail, customerPhone, whatsappOnly, revision } }),
      });
      if (result.warning) toast.warning(result.warning);
      else toast.success('Contacto actualizado.');
      await reload(editing);
      setEditing('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el contacto.');
    } finally { setSaving(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    async function scan() {
      let cursor = '';
      do {
        const result: EmailReviewPage = await operationsFetch(`${path}?review=1${cursor}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPage(prev => ({ ...result, scanned: prev.scanned + result.scanned, rows: [...prev.rows, ...result.rows]
          .sort((a, b) => (a.daysUntil ?? Infinity) - (b.daysUntil ?? Infinity) || a.code.localeCompare(b.code)) }));
        cursor = result.cursor ? `&cursor=${encodeURIComponent(result.cursor)}` : '';
      } while (cursor);
      setState('done');
    }
    void scan().catch(() => { if (!controller.signal.aborted) setState('failed'); });
    return () => controller.abort();
  }, []);
  return <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
    <DialogContent showCloseButton={!saving} className="mail-review flex max-h-[92dvh] flex-col gap-3 sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>Revisión de comunicaciones</DialogTitle>
        <DialogDescription>Las salidas más próximas aparecen primero. La revisión no envía mensajes.</DialogDescription>
      </DialogHeader>
      <p role="status" className="text-sm font-medium">{state === 'running' && 'Revisando… '}{page.scanned} reservas revisadas · {groups[0].rows.length} con observaciones</p>
      {state === 'failed' && <p role="alert">Revisión incompleta. Cerrá y volvé a iniciar la consulta.</p>}
      <div className="mail-review-filters flex gap-2 overflow-x-auto">
        {groups.map(group => <Button key={group.key} type="button" size="sm" variant={filter === group.key ? 'default' : 'outline'}
          disabled={!!editing} aria-pressed={filter === group.key} onClick={() => setFilter(group.key)}>
          {group.label} ({group.rows.length})
        </Button>)}
      </div>
      <Input type="search" aria-label="Buscar por reserva" placeholder="Reserva, pasajero, contacto o excursión" value={search}
        disabled={!!editing} onChange={e => setSearch(e.target.value)}/>
      {!visible.length && state === 'done' && <p className="text-sm text-slate-600">No hay observaciones para esta selección.</p>}
      <ul key={filter + search} className="min-h-0 divide-y overflow-y-auto px-1">{visible.map(row => {
        const days = row.daysUntil;
        const contact = row.contact;
        const request = contact && !contact.whatsappOnly && (!contact.customerEmail || isCorporateEmail(contact.customerEmail))
          ? emailRequestUrl(contact) : null;
        return <li key={row.id} className="space-y-2 py-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Link className="font-semibold text-indigo-700 underline" href={`/admin/ventas/${encodeURIComponent(row.id)}`}>Reserva {row.code}</Link>
            <span className="text-slate-600">{row.date && adminDateLabel(row.date)}</span>
            {days != null && (!row.handover || needsAttention(row)) && <span className={`rounded-full px-2 py-1 text-xs font-semibold ${days === 0 ? 'bg-red-100 text-red-900' : days <= 1 ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`}>
              {days === 0 ? 'Urgente · Hoy' : days === 1 ? 'Alta · Mañana' : `En ${days} días`}
            </span>}
          </div>
          <div className="font-medium">{[row.name, row.excursion].filter(Boolean).join(' · ')}</div>
          <p className="text-slate-600">{row.issues.join(' · ')}</p>
          {contact && (editing === row.id ? <>
            <ContactEditor contact={contact} busy={saving} cancel={() => setEditing('')} save={save}/>
            {error && <p role="alert" className="text-red-700">{error}</p>}
          </> : <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!!editing || state !== 'done'} onClick={() => {
              setEditing(row.id); setError('');
            }}>Corregir contacto</Button>
            {request && <Button asChild variant="outline" size="sm">
              <a href={request} target="_blank" rel="noopener noreferrer"><MessageCircle size={15}/>Pedir email por WhatsApp</a>
            </Button>}
            <Handover row={row} disabled={!!editing || state !== 'done'} done={() => void reload(row.id)}/>
          </div>)}
        </li>;
      })}</ul>
    </DialogContent>
  </Dialog>;
}

export function EmailMonitor({ refresh, revision, disabled, loading, jump, live, compact, toggleCompact }: {
  compact: boolean; toggleCompact?: () => void;
  refresh: () => void; revision: string | null; disabled: boolean; loading: boolean; live: boolean;
  jump: (view: EmailQueueView, day?: string, receipt?: string) => void;
}) {
  const [data, setData] = useState<EmailOverview>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<false | 'urgent' | 'all'>(false);
  const [diagnostics, setDiagnostics] = useState(false);
  const [confirm, setConfirm] = useState<'recover' | 'dispatch' | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    void operationsFetch<EmailOverview>(path, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) { setData(result); setError(false); }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [revision, attempt, live]);
  async function perform(action: 'recover' | 'dispatch') {
    setBusy(true);
    try {
      const result = await operationsFetch<{ recovered: number; unresolved: number; sent: number; failed: number; skipped: number }>(path,
        { method: 'POST', body: JSON.stringify({ action }) });
      toast.info(action === 'recover' ? `Recuperados: ${result.recovered}. Por verificar: ${result.unresolved}.`
        : `Aceptados: ${result.sent}. Omitidos: ${result.skipped}. Fallidos: ${result.failed}.`);
    } catch (issue) { toast.error(issue instanceof Error ? issue.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); setConfirm(null); refresh(); }
  }
  const dispatch = data?.dispatch;
  const warn = !data?.sendingAvailable || error || !dispatch?.checkedAt || dispatch.failed || dispatch.indexFallback || dispatch.stuckSendingSeen ||
    dispatch.delayed || !data?.webhook || !data.aligned || data.delayed;
  const diff = data && !data.partial && data.yesterday != null ? data.sent - data.yesterday : null;
  const today = argentinaDateKey();
  return <section aria-label="Control de comunicaciones" className="mail-monitor">
    <header className="mail-heading">
      <h1>Correos</h1>
      {live && <button className="mail-health" data-warn={!!warn} onClick={() => setDiagnostics(s => !s)} aria-expanded={diagnostics}>
        <i/>{!data ? error ? 'Sin datos' : 'Consultando…' : warn ? 'Revisar sistema' : 'Sistema operativo'}<Activity size={15}/>
      </button>}
      <div className="mail-tools">
      {toggleCompact && <button className="mail-tool" aria-label="Vista compacta" aria-pressed={compact}
        title={compact ? 'Mostrar indicadores y filas completas' : 'Vista compacta'} onClick={toggleCompact}>
        {compact ? <Rows2 size={16}/> : <Rows4 size={16}/>}
      </button>}
      <button className="mail-tool" aria-label="Actualizar" title="Actualizar" onClick={refresh} disabled={loading || busy}>
        <RefreshCw size={16} className={loading ? 'motion-safe:animate-spin' : ''}/>
      </button>
      </div>
      {live && <button className="mail-primary" onClick={() => setReview('all')}><ClipboardCheck size={16}/>Revisar reservas</button>}
    </header>
    {error && <p className="text-sm text-amber-800">No se pudieron actualizar los indicadores. <button className="underline" onClick={() => setAttempt(a => a + 1)}>Reintentar</button></p>}
    {!data && !error && live && <div className="h-24 rounded-xl bg-white motion-safe:animate-pulse" aria-label="Cargando indicadores"/>}
    {data && <>
      <div className="mail-stats">
        <button onClick={() => jump('sent', today)}><Send/><span>Aceptados hoy</span>
          <strong>{data.sent}{data.partial && '+'}</strong><small>{diff == null ? 'Por Resend' : `${diff > 0 ? '+' : ''}${diff} vs. ayer`}</small></button>
        <button onClick={() => jump('sent', today, 'delivered')} title="Entregas confirmadas de los correos aceptados hoy"><CheckCheck/><span>Entregados hoy</span>
          <strong>{data.delivered}</strong><small>{data.unconfirmed} sin acuse</small></button>
        <button onClick={() => jump('queue')}><CalendarClock/><span>Pendientes</span>
          <strong>{data.pending}</strong><small>{data.due || !data.next ? `${data.due} ${data.due === 1 ? 'listo' : 'listos'} ahora` : `Próx. ${adminDateTimeLabel(data.next).replace(/\/\d{4} /, ' ')}`}</small></button>
        <button onClick={() => jump('problems')}><CircleAlert/><span>Con problema</span>
          <strong>{data.failed}</strong><small>Fallos de envío</small></button>
      </div>
      {data.partial && <small>Aceptados y entregados: muestra de los últimos 500 de hoy.</small>}
      {!!(data.bounced + data.complained + data.suppressed + data.deferred + data.deliveryFailed) &&
        <div className="mail-applied">Incidencias de entrega de hoy:
          {Object.entries({ bounced: data.bounced, complained: data.complained, suppressed: data.suppressed,
            delayed: data.deferred, failed: data.deliveryFailed }).map(([status, count]) => count > 0 &&
            <button key={status} onClick={() => jump('sent', today, status)}>
              <span>{deliveryLabels[status as keyof typeof deliveryLabels]} · {count}</span>
            </button>)}
        </div>}
      {!!data.attention && <button className="mail-attention" onClick={() => setReview('urgent')}>
        <CircleAlert size={17}/><b>{data.attention}{data.moreAttention ? '+' : ''} {data.attention === 1 && !data.moreAttention ? 'reserva para revisar' : 'reservas para revisar'}</b>
        <span>Salidas de hoy y mañana</span><ArrowRight size={17}/>
      </button>}
      {(data.moreAttention || data.attention == null) && <small>
        {data.attention == null ? 'No se pudieron calcular las prioridades.' : 'Revisión parcial de las salidas próximas.'}{' '}
        <button className="underline" onClick={() => setReview('urgent')}>Ver todas las salidas con observaciones</button>
      </small>}
      {diagnostics && <div className="mail-diagnostics">
        <h3 className="flex items-center gap-2"><ShieldCheck size={16}/>Diagnóstico del sistema</h3>
        <p>{dispatch?.checkedAt ? `Última ejecución automática: ${adminDateTimeLabel(dispatch.checkedAt)}.` : 'Sin ejecución automática registrada.'}
          {dispatch?.checkedAt && dispatch.delayed && ' Hace más de 15 minutos que no se registra actividad automática.'}</p>
        {dispatch?.failed && <p>Falló la última consulta de la cola.</p>}
        {dispatch?.indexFallback && <p>Consulta alternativa por índices faltantes.</p>}
        {!!dispatch?.stuckSendingSeen && <p>{dispatch.stuckSendingSeen} envíos bloqueados por verificar.</p>}
        <p>{data.partial ? 'Últimos 500 de hoy' : 'Envíos de hoy'} · {data.bounced} rebotes · {data.complained} reportes de spam · {data.suppressed} suprimidos · {data.deferred} demorados · {data.deliveryFailed} entregas fallidas</p>
        <p>{data.delayed} correos con más de 15 minutos de espera · {data.urgent} con salida dentro de 48 h</p>
        <p className="break-words">Remitente: {data.sender || 'Sin configurar'}{!data.aligned && ' · Usá un dominio verificado de BAFT.'}</p>
        {!data.webhook && <p className="text-amber-800">Sin webhook de Resend. Se consultan entregas periódicamente si la clave permite lectura. Podés verificar cada envío en su detalle.</p>}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm('recover')}>Recuperar bloqueados</Button>
      </div>}
      {(data.due > 0 || diagnostics) && <div className="mail-ready">
        <span>{data.due} {data.due === 1 ? 'listo' : 'listos'} · {data.urgent} con salida próxima{data.delayed > 0 && ` · ${data.delayed} ${data.delayed === 1 ? 'atrasado' : 'atrasados'}`}</span>
        <Button size="sm" disabled={disabled || busy || !data.sendingAvailable || data.due === 0} onClick={() => setConfirm('dispatch')}><Send size={15}/> Procesar urgentes y pendientes</Button>
      </div>}
      {data.next && diagnostics && <small>Próximo intento: {adminDateTimeLabel(data.next)}</small>}
    </>}
    {review && <EmailReview urgent={review === 'urgent'} close={() => setReview(false)} refresh={refresh}/>}
    <Dialog open={!!confirm} onOpenChange={value => { if (!busy && !value) setConfirm(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{confirm === 'recover' ? 'Recuperar bloqueados' : 'Procesar correos listos'}</DialogTitle>
        <DialogDescription>{confirm === 'recover' ? 'Se verificarán los acuses y se habilitarán los reintentos seguros de todas las reservas.' :
          'Se intentará enviar hasta 8 correos de todas las reservas, priorizando salidas próximas. Se vuelven a validar el pago, la fecha y el destinatario.'}</DialogDescription>
      </DialogHeader><Button disabled={busy} onClick={() => confirm && void perform(confirm)}>{busy ? 'Procesando…' : confirm === 'recover' ? 'Confirmar recuperación' : 'Confirmar envío'}</Button></DialogContent>
    </Dialog>
  </section>;
}
