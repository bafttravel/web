'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CalendarClock, FileText, Pencil, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { adminDateLabel, adminDateTimeLabel, adminTimeLabel } from '@/lib/admin/dates';
import type { EmailQueueJob } from '@/lib/admin/email-queue';
import type { EmailPreview, ReviewContact } from '@/lib/admin/email-monitor';
import { deliveryLabels, mailDay, mailKinds } from '@/lib/admin/mailbox';
import { operationsDownload, operationsFetch } from '@/lib/operations/client';
import { isCorporateEmail } from '@/lib/reservas/customer-contact';
import { ContactEditor, Handover } from './EmailMonitor';
import AdminDatePicker from './AdminDatePicker';
import AdminTimePicker from './AdminTimePicker';

const path = '/api/admin/emails/monitor';

export function mailStatus(job: EmailQueueJob) {
  if (job.receipt) return deliveryLabels[job.receipt.status];
  if (job.status === 'failed' && job.nextAttemptAt) return 'Reintento';
  if (job.status === 'sent' && job.providerMessageId) return 'Aceptado';
  if (job.status === 'pending') return job.nextAttemptAt && Date.parse(job.nextAttemptAt) > Date.now() ? 'Programado' : 'Pendiente';
  return ({ sending: 'Enviando', sent: 'Enviado', failed: 'Con problema', cancelled: 'Cancelado' } as Record<string, string>)[job.status] || 'Sin estado';
}

function VoucherPreview({ id }: { id: string }) {
  const [file, setFile] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url = '', closed = false;
    operationsDownload(`/api/admin/reservas/${encodeURIComponent(id)}/voucher`).then(blob => {
      if (!closed) { url = URL.createObjectURL(blob); setFile(url); }
    }).catch(() => { if (!closed) setFailed(true); });
    return () => { closed = true; if (url) URL.revokeObjectURL(url); };
  }, [id]);
  if (!file) return <p>{failed ? 'No se pudo generar el PDF.' : 'Preparando PDF…'}</p>;
  return <><a className="underline" href={file} download="voucher.pdf">Descargar voucher actual</a>
    <iframe className="h-[58dvh] w-full" src={file} title="Voucher actual en PDF"/></>;
}

function timeline(job: EmailQueueJob, preview?: EmailPreview) {
  const labels: Record<string, string> = { pending: 'Programado', sent: 'Aceptado', failed: 'Falló el intento', cancelled: 'Cancelado' };
  const items = (preview?.history ?? []).filter(e => e.reason || !(e.status === 'sent' && job.sentAt || e.status === 'cancelled' && job.cancelledAt))
    .map(e => ({ at: e.at, label: [labels[e.status] || 'Actualización', e.reason].filter(Boolean).join(' · ') }));
  if (job.passenger?.purchased) items.push({ at: job.passenger.purchased, label: 'Reserva creada' });
  if (job.createdAt) items.push({ at: job.createdAt, label: 'Correo generado' });
  if (job.sentAt) items.push({ at: job.sentAt, label: job.providerMessageId ? 'Aceptado por Resend' : 'Envío registrado' });
  if (job.receipt) items.push({ at: job.receipt.occurredAt, label: `${job.receipt.source === 'lookup' ? 'Estado consultado: ' : ''}${mailStatus(job)}` });
  if (preview?.handover) items.push({ at: preview.handover.at, label: `Documentación entregada por WhatsApp · ${preview.handover.by}` });
  if (job.cancelledAt) items.push({ at: job.cancelledAt, label: 'Cancelado' });
  if (job.nextAttemptAt && ['failed', 'pending'].includes(job.status)) items.push({ at: job.nextAttemptAt, label: 'Intento previsto' });
  return items.sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
}

export function EmailDrawer({ job, live, close, reload, actions, focus }: {
  job: EmailQueueJob; live: boolean; close: () => void; reload: () => void;
  actions: React.ReactNode; focus: (event: Event) => void;
}) {
  const [preview, setPreview] = useState<EmailPreview>();
  const [error, setError] = useState('');
  const [panel, setPanel] = useState('message');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [schedule, setSchedule] = useState(false);
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [confirm, setConfirm] = useState(false);
  const p = job.passenger;
  const contact = preview?.contact;
  const bounds = preview?.schedule;
  const inWindow = bounds && day && time && `${day}T${time}` >= `${mailDay(bounds.first)}T${adminTimeLabel(bounds.first)}` &&
    `${day}T${time}` <= `${mailDay(bounds.last)}T${adminTimeLabel(bounds.last)}`;
  const voucher = mailKinds[job.type] === 'Voucher';
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    operationsFetch<EmailPreview>(`${path}?job=${encodeURIComponent(job.id)}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setPreview(data); })
      .catch(() => { if (!controller.signal.aborted) setError('No se pudo cargar la vista previa.'); });
    return () => controller.abort();
  }, [job.id, live]);
  async function change(action: 'verify' | 'schedule' | 'contact', draft?: ReviewContact) {
    setBusy(true);
    try {
      const body = draft ? { reservationId: job.reservationId, updateContact: { revision: draft.revision,
        customerEmail: draft.customerEmail, customerPhone: draft.customerPhone, whatsappOnly: draft.whatsappOnly } }
        : { action, jobId: job.id, ...(action === 'schedule' && { day, time, revision: job.revision }) };
      const result = await operationsFetch<{ warning?: string; receipt?: unknown }>(draft ? '/api/admin/reservas' : path,
        { method: draft ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      if (result.warning) toast.warning(result.warning);
      else toast.info(draft ? 'Contacto actualizado.' : action === 'schedule' ? 'Horario actualizado.' :
        result.receipt ? 'Entrega actualizada.' : 'Resend aún no informó la entrega.');
      reload();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'No se pudo completar la acción.'); }
    finally { setBusy(false); setConfirm(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="mail-drawer" showCloseButton={false} onCloseAutoFocus={focus}>
      <DialogHeader className="relative pr-10 text-left">
        <DialogTitle>{mailKinds[job.type] || 'Correo'} · {job.reservationCode || 'Sin reserva'}</DialogTitle>
        <DialogDescription>{mailStatus(job)} · {job.subject || 'Sin asunto'}</DialogDescription>
        <button className="mail-tool absolute right-0 top-0" disabled={busy} aria-label="Cerrar" onClick={close}><X size={18}/></button>
      </DialogHeader>
      <div className="mail-scroll">
        <dl>
          <dt>Para</dt><dd>{job.to || 'Sin destinatario'}</dd>
          {p && <><dt>Titular</dt><dd>{[p.name, p.phone].filter(Boolean).join(' · ') || 'Sin datos'}</dd>
            <dt>Excursión</dt><dd>{p.excursion || 'Sin datos'}</dd>
            <dt>Salida</dt><dd>{adminDateLabel(p.departure)}</dd>
            <dt>Canal</dt><dd>{p.channel} · Origen: {p.origin}</dd></>}
          {job.nextAttemptAt && ['pending', 'failed'].includes(job.status) && <><dt>Programado</dt><dd>{adminDateTimeLabel(job.nextAttemptAt)} (Argentina)</dd></>}
        </dl>
        {job.type.startsWith('cliente_') && isCorporateEmail(job.to) && <p className="mail-caution">Esta casilla es de BAFT. Verificá si el titular recibió la documentación por otro canal.</p>}
        {job.status === 'failed' && <p className="mail-caution">Falló el envío. {job.nextAttemptAt ? `Próximo intento: ${adminDateTimeLabel(job.nextAttemptAt)}.` : 'Requiere revisión manual.'}</p>}
        {job.status === 'cancelled' && <p>Cancelado {job.cancelledBy && `por ${job.cancelledBy}`} · {job.lastError}</p>}
        {contact && job.reservationId && (editing ? <ContactEditor contact={contact} busy={busy} cancel={() => setEditing(false)} save={draft => change('contact', draft)}/> :
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={busy || schedule} onClick={() => setEditing(true)}><Pencil size={15}/>Corregir contacto</Button>
            <Handover disabled={busy || schedule} row={{ id: job.reservationId, code: job.reservationCode || '', contact, handover: preview?.handover }} done={reload}/>
          </div>)}
        {live && job.status === 'pending' && job.revision && bounds && <div>
          <Button variant="outline" disabled={busy || editing} onClick={() => {
            const initial = job.nextAttemptAt && job.nextAttemptAt >= bounds.first && job.nextAttemptAt <= bounds.last ? job.nextAttemptAt : bounds.first;
            setDay(mailDay(initial));
            setTime(adminTimeLabel(initial));
            setSchedule(!schedule);
          }}><CalendarClock size={15}/>{schedule ? 'Cerrar programación' : 'Reprogramar'}</Button>
          {schedule && <form className="mail-schedule" onSubmit={e => { e.preventDefault(); setConfirm(true); }}>
            <div>Día<AdminDatePicker aria-label="Día de envío" required min={mailDay(bounds.first)} max={mailDay(bounds.last)} value={day} onValueChange={setDay}/></div>
            <div>Hora argentina<AdminTimePicker label="Hora argentina" value={time} onValueChange={setTime}/></div>
            <small className={!inWindow ? 'mail-caution' : ''}>Desde el {adminDateTimeLabel(bounds.first)} hasta el {adminDateTimeLabel(bounds.last)}.</small>
            <Button disabled={!inWindow || day === mailDay(job.nextAttemptAt) && time === adminTimeLabel(job.nextAttemptAt)}>Revisar horario</Button>
          </form>}
        </div>}
        <nav className="mail-tabs">
          {live && <button aria-pressed={panel === 'message'} onClick={() => setPanel('message')}>Mensaje</button>}
          <button aria-pressed={!live || panel === 'events'} onClick={() => setPanel('events')}>Historial</button>
          {live && voucher && job.reservationId && <button aria-pressed={panel === 'pdf'} onClick={() => setPanel('pdf')}><FileText size={14}/>PDF actual</button>}
        </nav>
        {error && <p role="alert">{error}</p>}
        {live && panel === 'message' && <>{!preview && !error && <p>Cargando mensaje…</p>}
          {preview && <><small>{job.status === 'sent' ? 'Contenido registrado al enviar' : 'Vista de referencia · Se valida al enviar'} · Enlaces desactivados</small>
            {preview.html ? <iframe sandbox="" title="Vista previa del correo" className="h-[42dvh] w-full" srcDoc={
              `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{font:14px/1.6 system-ui;color:#173555;overflow-wrap:anywhere}table{width:100%}</style>${preview.html}`}/> :
              <p className="whitespace-pre-wrap">{preview.text || 'Sin contenido registrado.'}</p>}</>}
        </>}
        {(panel === 'events' || !live) && <ol className="mail-timeline">{timeline(job, preview).map((item, i) =>
          <li key={i}>{item.label}<small>{adminDateTimeLabel(item.at)}</small></li>)}</ol>}
        {panel === 'pdf' && job.reservationId && <VoucherPreview id={job.reservationId}/>}
        {live && job.status === 'sent' && job.providerMessageId && <Button variant="outline" disabled={busy} onClick={() => void change('verify')}>Verificar entrega</Button>}
        {!!job.sentMoneyLines?.length && <details><summary>Importes comunicados</summary>{job.sentMoneyLines.map((line, i) => <p key={i}>{line}</p>)}</details>}
        <details><summary>Información técnica</summary>
          <p>Identificador: {job.id}</p><p>Intentos: {job.attempts}</p>
          {job.lastAttemptFrom && <p>Último remitente: {job.lastAttemptFrom}</p>}
          {job.providerMessageId && <p>Resend: {job.providerMessageId}</p>}
          {job.receipt?.reason && <p>{job.receipt.reason}</p>}{job.lastError && <p>{job.lastError}</p>}
        </details>
      </div>
      <footer>{job.reservationId && <Link href={`/admin/ventas/${encodeURIComponent(job.reservationId)}`}>Abrir reserva</Link>}
        {!busy && !editing && !schedule && actions}</footer>
      <Dialog open={confirm} onOpenChange={value => { if (!busy) setConfirm(value); }}>
        <DialogContent><DialogHeader><DialogTitle>Confirmar nuevo horario</DialogTitle>
          <DialogDescription>{job.to} · {adminDateLabel(day)} a las {time} (Argentina)</DialogDescription></DialogHeader>
          <Button disabled={busy} onClick={() => void change('schedule')}>Confirmar reprogramación</Button></DialogContent>
      </Dialog>
    </DialogContent>
  </Dialog>;
}
