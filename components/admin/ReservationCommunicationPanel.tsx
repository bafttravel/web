'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell, Mail, RefreshCw, Ticket } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { adminDateTimeLabel } from '@/lib/admin/dates';
import { reservationEmailKinds, reservationEmailStatus, type ReservationCommunication, type ReservationEmailKind } from '@/lib/admin/reservation-communication';
import { operationsFetch } from '@/lib/operations/client';
import { isCorporateEmail } from '@/lib/reservas/customer-contact';

type Row = ReservationCommunication['rows'][number];
type Action = { action: 'create' } |
  { action: 'retry' | 'sendNow'; jobId: string };

const icons = { confirmation: Mail, voucher: Ticket, internal: Bell };
export const labels: Record<string, string> = {
  no_record: 'Sin registro', blocked: 'No disponible', legacy: 'Envío histórico',
  scheduled: 'Programado', pending: 'En cola', sending: 'Enviando',
  sent: 'Enviado', delivered: 'Entregado', bounced: 'Rebotado', delivery_failed: 'Falló la entrega',
  delayed: 'Entrega demorada', complained: 'Reporte de spam', suppressed: 'Suprimido',
  failed: 'Con problema', cancelled: 'Cancelado',
};
const tones: Record<string, string> = {
  scheduled: 'bg-sky-100 text-sky-900',
  pending: 'bg-amber-100 text-amber-900',
  sending: 'bg-sky-100 text-sky-900',
  sent: 'bg-emerald-50 text-emerald-900',
  delivered: 'bg-emerald-100 text-emerald-900',
  bounced: 'bg-rose-100 text-rose-900',
  delayed: 'bg-amber-100 text-amber-900',
  complained: 'bg-rose-100 text-rose-900',
  suppressed: 'bg-rose-100 text-rose-900',
  delivery_failed: 'bg-rose-100 text-rose-900',
  failed: 'bg-rose-100 text-rose-900',
};

async function performCommunicationAction(request: typeof operationsFetch, reservationId: string, kind: ReservationEmailKind, action: Action) {
  if (action.action === 'create') {
    const flag = reservationEmailKinds.find((entry) => entry.id === kind)!.flag;
    const { emails } = await request<{ emails: { sent: boolean; deferred?: boolean }[] }>('/api/admin/reservas', {
      method: 'PATCH', body: JSON.stringify({ reservationId, sendEmailNow: true, [flag]: true }),
    });
    return emails.some((email) => email.deferred) ? 'Voucher programado' : 'Correo enviado';
  }
  const result = await request<{ deferred?: boolean }>('/api/admin/emails', { method: 'POST', body: JSON.stringify(action) });
  return result.deferred ? 'Voucher programado' : 'Correo aceptado por Resend';
}

function rowAction(row: Row, checkedAt: string): { label: string; input: Action } | null {
  const { job, kind, blocked, recipientChanged } = row;
  if (blocked || kind === 'voucher' && row.historicalSend) return null;
  if (job && !recipientChanged) {
    if (job.status === 'failed') return { label: 'Reintentar', input: { action: 'retry', jobId: job.id } };
    if (job.status === 'pending' && (!job.nextAttemptAt || job.nextAttemptAt <= checkedAt)) {
      return { label: 'Enviar ahora', input: { action: 'sendNow', jobId: job.id } };
    }
    if (job.status === 'pending' || job.status === 'sending' || kind === 'voucher' && job.status === 'sent') return null;
  }
  const resend = job?.status === 'sent' || row.historicalSend;
  const label = kind === 'internal' ? (resend ? 'Reenviar aviso' : 'Enviar aviso')
    : kind === 'voucher' ? (row.voucherScheduledFor && row.voucherScheduledFor > checkedAt ? 'Programar voucher' : 'Enviar voucher')
      : resend && !recipientChanged ? 'Reenviar enlace' : 'Enviar enlace';
  return { label, input: { action: 'create' } };
}

function rowTiming(row: Row, status: string) {
  const { job } = row;
  if (row.historicalSend) {
    return row.historicalSend.sentAt ? `Fecha registrada: ${adminDateTimeLabel(row.historicalSend.sentAt)}` : 'Sin fecha registrada.';
  }
  if (!job) return null;
  if (job.receipt) return `${job.receipt.source === 'lookup' ? 'Consultado en Resend' : 'Informado por Resend'}: ${adminDateTimeLabel(job.receipt.occurredAt)}`;
  if (status === 'sent') {
    const sent = job.providerMessageId ? 'Aceptado por Resend' : 'Envío registrado';
    return job.sentAt ? `${sent}: ${adminDateTimeLabel(job.sentAt)}` : `${sent} · Sin hora registrada`;
  }
  if (status === 'scheduled' && job.nextAttemptAt) return `Programado: ${adminDateTimeLabel(job.nextAttemptAt)}`;
  if (status === 'failed') return job.nextAttemptAt ? `Próximo intento: ${adminDateTimeLabel(job.nextAttemptAt)}` : 'Sin reintento automático';
  if (status === 'sending' && job.updatedAt) return `En curso desde: ${adminDateTimeLabel(job.updatedAt)}`;
  if (status === 'cancelled' && (job.cancelledAt ?? job.updatedAt)) return `Cancelado: ${adminDateTimeLabel(job.cancelledAt ?? job.updatedAt)}`;
  if (status === 'pending') return job.nextAttemptAt ? `Listo para despacho desde: ${adminDateTimeLabel(job.nextAttemptAt)}` : 'Sin horario de despacho registrado.';
  return null;
}

export default function ReservationCommunicationPanel({ reservationId, sourceUpdatedAt, disabled, request = operationsFetch, onSummary }: {
  onSummary?: (data: ReservationCommunication | null) => void;
  reservationId: string;
  sourceUpdatedAt?: number;
  disabled?: boolean;
  request?: typeof operationsFetch;
}) {
  const [data, setData] = useState<ReservationCommunication | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(false);
  const [acting, setActing] = useState<ReservationEmailKind | null>(null);
  const activeRequest = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setRefreshing(true);
    try {
      const params = new URLSearchParams({ reservationId, summary: '1' });
      const summary = await request<ReservationCommunication>(`/api/admin/emails?${params}`, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setData(summary);
        onSummary?.(summary);
        setStale(false);
      }
    } catch {
      if (!controller.signal.aborted) { setStale(true); onSummary?.(null); }
    } finally {
      if (!controller.signal.aborted) {
        setRefreshing(false);
        activeRequest.current = null;
      }
    }
  }, [request, reservationId, onSummary]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    return () => { window.clearTimeout(initial); activeRequest.current?.abort(); };
  }, [refresh, sourceUpdatedAt]);

  const refreshWhileVisible = data?.refreshWhileVisible ?? false;
  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'visible' && !activeRequest.current) void refresh();
    };
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('focus', refreshVisible);
    const timer = refreshWhileVisible ? window.setInterval(refreshVisible, 20_000) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('focus', refreshVisible);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [refresh, refreshWhileVisible]);

  async function execute(kind: ReservationEmailKind, action: Action) {
    if (acting) return;
    setActing(kind);
    try {
      toast.success(await performCommunicationAction(request, reservationId, kind, action));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo completar el envío.');
    } finally {
      await refresh();
      setActing(null);
    }
  }

  const historyView = data?.rows.some(({ job, previousSentAt }) => job?.status === 'sent' || previousSentAt) ? 'sent'
    : data?.rows.some(({ job }) => job?.status === 'failed') ? 'problems'
      : data?.rows.some(({ job }) => job?.status === 'pending' || job?.status === 'sending') ? 'queue'
        : data?.rows.some(({ job }) => job?.status === 'cancelled') ? 'cancelled' : 'queue';

  return (
    <section aria-label="Comunicación" className="space-y-3" aria-busy={refreshing}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2>{onSummary ? <><Mail size={23} aria-hidden/>Comunicaciones de la reserva</> : 'Comunicación'}</h2>
          <p className="text-sm text-slate-600">Envíos vinculados a esta reserva.</p>
        </div>
        <Button type="button" size={onSummary ? 'sm' : 'icon-sm'} variant="outline" aria-label="Actualizar comunicación" disabled={refreshing || acting !== null} onClick={() => void refresh()}>
          <RefreshCw aria-hidden="true" className={refreshing ? 'animate-spin' : undefined} />{onSummary && 'Actualizar'}
        </Button>
      </div>
      {stale && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        {data ? 'No se pudo actualizar. Se muestran los últimos datos consultados.' : 'No se pudo consultar la comunicación de esta reserva.'}
      </p>}
      {!data && !stale && <p role="status" className="text-sm text-slate-600">Consultando envíos…</p>}
      {data && (
        <>
          {!data.sendingAvailable && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">El servicio de correo no está disponible ahora.</p>}
          <ul role="list" className="space-y-2">
            {data.rows.map((row) => {
              const { job, kind } = row;
              const Icon = icons[kind];
              const status = reservationEmailStatus(row, data.checkedAt);
              const action = rowAction(row, data.checkedAt);
              const timing = rowTiming(row, status);
              const reason = job?.receipt?.reason ?? job?.lastError;
              const recipient = job || status === 'legacy' ? job?.to : row.expectedRecipient;
              const previous = row.previousSentAt && !['sent', 'delivered'].includes(status) ? row.previousSentAt : null;

              return (
                <li key={kind} className="rounded-xl bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <h3 className="flex items-center gap-2"><Icon aria-hidden="true" size={16} />{reservationEmailKinds.find((entry) => entry.id === kind)!.label}</h3>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${tones[status] ?? 'bg-slate-200 text-slate-700'}`}>
                      {labels[status] ?? 'Estado sin informar'}
                    </span>
                  </div>
                  {recipient && <p className="mt-1 break-all text-sm text-slate-600">{job ? 'Para' : 'Destinatario previsto'}: {recipient}</p>}
                  {kind !== 'internal' && recipient && isCorporateEmail(recipient) &&
                    <p className="mt-1 text-sm text-amber-900">Casilla de BAFT. Verificá si el titular recibió la documentación por otro canal.</p>}
                  {(job || status === 'legacy') && !recipient && <p className="mt-1 text-sm text-slate-600">Destinatario no registrado.</p>}
                  {timing && <p className="mt-1 text-sm text-slate-600">{timing}</p>}
                  {status === 'failed' && job?.updatedAt && <p className="mt-1 text-sm text-slate-600">Último intento: {adminDateTimeLabel(job.updatedAt)}</p>}
                  {row.voucherScheduledFor && row.voucherScheduledFor > data.checkedAt && (
                    <p className="mt-1 text-sm text-slate-600">Horario previsto: {adminDateTimeLabel(row.voucherScheduledFor)}. Todavía no está en cola.</p>
                  )}
                  {job && job.attempts > 0 && <p className="mt-1 text-sm text-slate-600">Intentos registrados: {job.attempts}</p>}
                  {row.blocked && !['sent', 'delivered', 'legacy'].includes(status) && <p className="mt-1 text-sm text-amber-900">{row.blocked}</p>}
                  {row.recipientChanged && <p className="mt-1 break-all text-sm text-amber-900">Este envío corresponde a datos anteriores del titular{row.expectedRecipient ? ` · Actual: ${row.expectedRecipient}` : ''}.</p>}
                  {previous && <p className="mt-1 text-sm text-slate-600">Envío anterior: {adminDateTimeLabel(previous)}</p>}
                  {reason && <details className="mt-1 text-sm text-slate-700"><summary className="cursor-pointer">Ver motivo</summary><p className="mt-1 break-words">{reason}</p></details>}
                  {action && (
                    <Button type="button" size="sm" variant="outline" className="mt-2"
                      disabled={disabled || stale || !data.sendingAvailable || !!acting} onClick={() => void execute(kind, action.input)}>
                      {acting === kind ? 'Procesando…' : action.label}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600">Consultado: {adminDateTimeLabel(data.checkedAt)}</p>
            <Button asChild size="sm" variant="ghost"><Link href={`/admin/emails?${new URLSearchParams({ reservationId, view: historyView })}`}>Ver historial</Link></Button>
          </div>
        </>
      )}
    </section>
  );
}
