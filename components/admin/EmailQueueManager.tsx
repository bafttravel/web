'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { AlertCircle, Mail, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { adminDateTimeLabel } from '@/lib/admin/dates';
import { emailQueueTabs, type EmailQueueAction, type EmailQueueActionResult, type EmailQueueJob, type EmailQueueList, type EmailQueueQuery, type EmailQueueView } from '@/lib/admin/email-queue';
import { operationsFetch } from '@/lib/operations/client';
import { canCancelEmailJob } from '@/lib/sales/email-jobs';
import { EmailInspection, EmailMonitor } from './EmailMonitor';
import { isCorporateEmail } from '@/lib/reservas/customer-contact';

export type EmailQueueLoader = (query: EmailQueueQuery) => Promise<EmailQueueList>;
export type EmailQueuePerformer = (action: EmailQueueAction) => Promise<EmailQueueActionResult>;

const loadEmailQueue: EmailQueueLoader = ({ view, search, cursor, reservationId }) => {
  const params = new URLSearchParams({ view, ...(search ? { q: search } : {}), ...(cursor ? { cursor } : {}), ...(reservationId ? { reservationId } : {}) });
  return operationsFetch(`/api/admin/emails?${params}`);
};

const postEmailAction: EmailQueuePerformer = async (action) => {
  const post: EmailQueuePerformer = (body) => operationsFetch('/api/admin/emails', { method: 'POST', body: JSON.stringify(body) });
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

function emailType(job: EmailQueueJob) {
  return ({
    cliente_confirmacion_compra: 'Confirmación de reserva',
    cliente_cancelacion: 'Cancelación de reserva',
    cliente_voucher_48hs: 'Voucher y recordatorio de salida',
    cliente_confirmacion: 'Voucher y recordatorio de salida',
    admin_aviso: 'Aviso al equipo',
    vendedor_aviso: 'Aviso al vendedor',
  } as Record<string, string>)[job.type] || 'Correo de reserva';
}

function emailStatus(job: EmailQueueJob) {
  if (job.receipt) return ({ delivered: 'Entregado', bounced: 'Rebotado', failed: 'Falló la entrega',
    delayed: 'Entrega demorada', complained: 'Reporte de spam', suppressed: 'Suprimido' })[job.receipt.status];
  if (job.status === 'failed' && job.nextAttemptAt) return 'Reintento programado';
  if (job.status === 'sent' && job.providerMessageId) return 'Aceptado por Resend';
  if (job.status === 'pending') return job.nextAttemptAt && Date.parse(job.nextAttemptAt) > Date.now() ? 'Programado' : 'Pendiente';
  return ({ sending: 'Enviando', sent: 'Enviado', failed: 'Con problema', cancelled: 'Cancelado' } as Record<string, string>)[job.status] || 'Estado sin informar';
}

function emailTime(job: EmailQueueJob) {
  if (job.receipt) return `${job.receipt.source === 'lookup' ? 'Consultado en Resend' : 'Informado por Resend'}: ${adminDateTimeLabel(job.receipt.occurredAt)}`;
  if (job.status === 'sent') {
    const sent = job.providerMessageId ? 'Aceptado por Resend' : 'Envío registrado';
    return job.sentAt ? `${sent}: ${adminDateTimeLabel(job.sentAt)}` : `${sent} · Sin hora registrada`;
  }
  if (job.status === 'cancelled') return `Cancelado: ${adminDateTimeLabel(job.cancelledAt ?? job.updatedAt)}`;
  if (job.status === 'sending') return 'El envío ya está en curso.';
  if (job.status === 'failed' && job.nextAttemptAt) return `Próximo intento: ${adminDateTimeLabel(job.nextAttemptAt)}`;
  if (job.status === 'failed') return 'Requiere reintento manual';
  if (job.status === 'pending' && job.nextAttemptAt) {
    return Date.parse(job.nextAttemptAt) > Date.now()
      ? `Programado para ${adminDateTimeLabel(job.nextAttemptAt)}`
      : 'A la espera de envío.';
  }
  return job.status === 'failed' ? 'Sin próximo intento programado.' : 'En espera.';
}

function sortJobs(jobs: EmailQueueJob[], view: EmailQueueView) {
  const time = (value: string | null, missing: number) => value ? Date.parse(value) : missing;
  return [...jobs].sort((a, b) => view === 'queue'
    ? Number(b.status === 'sending') - Number(a.status === 'sending') ||
      time(a.nextAttemptAt, Number.MAX_SAFE_INTEGER) - time(b.nextAttemptAt, Number.MAX_SAFE_INTEGER)
    : time(b.updatedAt, 0) - time(a.updatedAt, 0));
}

type Confirmation = { action: EmailQueueAction; job?: EmailQueueJob; reservationCode?: string };

export default function EmailQueueManager({ loader = loadEmailQueue, performer = postEmailAction, reservationId, initialView = 'queue' }: {
  loader?: EmailQueueLoader;
  performer?: EmailQueuePerformer;
  reservationId?: string;
  initialView?: EmailQueueView;
}) {
  const [view, setView] = useState<EmailQueueView>(initialView);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<{ key: string; list: EmailQueueList }>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [revision, setRevision] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [details, setDetails] = useState<EmailQueueJob | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [acting, setActing] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const sequence = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const key = `${view}:${search}`;
  const list = result?.key === key ? result.list : null;
  const jobs = sortJobs(list?.jobs ?? [], view);
  const selectable = jobs.filter((job) => canCancelEmailJob(job.status)).map(({ id }) => id);
  const selectedIds = selection.filter((id) => selectable.includes(id));
  const allSelected = selectable.length > 0 && selectedIds.length === selectable.length;

  const load = useCallback(async (cursor?: string) => {
    const request = ++sequence.current;
    setError('');
    if (cursor) setLoadingMore(true);
    else { setLoading(true); setLoadingMore(false); }
    try {
      const fresh = await loader({ view, search, cursor, reservationId });
      if (request !== sequence.current) return;
      setExpanded(!!cursor);
      if (!cursor) setRevision(new Date().toISOString());
      setResult((previous) => ({
        key,
        list: cursor && previous?.key === key
          ? { ...fresh, jobs: [...new Map([...previous.list.jobs, ...fresh.jobs].map((job) => [job.id, job])).values()] }
          : fresh,
      }));
    } catch (failure) {
      if (request === sequence.current) setError(failure instanceof Error ? failure.message : 'No pudimos cargar los correos.');
    } finally {
      if (request === sequence.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [key, loader, search, view, reservationId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (acting || expanded || selection.length || details || confirmation || loading || loadingMore) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [load, acting, expanded, selection.length, details, confirmation, loading, loadingMore]);

  function applySearch(event: FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    setSelection([]);
    if (next === search) void load();
    else setSearch(next);
  }

  function openConfirmation(action: EmailQueueAction, job?: EmailQueueJob, reservationCode?: string) {
    opener.current = document.activeElement as HTMLElement;
    setConfirmation({ action, job, reservationCode });
  }

  async function execute(action: EmailQueueAction) {
    if (acting) return;
    setActing(true);
    try {
      const response = await performer(action);
      if (action.action === 'cancel') {
        const cancelled = response.cancelled ?? 0;
        const skipped = response.skipped ?? 0;
        if (cancelled > 0) toast.success(cancelled === 1 ? 'Se canceló el envío.' : `Se cancelaron ${cancelled} envíos.`);
        if (skipped) toast.info(`${skipped === 1 ? 'Un correo cambió' : `${skipped} correos cambiaron`} de estado y no se cancelaron.`);
        if (response.failed) toast.error(`No se pudieron cancelar ${response.failed === 1 ? 'uno de los correos' : `${response.failed} correos`}.`);
        setSelection([]);
      } else toast.success(response.deferred ? 'El recordatorio quedó programado según la salida.' : 'Correo aceptado por Resend.');
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'No pudimos completar la acción.');
    } finally {
      setConfirmation(null);
      setActing(false);
      await load();
    }
  }

  async function retrySelected() {
    if (acting || !retryCount) return;
    setActing(true);
    let failed = 0;
    try {
      for (const jobId of selectedIds) {
        try { await performer({ action: 'retry', jobId }); } catch { failed++; }
      }
      if (failed) toast.error(`${failed} correos requieren revisión.`);
      else toast.success('Se procesaron los reintentos.');
      setSelection([]);
    } finally {
      setActing(false);
      setRetryCount(0);
      await load();
    }
  }

  const restoreFocus = (event: Event) => {
    event.preventDefault();
    if (opener.current?.isConnected) opener.current.focus();
    else searchInput.current?.focus();
  };
  const cancelling = confirmation?.action.action === 'cancel';
  const cancelCount = confirmation?.action.action === 'cancel' ? confirmation.action.jobIds.length : 0;
  const reservation = list?.reservation;
  const dispatch = list?.dispatch;
  const dispatchWarning = dispatch && (dispatch.delayed || dispatch.failed || dispatch.indexFallback || !!dispatch.stuckSendingSeen);

  return <div className="mx-auto max-w-6xl space-y-5">
    <header className="admin-page-heading flex flex-wrap items-end justify-between gap-3">
      <div><p className="admin-eyebrow">ADMINISTRACIÓN</p><h1>Correos</h1><p>Consultá y gestioná las confirmaciones, vouchers y avisos de tus reservas.</p></div>
      <Button type="button" variant="outline" onClick={() => void load()} disabled={loading || loadingMore || acting}><RefreshCw size={16} />Actualizar</Button>
    </header>
    {loader === loadEmailQueue && !reservationId && !search && revision && <EmailMonitor revision={revision} disabled={!list?.sendingAvailable || acting} refresh={() => void load()} />}
    {list && !list.sendingAvailable && <p role="status" className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
      <AlertCircle size={18} />El envío de correos no está disponible en este momento. Podés gestionar los pendientes.
    </p>}
    {dispatch && <div role="status" className={`rounded-lg p-3 text-sm ${dispatchWarning ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
      <p>{dispatch.checkedAt ? `Última ejecución automática: ${adminDateTimeLabel(dispatch.checkedAt)}.` : 'Todavía no hay una ejecución automática registrada.'}</p>
      {dispatch.failed && <p>La última ejecución no pudo consultar o registrar la cola.</p>}
      {dispatch.checkedAt && dispatch.delayed && <p>Se detectó una demora de 15 minutos o más.</p>}
      {dispatch.stuckSendingSeen > 0 && <p>Hay {dispatch.stuckSendingSeen} envíos en curso que requieren verificación.</p>}
      {dispatch.indexFallback && <p>El despacho está usando una búsqueda alternativa mientras faltan índices.</p>}
    </div>}
    <nav className="admin-finance-tabs" aria-label="Estados de correo">
      {emailQueueTabs.map((tab) => <button type="button" key={tab.id} aria-current={view === tab.id ? 'page' : undefined}
        onClick={() => { setView(tab.id); setSelection([]); }}>{tab.label}</button>)}
    </nav>
    {reservationId ? <Button asChild size="sm" variant="outline"><Link href="/admin/emails">Ver todos los correos</Link></Button> : <form onSubmit={applySearch} className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 basis-56 space-y-1 text-sm">Buscar por código de reserva o email
        <Input ref={searchInput} type="search" maxLength={254} placeholder="000088 o pasajero@email.com" value={draft} onChange={(event) => setDraft(event.target.value)} />
      </label>
      <Button type="submit" variant="outline"><Search size={16} />Buscar</Button>
      {search && <Button type="button" variant="ghost" onClick={() => { setDraft(''); setSearch(''); setSelection([]); searchInput.current?.focus(); }}>Limpiar</Button>}
    </form>}
    {reservation && <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sky-50 p-4">
      <div><h2 className="text-base font-semibold">Reserva {reservation.code}</h2><p className="text-sm text-slate-600">{reservation.excursion}</p></div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm"><Link href={`/admin/ventas/${encodeURIComponent(reservation.id)}`}>Abrir reserva</Link></Button>
        {reservation.cancellableJobIds.length > 0 && <Button variant="outline" size="sm" disabled={acting}
          onClick={() => openConfirmation({ action: 'cancel', jobIds: reservation.cancellableJobIds }, undefined, reservation.code)}>
          Cancelar pendientes de la reserva ({reservation.cancellableJobIds.length})
        </Button>}
      </div>
    </section>}
    {error && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">
      <span>{error}</span><Button variant="outline" size="sm" onClick={() => void load()}>Reintentar consulta</Button>
    </div>}
    <section aria-label="Listado de correos" aria-busy={loading || loadingMore} className="space-y-3">
      {selectable.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-4 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setSelection(allSelected ? [] : selectable)}>
          {allSelected ? 'Quitar selección' : 'Seleccionar correos visibles'}
        </Button>
        {selectedIds.length > 0 && <Button type="button" variant="outline" size="sm" disabled={acting}
          onClick={() => openConfirmation({ action: 'cancel', jobIds: selectedIds })}>
          Cancelar seleccionados ({selectedIds.length})
        </Button>}
        {view === 'problems' && selectedIds.length > 0 && <Button type="button" variant="outline" size="sm" disabled={acting || !list?.sendingAvailable}
          onClick={() => setRetryCount(selectedIds.length)}>Reintentar seleccionados ({selectedIds.length})</Button>}
      </div>}
      {!list && loading ? <div role="status" className="space-y-3 rounded-xl bg-white p-5 motion-safe:animate-pulse">
        <span className="sr-only">Cargando correos…</span>
        {[0, 1, 2, 3].map(i => <div key={i} className="space-y-2 border-b py-3"><div className="h-4 w-2/5 rounded bg-slate-200"/><div className="h-3 w-2/3 rounded bg-slate-100"/></div>)}
      </div> : null}
      {list && !jobs.length && <div className="flex flex-col items-center gap-2 rounded-xl bg-white p-8 text-center text-slate-600">
        <Mail size={24} aria-hidden="true" /><p>{list.nextCursor ? 'No hay correos en este tramo de la lista.' : search ? 'No encontramos correos para esta búsqueda en la pestaña actual.' : 'No hay correos en esta pestaña.'}</p>
      </div>}
      {!!jobs.length && <ul className="divide-y divide-slate-200 rounded-xl bg-white">
        {jobs.map((job) => <li key={job.id} className="flex flex-col gap-3 p-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 gap-3">
            {canCancelEmailJob(job.status) && <input type="checkbox" className="mt-1 size-4 shrink-0"
              aria-label={`Seleccionar ${emailType(job)} para ${job.to}${job.reservationCode ? `, reserva ${job.reservationCode}` : ''}`}
              checked={selectedIds.includes(job.id)} onChange={(event) => setSelection((previous) => event.target.checked ? [...previous, job.id] : previous.filter((id) => id !== job.id))} />}
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold text-slate-900">{emailType(job)}</h3>
                {job.type.startsWith('cliente_') && isCorporateEmail(job.to) && <Badge variant="outline">Destino interno BAFT</Badge>}
                <Badge variant={job.status === 'failed' || job.receipt && job.receipt.status !== 'delivered' ? 'destructive' : job.status === 'sent' ? 'default' : 'outline'}>{emailStatus(job)}</Badge>
              </div>
              <p className="text-sm">{job.to || 'Sin destinatario'}{job.reservationCode ? ` · Reserva ${job.reservationCode}` : ''}</p>
              <p className="text-sm text-slate-600">{emailTime(job)}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 lg:justify-end">
            <Button variant="ghost" size="sm" onClick={(event) => { opener.current = event.currentTarget; setDetails(job); }}>Ver detalle</Button>
            {job.status === 'pending' && <Button variant="outline" size="sm" disabled={acting || list?.sendingAvailable === false}
              onClick={() => openConfirmation({ action: 'sendNow', jobId: job.id }, job)}>Enviar ahora</Button>}
            {job.status === 'failed' && <Button variant="outline" size="sm" disabled={acting} onClick={() => void execute({ action: 'retry', jobId: job.id })}>Reintentar</Button>}
            {canCancelEmailJob(job.status) && <Button variant="outline" size="sm" disabled={acting}
              onClick={() => openConfirmation({ action: 'cancel', jobIds: [job.id] }, job)}>Cancelar envío</Button>}
          </div>
        </li>)}
      </ul>}
      {list?.nextCursor && <Button type="button" variant="outline" disabled={loading || loadingMore} onClick={() => void load(list.nextCursor!)}>
        {loadingMore ? 'Cargando…' : 'Ver más correos'}
      </Button>}
    </section>
    <Dialog open={retryCount > 0} onOpenChange={open => { if (!open && !acting) setRetryCount(0); }}>
      <DialogContent showCloseButton={!acting}>
        <DialogHeader><DialogTitle>Reintentar {retryCount} correos</DialogTitle>
          <DialogDescription>Se comprobará cada envío antes de contactar al destinatario. Los vouchers futuros mantienen su programación.</DialogDescription>
        </DialogHeader>
        <Button disabled={acting} onClick={() => void retrySelected()}>{acting ? 'Procesando…' : 'Confirmar reintentos'}</Button>
      </DialogContent>
    </Dialog>
    <Dialog open={!!details} onOpenChange={(open) => { if (!open) setDetails(null); }}>
      <DialogContent className="max-h-[88dvh] overflow-y-auto" onCloseAutoFocus={restoreFocus}>
        {details && <>
          <DialogHeader><DialogTitle>{emailType(details)}</DialogTitle><DialogDescription>{emailStatus(details)} · {emailTime(details)}</DialogDescription></DialogHeader>
          <dl className="space-y-3 text-sm [overflow-wrap:anywhere]">
            <div><dt className="text-slate-600">Para</dt><dd>{details.to || 'Sin destinatario'}</dd></div>
            <div><dt className="text-slate-600">Asunto</dt><dd>{details.subject || 'Sin asunto'}</dd></div>
            {details.reservationCode && <div><dt className="text-slate-600">Reserva</dt><dd>{details.reservationCode}</dd></div>}
          </dl>
          {details.sentMoneyLines?.length ? (
            <details className="rounded-lg border border-slate-200 p-3 text-sm">
              <summary className="cursor-pointer font-medium">Importes comunicados</summary>
              <ul className="mt-2 space-y-1 [overflow-wrap:anywhere]">
                {details.sentMoneyLines.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
              </ul>
            </details>
          ) : null}
          {details.status === 'failed' && <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">No se pudo enviar el correo. Podés reintentar o cancelar futuros intentos.</p>}
          {details.status === 'cancelled' && <p className="rounded-lg bg-slate-50 p-3 text-sm">{details.cancelledBy ? `Cancelado por ${details.cancelledBy}. El correo no volverá a la cola.` : details.lastError || 'Este envío quedó cancelado.'}</p>}
          {loader === loadEmailQueue && <EmailInspection jobId={details.id} canVerify={details.status === 'sent' && !!details.providerMessageId}
            refresh={() => { setDetails(null); void load(); }} />}
          <details className="rounded-lg border border-slate-200 p-3 text-sm [overflow-wrap:anywhere]">
            <summary className="cursor-pointer font-medium">Información técnica</summary>
            <p className="mt-2">Identificador del correo: {details.id}</p>
            <p>Intentos: {details.attempts}</p>
             {details.lastAttemptFrom && <p className="break-words">Último remitente usado: {details.lastAttemptFrom}</p>}
             {details.providerMessageId && <p>Identificador de entrega: {details.providerMessageId}</p>}
             {details.receipt?.reason && <p className="mt-2 whitespace-pre-wrap">{details.receipt.reason}</p>}
            {details.lastError && details.status !== 'cancelled' && <p className="mt-2 whitespace-pre-wrap">{details.lastError}</p>}
          </details>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDetails(null)}>Cerrar</Button>
            {details.reservationId && details.reservationCode && <Button asChild><Link href={`/admin/ventas/${encodeURIComponent(details.reservationId)}`}>Abrir reserva</Link></Button>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
    <Dialog open={!!confirmation} onOpenChange={(open) => { if (!open && !acting) setConfirmation(null); }}>
      <DialogContent onCloseAutoFocus={restoreFocus}>
        <DialogHeader>
          <DialogTitle>{cancelling ? cancelCount === 1 ? 'Cancelar envío' : `Cancelar ${cancelCount} envíos` : 'Enviar correo ahora'}</DialogTitle>
          <DialogDescription>{cancelling ? 'Los correos que sigan pendientes o con problema dejarán de enviarse y quedarán en el historial.' : 'El correo se enviará si todavía está pendiente. El voucher respeta la programación de la salida.'}</DialogDescription>
        </DialogHeader>
        {confirmation?.job && <p className="text-sm [overflow-wrap:anywhere]">{emailType(confirmation.job)} · {confirmation.job.to || 'Sin destinatario'}</p>}
        {confirmation?.reservationCode && <p className="text-sm">Reserva {confirmation.reservationCode}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={acting} onClick={() => setConfirmation(null)}>Volver</Button>
          <Button variant={cancelling ? 'destructive' : 'default'} disabled={acting}
            onClick={() => { if (confirmation) void execute(confirmation.action); }}>
            {acting ? 'Procesando…' : cancelling ? 'Confirmar cancelación' : 'Confirmar envío'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
