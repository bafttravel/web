import { NextResponse } from 'next/server';
import { getOwnedAttachmentKey } from '@/lib/admin/reservation-attachments';
import { readBlobForPreview } from '@/lib/blob';
import { MAX_MULTIPART_FILE_BYTES } from '@/lib/utils/imageValidation';
import { guardAdmin } from '@/lib/vendor-admin';

export const runtime = 'nodejs';

export async function GET(request: Request, { params }: { params: Promise<{ id: string; attachmentId: string }> }) {
  if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Autenticación inválida' }, { status: 401 });
  }
  const guard = await guardAdmin(request);
  if (guard instanceof NextResponse) return guard;
  const { id, attachmentId } = await params;
  if (!/^[\w-]{1,128}$/.test(id) || !/^[\w-]{1,128}$/.test(attachmentId)) {
    return NextResponse.json({ error: 'Adjunto inválido' }, { status: 400 });
  }

  try {
    const snapshot = await guard.db.collection('reservas').doc(id).get();
    const attachments = snapshot.data()?.attachments;
    const attachment = Array.isArray(attachments) ? attachments.find((item) => item?.id === attachmentId) : null;
    const key = attachment && getOwnedAttachmentKey(id, attachment);
    if (!key) return NextResponse.json({ error: 'Vista previa no disponible' }, { status: 404 });

    const bytes = await readBlobForPreview(key, MAX_MULTIPART_FILE_BYTES, AbortSignal.timeout(8_000));
    if (!bytes || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') {
      return NextResponse.json({ error: 'Vista previa no disponible' }, { status: 415 });
    }
    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Vista previa no disponible' }, { status: 502 });
  }
}
