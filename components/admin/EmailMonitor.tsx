'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, CalendarClock, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { adminDateTimeLabel } from '@/lib/admin/dates';
import type { EmailOverview, EmailPreview, EmailReviewPage } from '@/lib/admin/email-monitor';
import { operationsFetch } from '@/lib/operations/client';

const path = '/api/admin/emails/monitor';

function EmailReview({ close }: { close: () => void }) {
  const [page, setPage] = useState<EmailReviewPage>({ scanned: 0, rows: [], cursor: null });
  const [state, setState] = useState<'running' | 'done' | 'failed'>('running');
  useEffect(() => {
    const controller = new AbortController();
    async function scan() {
      let cursor = '';
      do {
        const result: EmailReviewPage = await operationsFetch(`${path}?review=1${cursor}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPage(prev => ({ ...result, scanned: prev.scanned + result.scanned, rows: [...prev.rows, ...result.rows] }));
        cursor = result.cursor ? `&cursor=${encodeURIComponent(result.cursor)}` : '';
      } while (cursor);
      setState('done');
    }
    void scan().catch(() => { if (!controller.signal.aborted) setState('failed'); });
    return () => controller.abort();
  }, []);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Revisión de comunicaciones</DialogTitle>
        <DialogDescription>Revisa todo el historial. Abrí una reserva para corregir los datos o decidir un reenvío.</DialogDescription>
      </DialogHeader>
      <p role="status" className="text-sm font-medium">{state === 'running' && 'Revisando… '}{page.scanned} reservas revisadas · {page.rows.length} con observaciones</p>
      {state === 'failed' && <p role="alert">Revisión incompleta. Cerrá y volvé a iniciar la consulta.</p>}
      <ul className="divide-y">{page.rows.map(row => <li key={row.id} className="py-3 text-sm">
        <Link className="font-semibold text-indigo-700 underline" href={`/admin/ventas/${encodeURIComponent(row.id)}`}>Reserva {row.code}</Link>
        <span className="ml-2 text-slate-500">{row.date}</span>
        <p>{row.issues.join(' · ')}</p>
      </li>)}</ul>
    </DialogContent>
  </Dialog>;
}

export function EmailInspection({ jobId, canVerify, refresh }: { jobId: string; canVerify: boolean; refresh: () => void }) {
  const [preview, setPreview] = useState<EmailPreview>();
  const [busy, setBusy] = useState(false);
  async function inspect(verify: boolean) {
    setBusy(true);
    try {
      if (verify) {
        const result = await operationsFetch<{ receipt: unknown }>(path, { method: 'POST', body: JSON.stringify({ action: 'verify', jobId }) });
        toast.info(result.receipt ? 'Estado de entrega actualizado.' : 'Resend aún no informó la entrega.');
        refresh();
      } else setPreview(await operationsFetch<EmailPreview>(`${path}?job=${encodeURIComponent(jobId)}`));
    } catch (error) { toast.error(error instanceof Error ? error.message : 'No se pudo consultar el envío.'); }
    finally { setBusy(false); }
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {!preview && <Button variant="outline" size="sm" disabled={busy} onClick={() => void inspect(false)}>Vista previa e historial</Button>}
      {canVerify && <Button variant="outline" size="sm" disabled={busy} onClick={() => void inspect(true)}>Verificar entrega</Button>}
    </div>
    {preview && <div className="space-y-3 text-sm">
      <p className="text-slate-500">Texto de referencia. Los datos del voucher se actualizan al enviarlo.</p>
      <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 [overflow-wrap:anywhere]">{preview.text || 'Sin texto de referencia.'}</p>
      <h3 className="font-semibold">Historial de intentos</h3>
      {!preview.history.length && <p>Sin eventos registrados.</p>}
      {preview.history.map((event, i) => <p key={i}>{adminDateTimeLabel(event.at)} · {({
        pending: 'Programado', sent: 'Aceptado', failed: 'Fallido', cancelled: 'Cancelado',
      } as Record<string, string>)[event.status] || 'Actualización'} {event.reason}</p>)}
    </div>}
  </div>;
}

export function EmailMonitor({ refresh, revision, disabled }: { refresh: () => void; revision: string | null; disabled: boolean }) {
  const [data, setData] = useState<EmailOverview>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void operationsFetch<EmailOverview>(path, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) { setData(result); setError(false); }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [revision, attempt]);
  async function perform(action: 'recover' | 'dispatch') {
    setBusy(true);
    try {
      const result = await operationsFetch<{ recovered: number; unresolved: number; sent: number; failed: number; skipped: number }>(path,
        { method: 'POST', body: JSON.stringify({ action }) });
      toast.info(action === 'recover' ? `Recuperados: ${result.recovered}. Por verificar: ${result.unresolved}.`
        : `Aceptados: ${result.sent}. Omitidos: ${result.skipped}. Fallidos: ${result.failed}.`);
    } catch (issue) { toast.error(issue instanceof Error ? issue.message : 'No se pudo completar la operación.'); }
    finally { setBusy(false); setConfirm(false); setAttempt(a => a + 1); refresh(); }
  }
  return <section aria-label="Control de comunicaciones" className="space-y-3 rounded-2xl border bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 font-semibold"><Activity size={18}/> Control de comunicaciones</h2>
      <Button variant="outline" size="sm" onClick={() => setReview(true)}>Revisar reservas</Button>
    </div>
    {error && <p className="text-sm text-amber-800">No se pudieron actualizar los indicadores. <button className="underline" onClick={() => setAttempt(a => a + 1)}>Reintentar</button></p>}
    {!data && !error && <div className="h-28 rounded-xl bg-slate-100 motion-safe:animate-pulse" aria-label="Cargando indicadores"/>}
    {data && <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Object.entries({ 'Aceptados hoy': data.sent, Entregados: data.delivered, 'Sin acuse': data.unconfirmed, Pendientes: data.pending,
          'Listos ahora': data.due, 'Salidas próximas': data.urgent }).map(([label, value]) => <div key={label} className="rounded-xl bg-slate-50 p-3">
          <dt className="text-xs font-medium text-slate-600">{label}</dt><dd className="text-2xl font-semibold tabular-nums">{value}</dd>
        </div>)}
      </dl>
      <div className="space-y-1 text-sm text-slate-600">
        <p>{data.partial ? 'Últimos 500 de hoy' : 'Envíos de hoy'} · {data.bounced} rebotes · {data.complained} reportes de spam · {data.suppressed} suprimidos · {data.deferred} demorados · {data.deliveryFailed} entregas fallidas</p>
        <p>Cola · {data.delayed} con más de 15 minutos de espera · {data.failed} con problema · Prioridad para salidas dentro de 48 h</p>
        {data.next && <p className="flex items-center gap-2"><CalendarClock size={15}/> Próximo intento programado: {adminDateTimeLabel(data.next)}</p>}
        <p className="break-words">Remitente: {data.sender || 'Sin configurar'}{!data.aligned && ' · Usá un dominio verificado de BAFT.'}</p>
        {!data.webhook && <p className="text-amber-800">Sin webhook de Resend. Se consultan entregas periódicamente si la clave permite lectura. Podés verificar cada envío en su detalle.</p>}
      </div>
    </>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={disabled || busy || data?.due === 0} onClick={() => setConfirm(true)}><Send size={15}/> Procesar urgentes y pendientes</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform('recover')}>Recuperar bloqueados</Button>
    </div>
    {review && <EmailReview close={() => setReview(false)}/>}
    <Dialog open={confirm} onOpenChange={value => { if (!busy) setConfirm(value); }}>
      <DialogContent><DialogHeader><DialogTitle>Procesar correos listos</DialogTitle>
        <DialogDescription>Se intentará enviar hasta 8 correos de todas las reservas, priorizando salidas próximas. Se vuelven a validar el pago, la fecha y el destinatario.</DialogDescription>
      </DialogHeader><Button disabled={busy} onClick={() => void perform('dispatch')}>{busy ? 'Procesando…' : 'Confirmar envío'}</Button></DialogContent>
    </Dialog>
  </section>;
}
