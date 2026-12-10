import { FieldValue, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { putReservationBlob } from '@/lib/blob';
import { buildReservationAttachment } from '@/lib/reservas/attachments';
import { prepareReservationUpload, uploadAndLinkReservationAttachment } from '@/lib/reservas/attachment-upload';
import { MAX_MULTIPART_FILE_BYTES } from '@/lib/utils/imageValidation';
import { appendAuditEvent } from '@/lib/admin/audit-server';
import type { AuditActor } from '@/lib/admin/audit';

type AttachmentAccess = {
  role: 'admin' | 'vendor';
  actor?: AuditActor;
  canAttach?: (reservation: DocumentData) => boolean;
};

export async function uploadReservationAttachment(request: Request, db: Firestore, id: string, access: AttachmentAccess) {
  if (!/^[\w-]{1,128}$/.test(id)) return NextResponse.json({ error: 'Reserva inválida.' }, { status: 400 });

  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: 'Seleccioná un archivo válido.' }, { status: 400 });
  if (file.size > MAX_MULTIPART_FILE_BYTES) return NextResponse.json({ error: 'El adjunto no puede superar 4 MB.' }, { status: 413 });

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const upload = prepareReservationUpload(id, file, bytes);
    if (!upload) return NextResponse.json({ error: 'Usá un PDF, JPG, PNG o WebP válido.' }, { status: 415 });

    const ref = db.collection('reservas').doc(id);
    const initial = (await ref.get()).data();
    const unavailable = () => NextResponse.json({
      error: access.role === 'admin' ? 'La reserva ya no existe.' : 'La reserva no está disponible para adjuntar archivos.',
    }, { status: 404 });
    if (!initial || (access.canAttach && !access.canAttach(initial))) return unavailable();

    const hasAttachment = (reservation: DocumentData) =>
      Array.isArray(reservation.attachments) && reservation.attachments.some((item) => item?.key === upload.key);
    if (hasAttachment(initial)) return NextResponse.json({ ok: true });

    const result = await uploadAndLinkReservationAttachment(
      upload,
      (item) => putReservationBlob(item.key, bytes, item.type),
      (item) => db.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data();
        if (!current || (access.canAttach && !access.canAttach(current))) return false;
        if (!hasAttachment(current)) {
          tx.update(ref, {
            attachments: FieldValue.arrayUnion(buildReservationAttachment({ ...item, uploadedBy: access.role }, new Date())),
            updatedAt: FieldValue.serverTimestamp(),
          });
          if (access.actor) appendAuditEvent(db, tx, access.actor, {
            module: 'reservations', action: 'update', recordId: id, label: current.reservationCode || id,
            after: { attachment: item.name, type: item.type },
          });
        }
        return true;
      }),
    );

    if (result.status === 'linked') return NextResponse.json({ ok: true });
    if (result.status === 'reservation-missing') return unavailable();

    const reference = crypto.randomUUID();
    console.error('[reserva/adjuntos]', { reference, stage: result.status, name: (result.error as Error)?.name });
    return NextResponse.json({
      reference,
      error: result.status === 'storage-error'
        ? 'No se pudo subir el archivo a R2. Podés reintentar.'
        : 'El archivo se subió, pero no se pudo vincular a la reserva. Reintentá para completar la operación.',
    }, { status: 502 });
  } catch (error) {
    const reference = crypto.randomUUID();
    console.error('[reserva/adjuntos]', { reference, stage: 'prepare', name: (error as Error)?.name });
    return NextResponse.json({ error: 'No se pudo preparar el adjunto de la reserva.', reference }, { status: 500 });
  }
}
