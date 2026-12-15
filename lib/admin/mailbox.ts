import type { EmailQueueJob } from './email-queue';
import { argentinaDateKey } from './dates.ts';
import { isCorporateEmail } from '../reservas/customer-contact.ts';

export const mailKinds: Record<string, string> = {
  cliente_confirmacion_compra: 'Confirmación', cliente_cancelacion: 'Cancelación',
  cliente_voucher_48hs: 'Voucher', cliente_confirmacion: 'Voucher',
  admin_aviso: 'Equipo', vendedor_aviso: 'Vendedor',
};

export const deliveryLabels = {
  delivered: 'Entregado', bounced: 'Rebotado', failed: 'Falló la entrega',
  delayed: 'Entrega demorada', complained: 'Reporte de spam', suppressed: 'Suprimido',
};

export function mailDate(job: EmailQueueJob) {
  if (job.status === 'sent') return job.sentAt;
  if (job.status === 'cancelled') return job.cancelledAt ?? job.updatedAt;
  return job.nextAttemptAt ?? job.updatedAt;
}

export function mailDay(time: string | null | undefined) {
  return time && Number.isFinite(Date.parse(time)) ? argentinaDateKey(new Date(time)) : '';
}

export function shiftDay(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10);
}

export function calendarRange(date: string, week: boolean) {
  const first = week ? date : `${date.slice(0, 7)}-01`;
  const from = shiftDay(first, -((new Date(first).getUTCDay() + 6) % 7));
  const length = week ? 7 : Math.ceil((new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7), 1)).getTime()
    - Date.parse(from)) / 604_800_000) * 7;
  return { from, until: shiftDay(from, length), days: Array.from({ length }, (_, i) => shiftDay(from, i)) };
}

export const clearFilters = { type: '', receipt: '', channel: '', origin: '', contact: '', field: 'Envío', day: '' };
export type MailFilters = typeof clearFilters;
const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function matchesMail(job: EmailQueueJob, filters: MailFilters, query: string) {
  const p = job.passenger;
  if (filters.origin && p?.origin !== filters.origin) return false;
  if (filters.type && mailKinds[job.type] !== filters.type || filters.channel && p?.channel !== filters.channel) return false;
  if (filters.receipt && (job.status !== 'sent' || (job.receipt?.status ?? 'none') !== filters.receipt)) return false;
  if (filters.contact === 'baft' && !(job.type.startsWith('cliente_') && isCorporateEmail(job.to))) return false;
  if (filters.contact === 'missing' && (!p || p.email.trim())) return false;
  if (filters.contact === 'customer' && (!job.type.startsWith('cliente_') || !job.to || isCorporateEmail(job.to))) return false;
  if (filters.day && filters.day !== (filters.field === 'Salida' ? p?.departure :
    filters.field === 'Compra' ? mailDay(p?.purchased) : mailDay(mailDate(job)))) return false;
  const needle = normalize(query.trim().replace(/^#/, ''));
  if (!needle) return true;
  const phone = needle.replace(/\D/g, '');
  return normalize([job.reservationCode, job.to, p?.email, p?.name, p?.excursion].join(' ')).includes(needle)
    || !!(phone && /^[+\d ()-]+$/.test(needle) && p?.phone.replace(/\D/g, '').includes(phone));
}
