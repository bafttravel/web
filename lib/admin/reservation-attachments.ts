import 'server-only';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { deleteBlobAsset } from '@/lib/blob';
import { buildReservationAttachment, type ReservationAttachmentInput } from '@/lib/reservas/attachments';
import { appendAuditEvent } from './audit-server';
import type { AuditActor } from './audit';

export function getOwnedAttachmentKey(reservationId: string, attachment: Record<string, unknown>): string | null {
  if (typeof attachment?.url !== 'string' || !process.env.R2_PUBLIC_BASE) return null;
  try {
    const base = new URL(process.env.R2_PUBLIC_BASE);
    const url = new URL(attachment.url);
    const prefix = `${base.pathname.replace(/\/+$/, '')}/`;
    if (url.origin !== base.origin || !url.pathname.startsWith(prefix)) return null;
    const key = decodeURIComponent(url.pathname.slice(prefix.length));
    if (attachment.key && attachment.key !== key) return null;
    const scopedPrefix = `reservas/${reservationId}/`;
    if (key.startsWith(scopedPrefix) && /^[a-f0-9]{64}\.(pdf|jpg|png|webp)$/.test(key.slice(scopedPrefix.length))) return key;
    // Older reservation attachments used a UUID-prefixed filename at the bucket root.
    return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[^/\\]+$/i.test(key) ? key : null;
  } catch {
    return null;
  }
}

export async function linkReservaAttachments(db: Firestore, id: string, attachments: ReservationAttachmentInput[], actor?: AuditActor) {
  const ref = db.collection('reservas').doc(id);
  const now = Timestamp.now();
  const linked = attachments.map((attachment) => buildReservationAttachment(attachment, now));
  await db.runTransaction(async (tx) => {
    const reservation = await tx.get(ref);
    if (!reservation.exists) throw new Error('La reserva no existe.');
    tx.update(ref, { attachments: FieldValue.arrayUnion(...linked), updatedAt: now });
    if (actor) appendAuditEvent(db, tx, actor, {
      module: 'reservations', action: 'update', recordId: id, label: reservation.get('reservationCode') || id,
      after: { attachmentsAdded: linked.map(({ id, name, type }) => ({ id, name, type })) },
    });
  });
}

export async function removeReservaAttachmentsById(db: Firestore, id: string, attachmentIds: string[], actor?: AuditActor) {
  const ref = db.collection('reservas').doc(id);
  const keys = await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const attachments = snapshot.data()?.attachments;
    if (!Array.isArray(attachments)) return [];
    const remaining = attachments.filter((attachment) => !attachmentIds.includes(attachment?.id));
    if (remaining.length === attachments.length) return [];

    const remainingKeys = new Set(remaining.map((attachment) => getOwnedAttachmentKey(id, attachment)));
    const removed = attachments.filter((attachment) => attachmentIds.includes(attachment?.id));
    const removedKeys = removed
      .map((attachment) => getOwnedAttachmentKey(id, attachment))
      .filter((key): key is string => Boolean(key) && !remainingKeys.has(key));
    const retainedKeys = new Set<string | null>();
    if (removedKeys.length) {
      const archives = db.collection('reservationDeletionArchives').doc(id).collection('snapshots').select('reservation.attachments');
      const versions = await tx.get(archives);
      for (const version of versions.docs) {
        const retained = version.get('reservation.attachments');
        if (Array.isArray(retained)) {
          for (const attachment of retained) retainedKeys.add(getOwnedAttachmentKey(id, attachment));
        }
      }
    }
    tx.update(ref, { attachments: remaining, updatedAt: FieldValue.serverTimestamp() });
    if (actor) appendAuditEvent(db, tx, actor, {
      module: 'reservations', action: 'update', recordId: id, label: snapshot.get('reservationCode') || id,
      before: { attachmentsRemoved: removed.map(({ id, name, type }) => ({ id, name, type })) },
    });
    return [...new Set(removedKeys.filter((key) => !retainedKeys.has(key)))];
  });

  const results = await Promise.allSettled(keys.map(deleteBlobAsset));
  const failures = results.filter((result) => result.status === 'rejected').length;
  if (failures) console.error('[reserva/adjuntos] No se pudieron borrar objetos desvinculados', { id, failures });
  return failures;
}
