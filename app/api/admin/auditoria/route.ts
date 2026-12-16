import { FieldPath, Timestamp, type DocumentData, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { guardAdmin } from '@/lib/vendor-admin';
import { auditActions, auditModules, type AuditedArchive, type AuditChange, type AuditEvent } from '@/lib/admin/audit';
import { auditActor, auditChanges, auditCollection } from '@/lib/admin/audit-server';
import { adminCreationTime, dateOnly } from '@/lib/admin/dates';
import { normalizeSalesReservationCode, salesReservationCodeValues } from '@/lib/admin/sales-search';
import { deletionArchiveSource, ReservationArchiveConflict, restoreArchivedReservation } from '@/lib/admin/reservation-deletion';
import { serializeFirestoreData } from '@/lib/utils/serialize';
import { getOwnedAttachmentKey } from '@/lib/admin/reservation-attachments';
import { readBlobForPreview } from '@/lib/blob';
import { MAX_MULTIPART_FILE_BYTES } from '@/lib/utils/imageValidation';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };
const pageSize = 25;
const idPattern = /^[\w-]{1,128}$/;
function text(value: unknown) { return typeof value === 'string' ? value : ''; }
function dateLabel(value: unknown) {
  if (value instanceof Timestamp) {
    const seconds = new Date(value.seconds * 1000).toISOString();
    return seconds.replace('.000Z', `.${String(value.nanoseconds).padStart(9, '0')}Z`);
  }
  const time = adminCreationTime(value);
  return time === undefined ? null : new Date(time).toISOString();
}
function normal(value: string) { return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es'); }
const searchableChanges = new Set(['reservationId', 'reservationCode', 'paymentId', 'orderId', 'registroOrigen', 'eventoOrigen', 'excursión']);
function matchesEvent(data: DocumentData, search: string) {
  const changes: AuditChange[] = Array.isArray(data.changes) ? data.changes : [];
  const identifiers = changes.filter((change) => searchableChanges.has(change?.field)).map(({ after }) => after);
  return normal([data.recordId, data.label, ...identifiers].join(' ')).includes(search);
}
function archiveRow(id: string, value: DocumentData): AuditedArchive {
  const snapshotId = idPattern.test(text(value.snapshotId)) ? text(value.snapshotId) : null;
  return { id, code: String(value.reservationCode ?? value.financialSnapshot?.reservationCode ?? id), customer: text(value.financialSnapshot?.customerName),
    excursion: text(value.financialSnapshot?.packageTitle), deletedAt: dateLabel(value.deletedAt), deletedBy: text(value.deletedBy) || null,
    restoredAt: dateLabel(value.restoredAt), restorable: Boolean(snapshotId && !value.restoredAt), snapshotId };
}
function auditRow(doc: QueryDocumentSnapshot) {
  const { changes: _changes, recordedAt, ...row } = doc.data();
  return { ...row, id: doc.id, recordedAt: dateLabel(recordedAt) };
}

export async function GET(request: Request) {
  if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Autenticación inválida' }, { status: 401, headers });
  }
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const params = new URL(request.url).searchParams;
  const { db } = guard;
  const archives = db.collection('reservationDeletionArchives');
  const events = db.collection(auditCollection);
  const archiveId = params.get('archive');
  const eventId = params.get('event');

  try {
    if (archiveId !== null || eventId !== null) {
      const id = archiveId ?? eventId ?? '';
      if (!idPattern.test(id)) return NextResponse.json({ error: 'Identificador inválido.' }, { status: 400 });
      if (eventId !== null) {
        const event = await events.doc(id).get();
        if (!event.exists) return NextResponse.json({ error: 'Evento no encontrado.' }, { status: 404 });
        const data = event.data()!;
        return NextResponse.json({ ...data, id, recordedAt: dateLabel(data.recordedAt) }, { headers });
      }
      const archive = await archives.doc(id).get();
      if (!archive.exists) return NextResponse.json({ error: 'Archivo no encontrado.' }, { status: 404 });
      const data = archive.data()!;
      const snapshotId = params.get('snapshot');
      if (snapshotId !== null && !idPattern.test(snapshotId)) {
        return NextResponse.json({ error: 'Copia de reserva inválida.' }, { status: 400, headers });
      }
      const source = deletionArchiveSource(archive.ref, snapshotId ? { snapshotId } : data);
      const attachmentId = params.get('attachment');
      if (attachmentId !== null) {
        if (!idPattern.test(attachmentId) || source.path === archive.ref.path) return NextResponse.json({ error: 'Comprobante inválido.' }, { status: 404 });
        const attachments = (await source.get()).get('reservation.attachments');
        const attachment = Array.isArray(attachments) ? attachments.find((item) => item?.id === attachmentId) : null;
        const key = attachment && getOwnedAttachmentKey(id, attachment);
        if (!key) return NextResponse.json({ error: 'Comprobante no disponible.' }, { status: 404 });
        const bytes = await readBlobForPreview(key, MAX_MULTIPART_FILE_BYTES, AbortSignal.timeout(8_000));
        if (!bytes) return NextResponse.json({ error: 'Comprobante no disponible.' }, { status: 404 });
        return new Response(Buffer.from(bytes), { headers: { ...headers, 'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff' } });
      }
      const [snapshot, payments, ledger] = await Promise.all([
        source.path !== archive.ref.path ? source.get() : null,
        source.collection('payments').get(),
        db.collection('operationsLedger').where('reservationId', '==', id).get(),
      ]);
      if (snapshotId && !snapshot?.exists) return NextResponse.json({ error: 'Copia no encontrada.' }, { status: 404, headers });
      const reservation = snapshot?.get('reservation') ?? data.financialSnapshot ?? {};
      const summary = archiveRow(id, data);
      const previousVersion = Boolean(snapshotId && snapshotId !== summary.snapshotId);
      return NextResponse.json(serializeFirestoreData({
        archive: {
          ...summary,
          code: String(reservation.reservationCode ?? summary.code),
          customer: text(reservation.customerName) || summary.customer,
          excursion: text(reservation.packageTitle ?? reservation.experienceTitle) || summary.excursion,
          deletedAt: dateLabel(snapshot?.get('deletedAt')) ?? summary.deletedAt,
          deletedBy: text(snapshot?.get('deletedBy')) || summary.deletedBy,
          snapshotId: snapshotId ?? summary.snapshotId,
          restorable: summary.restorable && !previousVersion && Boolean(snapshot?.get('reservation.status')) && payments.size === data.paymentEventCount,
          restoredAt: previousVersion ? dateLabel(snapshot?.get('restoredAt')) : summary.restoredAt,
        },
        reservation: {
          status: reservation.status ?? null, date: reservation.date ?? null, people: reservation.people ?? null,
          amountTotal: reservation.amountTotal ?? null, currency: reservation.currency ?? null,
          email: reservation.customerEmail ?? null, phone: reservation.customerPhone ?? null,
          extras: Array.isArray(reservation.selectedExtras) ? reservation.selectedExtras : [],
          attachments: Array.isArray(reservation.attachments) ? reservation.attachments.filter(Boolean).map((item: { name?: unknown; id?: unknown; key?: unknown; url?: unknown }) =>
            ({ name: text(item.name) || 'Comprobante', id: idPattern.test(text(item.id)) && getOwnedAttachmentKey(id, item) ? item.id : null })) : [],
          history: Array.isArray(reservation.statusHistory) ? reservation.statusHistory.filter(Boolean) : [],
        },
        payments: [...payments.docs, ...ledger.docs].map((doc) => {
          const movement = doc.data();
          return { id: doc.id, kind: movement.kind ?? movement.movementType ?? 'payment', amount: movement.amount ?? null,
            currency: movement.currency ?? null, status: movement.status ?? null, method: movement.method ?? null,
            occurredAt: dateLabel(movement.occurredAt ?? movement.createdAt), recordedBy: movement.recordedBy ?? null };
        }),
      }), { headers });
    }

    if (params.get('view') === 'history') {
      const code = normalizeSalesReservationCode(params.get('q') ?? '');
      if (!code) return NextResponse.json({ error: 'Ingresá el código completo de la reserva.' }, { status: 400, headers });
      const codes = salesReservationCodeValues(code);
      const [live, archived] = await Promise.all([
        db.collection('reservas').where('reservationCode', 'in', codes).limit(2).get(),
        archives.where('reservationCode', 'in', codes).limit(2).get(),
      ]);
      const record = live.docs[0] ?? archived.docs[0];
      if (!record) return NextResponse.json({ rows: [], next: null }, { headers });
      const row = record.data();
      const isLive = live.docs.length > 0;
      const source = isLive ? record.ref : deletionArchiveSource(record.ref, row);
      const [saved, payments, ledger, audits] = await Promise.all([
        !isLive && source.path !== record.ref.path ? source.get() : null,
        source.collection('payments').get(),
        db.collection('operationsLedger').where('reservationId', '==', record.id).get(),
        events.where('recordId', '==', record.id).get(),
      ]);
      const original = isLive ? row : saved?.get('reservation') ?? row.financialSnapshot ?? {};
      const label = [original.reservationCode || code, original.customerName].filter(Boolean).join(' · ');
      const list: AuditEvent[] = [];
      for (const event of audits.docs) {
        const data = event.data();
        if (data.module !== 'commissions') continue;
        list.push({ ...data, id: event.id, recordedAt: dateLabel(data.recordedAt) } as AuditEvent);
      }
      const history: DocumentData[] = Array.isArray(original.statusHistory) ? original.statusHistory.filter(Boolean) : [];
      for (const [index, event] of history.entries()) {
        list.push({ id: `history-${index}`, recordId: record.id, label, module: 'reservations', action: event.status === 'cancelled' ? 'cancel' : index === 0 ? 'create' : 'update',
          recordedAt: dateLabel(event.createdAt), actor: {
            uid: null, email: text(event.actorEmail) || null, role: ['admin', 'vendor', 'system'].includes(event.actor) ? event.actor : 'unknown',
            ip: null, browser: null,
          }, changes: auditChanges({ Estado: history[index - 1]?.status }, { Estado: event.status, Nota: event.note }) });
      }
      for (const payment of [...payments.docs, ...ledger.docs]) {
        const value = payment.data();
        list.push({ id: `${payment.ref.path}`, recordId: record.id, label, module: 'payments',
          action: value.kind === 'reversal' || value.movementType === 'refund' ? 'reversal' : 'payment',
          recordedAt: dateLabel(value.createdAt), actor: { uid: null, email: text(value.recordedBy) || null, role: value.source === 'system' ? 'system' : 'unknown', ip: null, browser: null },
          changes: [
            { field: 'Tipo', before: null, after: value.kind ?? value.movementType ?? 'payment' },
            { field: 'Importe en centavos', before: null, after: value.amount ?? null },
            { field: 'Moneda', before: null, after: value.currency ?? null },
            { field: 'Fecha del movimiento', before: null, after: dateLabel(value.occurredAt) },
          ],
        });
      }
      list.sort((a, b) => (b.recordedAt ?? '').localeCompare(a.recordedAt ?? ''));
      return NextResponse.json({ rows: list, next: null }, { headers });
    }

    const archivedOnly = params.get('view') === 'archives';
    const moduleFilter = params.get('module') ?? '';
    const action = params.get('action') ?? '';
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    const search = normal((params.get('q') ?? '').trim().replace(/^#\s*/, '').slice(0, 120));
    const actor = normal((params.get('actor') ?? '').trim().slice(0, 120));
    if (moduleFilter && !Object.hasOwn(auditModules, moduleFilter) || action && !Object.hasOwn(auditActions, action) ||
      from && !dateOnly(from) || to && !dateOnly(to) || from && to && from > to) {
      return NextResponse.json({ error: 'Revisá los filtros de auditoría.' }, { status: 400 });
    }
    const dateField = archivedOnly ? 'deletedAt' : 'recordedAt';
    let query: Query = archivedOnly ? archives : events;
    if (from) query = query.where(dateField, '>=', Timestamp.fromDate(new Date(`${from}T00:00:00-03:00`)));
    if (to) query = query.where(dateField, '<', Timestamp.fromMillis(Date.parse(`${to}T00:00:00-03:00`) + 86_400_000));
    query = query.orderBy(dateField, 'desc').orderBy(FieldPath.documentId(), 'desc');
    const cursor = params.get('cursor');
    if (cursor) {
      const [seconds, nanoseconds, id, ...extra] = cursor.split(':');
      const sec = Number(seconds), ns = Number(nanoseconds);
      if (extra.length || !/^-?\d+$/.test(seconds) || !/^\d+$/.test(nanoseconds) ||
        !Number.isSafeInteger(sec) || sec < -62135596800 || sec > 253402300799 ||
        ns < 0 || ns >= 1_000_000_000 || !idPattern.test(id ?? '')) {
        return NextResponse.json({ error: 'Página inválida.' }, { status: 400 });
      }
      query = query.startAfter(new Timestamp(sec, ns), id);
    }
    const candidates = (await query.limit(151).get()).docs;
    const rows = [];
    let index = 0;
    for (; index < Math.min(150, candidates.length) && rows.length < pageSize; index++) {
      const doc = candidates[index];
      const data = doc.data();
      if (archivedOnly) {
        const archive = archiveRow(doc.id, data);
        if (!search || normal([archive.id, archive.code, archive.customer, archive.excursion].join(' ')).includes(search)) rows.push(archive);
      } else if ((!moduleFilter || data.module === moduleFilter) && (!action || data.action === action) &&
        (!actor || normal(`${text(data.actor?.email)} ${text(data.actor?.uid)} ${text(data.actor?.role)}`).includes(actor)) &&
        (!search || normal(doc.id).includes(search) || matchesEvent(data, search))) {
        rows.push(auditRow(doc));
      }
    }
    const last = candidates[index - 1];
    const position = last?.get(dateField);
    return NextResponse.json({ rows,
      next: index < candidates.length && position instanceof Timestamp ? `${position.seconds}:${position.nanoseconds}:${last.id}` : null,
    }, { headers });
  } catch (error) {
    console.error('[auditoria] No se pudo leer el historial', error);
    return NextResponse.json({ error: 'No se pudo consultar Auditoría.' }, { status: 500, headers });
  }
}

export async function POST(request: Request) {
  if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Autenticación inválida' }, { status: 401, headers });
  }
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  const body = await request.json().catch(() => null);
  if (body?.action !== 'restore' || typeof body.id !== 'string' || !idPattern.test(body.id) ||
      typeof body.snapshotId !== 'string' || !idPattern.test(body.snapshotId)) {
    return NextResponse.json({ error: 'Seleccioná una reserva eliminada.' }, { status: 400 });
  }
  try {
    await restoreArchivedReservation(guard.db, body.id, auditActor(request, guard.user), body.snapshotId);
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    if (error instanceof ReservationArchiveConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[auditoria] No se pudo restaurar la reserva', error);
    return NextResponse.json({ error: 'No se pudo restaurar la reserva.' }, { status: 500 });
  }
}
