'use client';

import { useRef } from 'react';
import EmailQueueManager, { type EmailQueueLoader, type EmailQueuePerformer } from '@/components/admin/EmailQueueManager';
import { emailQueueTabs, type EmailQueueJob } from '@/lib/admin/email-queue';
import { canCancelEmailJob } from '@/lib/sales/email-jobs';

function fixtureJobs(): EmailQueueJob[] {
  const base: EmailQueueJob = {
    id: '', type: 'cliente_confirmacion_compra', status: 'pending', subject: 'Tu reserva en BAFT',
    to: 'pasajero@example.test', reservationId: 'fixture-r1', reservationCode: '000088',
    nextAttemptAt: '2020-10-17T12:00:00Z', sentAt: null, cancelledAt: null,
    updatedAt: '2020-10-17T12:00:00Z', createdAt: '2020-10-17T12:00:00Z',
    cancelledBy: null, attempts: 0, lastError: null, providerMessageId: null,
    passenger: { name: 'María López', email: 'pasajero@example.test', phone: '+54 9 11 5555 5500', excursion: 'Glaciar Perito Moreno',
      channel: 'WhatsApp', origin: 'Manual', departure: '2099-10-21', purchased: '2020-10-17T12:00:00Z' },
  };
  const nextReservation = { reservationId: 'fixture-r2', reservationCode: '000087', to: 'otra@example.test',
    passenger: { ...base.passenger!, email: 'otra@example.test', name: 'Santiago Ruiz', excursion: 'Lago Argentino', channel: 'Web', origin: 'Web' as const } };
  return [
    { ...base, id: 'fixture-confirmation' },
    { ...base, id: 'fixture-voucher', type: 'cliente_voucher_48hs', nextAttemptAt: '2099-10-20T14:00:00Z' },
    { ...base, id: 'fixture-sending', type: 'admin_aviso', status: 'sending', to: 'equipo@example.test' },
    { ...base, ...nextReservation, id: 'fixture-failed', status: 'failed', attempts: 2, lastError: 'Detalle técnico simulado' },
    { ...base, ...nextReservation, id: 'fixture-vendor', type: 'vendedor_aviso' },
    { ...base, ...nextReservation, id: 'fixture-sent', type: 'admin_aviso', status: 'sent', sentAt: '2020-10-17T12:05:00Z' },
  ];
}

export default function EmailQueuePreview() {
  const jobs = useRef(fixtureJobs());
  const load: EmailQueueLoader = async ({ view, search, range }) => {
    const query = search.replace(/^#/, '').toLowerCase();
    const matching = jobs.current.filter((job) => !query || job.reservationCode === query || job.to === query);
    const statuses: readonly string[] = emailQueueTabs.find((tab) => tab.id === view)!.statuses;
    const reservation = matching.find((job) => job.reservationCode === query)?.reservationId;
    return {
      jobs: matching.filter(job => range ? !!job.nextAttemptAt && canCancelEmailJob(job.status) &&
        job.nextAttemptAt >= range.from && job.nextAttemptAt < range.until : statuses.includes(job.status)), sendingAvailable: true, nextCursor: null,
      reservation: reservation ? {
        id: reservation, code: query, excursion: 'Excursión de prueba',
        cancellableJobIds: matching.filter((job) => canCancelEmailJob(job.status)).map(({ id }) => id),
      } : null,
    };
  };
  const perform: EmailQueuePerformer = async (action) => {
    if (action.action === 'cancel') {
      const cancellable = jobs.current.filter((job) => action.jobIds.includes(job.id) && canCancelEmailJob(job.status));
      for (const job of cancellable) Object.assign(job, { status: 'cancelled', cancelledBy: 'admin@example.test', cancelledAt: new Date().toISOString() });
      return { cancelled: cancellable.length, skipped: action.jobIds.length - cancellable.length, failed: 0 };
    }
    const job = jobs.current.find(({ id }) => id === action.jobId);
    if (job && action.action === 'retry' && job.status === 'failed') { job.status = 'pending'; return {}; }
    if (job && action.action === 'sendNow' && job.status === 'pending') {
      if (job.type === 'cliente_voucher_48hs') return { deferred: true };
      Object.assign(job, { status: 'sent', sentAt: new Date().toISOString() });
      return {};
    }
    throw new Error('El estado del correo cambió.');
  };
  return <EmailQueueManager loader={load} performer={perform} />;
}
