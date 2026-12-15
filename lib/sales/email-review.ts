import { FieldPath, type DocumentData, type Firestore, type Timestamp } from 'firebase-admin/firestore';
import { isCorporateEmail, whatsappOnlyError } from '../reservas/customer-contact.ts';
import { reservationWhatsAppRecipient } from '../reservas/whatsapp-message.ts';
import { adminCreationTime } from '../admin/dates.ts';
import { reservationBusinessStatus, reservationServiceExecuted } from '../reservas/business-status.ts';
import { calculateVoucherReminderSchedule, sentVoucherMatchesDate } from '../vouchers/schedule.ts';
import { computeVentaFinance } from './finance.ts';
import { canCancelEmailJob } from './email-jobs.ts';

type Cursor = { id: string; date?: string };
const day = 86_400_000;

export function contactRevision(time: Timestamp) {
  return `${time.seconds}:${time.nanoseconds}`;
}

export function reviewDaysUntil(r: DocumentData, now: number) {
  if (r.cancelledByOperator || !['reserved', 'completed'].includes(r.status) ||
      reservationServiceExecuted({ ...r, status: r.status })) return null;
  const schedule = reviewSchedule(r, now);
  if (schedule.kind !== 'scheduled') return null;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: schedule.timeZone }).format(now);
  return (Date.parse(r.date) - Date.parse(today)) / day;
}

function reviewSchedule(r: DocumentData, now: number) {
  return calculateVoucherReminderSchedule({ date: r.date, nowMs: now,
    departureTime: r.operations?.pickupTime || r.pickupPointTime || r.serviceStartTime || r.departureTime,
    timeZone: r.timeZone ?? r.timezone });
}

export function inspectEmails(r: DocumentData, jobs: DocumentData[], paid: boolean, now: number) {
  const issues = new Set<string>();
  const active = jobs.filter(job => canCancelEmailJob(job.status));
  const cancelled = r.cancelledByOperator || r.status === 'cancelled';
  const executed = reservationServiceExecuted({ ...r, status: r.status });
  const schedule = reviewSchedule(r, now);
  const upcoming = !cancelled && !executed && ['reserved', 'completed'].includes(r.status) && schedule.kind === 'scheduled';
  const voucher = (job: DocumentData) => ['cliente_confirmacion', 'cliente_voucher_48hs'].includes(job.type);
  const missingConfirmation = !jobs.some(j => j.type === 'cliente_confirmacion_compra') &&
    !r.emailDelivery?.customerConfirmation?.jobId && !['sent', 'cancelled'].includes(r.emailDelivery?.customerConfirmation?.status);
  const missingVoucher = !jobs.some(voucher) && !r.voucherSent && !r.emailDelivery?.customerVoucher?.jobId &&
    !['sent', 'cancelled'].includes(r.emailDelivery?.customerVoucher?.status);
  const email = String(r.customerEmail ?? '').trim();
  const corporate = isCorporateEmail(email);
  const whatsappOnly = r.whatsappOnly === true && !whatsappOnlyError(r);
  if (upcoming && !whatsappOnly) {
    if (!email) issues.add('Falta el email del titular');
    if (corporate) issues.add('Email corporativo de BAFT como titular');
    if ((!email || corporate) && !reservationWhatsAppRecipient(r)) issues.add('Revisar teléfono de WhatsApp');
    if (paid && missingConfirmation) issues.add('Sin confirmación');
    if (paid && missingVoucher) issues.add('Sin voucher programado');
  }
  const kinds = new Set<string>();
  for (const job of active) {
    const kind = voucher(job) ? 'voucher' : job.type;
    if (kinds.has(kind)) issues.add('Posible duplicado');
    kinds.add(kind);
    if (cancelled && job.type !== 'cliente_cancelacion') issues.add('Pendiente de reserva cancelada');
    if (voucher(job) && !upcoming) issues.add('Voucher sin salida vigente');
    if (job.type?.startsWith('cliente_') && (String(job.to).trim().toLowerCase() !== String(r.customerEmail).trim().toLowerCase() ||
        (r.statusLinkVersion ?? null) !== (job.statusLinkVersion ?? null))) issues.add('Destinatario desactualizado');
    if (job.status === 'failed') issues.add('Envío fallido');
    if (job.status === 'pending' && (adminCreationTime(job.nextAttemptAt) ?? Infinity) <= now) issues.add('Listo para enviar');
  }
  if (upcoming && schedule.kind === 'scheduled') {
    const tracked = jobs.find(j => j.id === r.emailDelivery?.customerVoucher?.jobId);
    if (tracked && !sentVoucherMatchesDate(tracked, r.date, schedule)) issues.add('Voucher con otra fecha');
    if (r.emailDelivery?.customerVoucher?.jobId && !tracked) issues.add('Falta el registro del voucher');
    if (r.emailDelivery?.customerConfirmation?.jobId && !jobs.some(j => j.id === r.emailDelivery.customerConfirmation.jobId)) issues.add('Falta el registro de confirmación');
  }
  const age = now - (adminCreationTime(r.createdAt) ?? 0);
  const repair = upcoming && paid && !!email && !corporate && !r.whatsappOnly && r.operations?.automaticEmails !== false &&
    age >= 120_000 && age < 2 * day && (missingConfirmation || missingVoucher);
  return { issues: [...issues], repair };
}

// 30 is the Firestore limit for an IN query. The historical view is read-only.
export async function reviewEmails(db: Firestore, cursor: Cursor | null, recent: boolean, now = Date.now(), reservationId?: string) {
  const date = (offset: number) => new Date(now + offset * day).toISOString().slice(0, 10);
  const collection = db.collection('reservas');
  let query = recent ? collection.where('date', '>=', date(-1)).where('date', '<=', date(2))
    .orderBy('date').orderBy(FieldPath.documentId()) : collection.orderBy(FieldPath.documentId());
  if (reservationId) query = collection.where(FieldPath.documentId(), '==', reservationId);
  if (cursor) query = recent ? query.startAfter(cursor.date, cursor.id) : query.startAfter(cursor.id);
  const page = await query.limit(30).get();
  const jobs = page.size ? (await db.collection('emailJobs').where('reservationId', 'in', page.docs.map(doc => doc.id))
    .select('reservationId', 'status', 'type', 'to', 'statusLinkVersion', 'nextAttemptAt', 'scheduledReminderAtMs', 'scheduledDepartureAtMs').get()).docs : [];
  const rows = await Promise.all(page.docs.map(async doc => {
    const r = doc.data();
    const history = jobs.filter(j => j.get('reservationId') === doc.id).map(j => ({ ...j.data(), id: j.id }));
    const initial = inspectEmails(r, history, true, now);
    let inspected = initial;
    if (initial.issues.includes('Sin confirmación') || initial.issues.includes('Sin voucher programado')) {
      const payments = await doc.ref.collection('payments').get();
      const finance = computeVentaFinance(r as Parameters<typeof computeVentaFinance>[0],
        payments.docs.map(p => p.data()) as Parameters<typeof computeVentaFinance>[1]);
      inspected = inspectEmails(r, history, reservationBusinessStatus({ status: r.status, complimentary: r.complimentary }, finance) === 'completed', now);
    }
    const daysUntil = inspected.issues.length ? reviewDaysUntil(r, now) : null;
    const contact = !recent && daysUntil !== null ? {
      revision: contactRevision(doc.updateTime), customerEmail: String(r.customerEmail ?? ''),
      customerPhone: String(r.customerPhone ?? ''), customerCountry: String(r.customerCountry ?? ''),
      whatsappOnly: r.whatsappOnly === true, manual: r.createdByAdmin === true || r.paymentMethod === 'admin',
    } : null;
    return { id: doc.id, code: String(r.reservationCode || doc.id), date: String(r.date || ''), daysUntil, contact, ...inspected };
  }));
  const last = page.docs.at(-1);
  return { scanned: page.size, rows: rows.filter(row => row.issues.length),
    cursor: last && page.size === 30 ? { id: last.id, ...(recent && { date: last.get('date') }) } : null };
}
