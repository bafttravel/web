import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { guardAdmin } from '@/lib/vendor-admin';
import { POST as upload } from '@/app/api/upload/route';
import { fileSizeLabel, RECEIPT_MAX_SIZE } from '@/lib/admin/files';

export const runtime = 'nodejs';

const sizeError = `El comprobante no puede superar ${fileSizeLabel(RECEIPT_MAX_SIZE)}.`;

export async function POST(request: Request) {
  const guard = await guardAdmin(request); if (guard instanceof NextResponse) return guard;
  if (Number(request.headers.get('content-length') ?? 0) > RECEIPT_MAX_SIZE + 1024 * 1024) {
    return NextResponse.json({ error: sizeError }, { status: 413 });
  }
  try {
    const input = await request.formData(); const file = input.get('file');
    if (!(file instanceof File) || !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type) || file.size === 0) {
      return NextResponse.json({ error: 'Seleccioná un PDF, JPG o PNG válido.' }, { status: 400 });
    }
    if (file.size > RECEIPT_MAX_SIZE) return NextResponse.json({ error: sizeError }, { status: 413 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const valid = file.type === 'application/pdf' ? new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-' : file.type === 'image/png' ? bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!valid) return NextResponse.json({ error: 'El contenido del archivo no coincide con su formato' }, { status: 400 });
    const body = new FormData(); body.set('file', file); body.set('key', `comprobantes/${randomUUID()}.${file.type === 'application/pdf' ? 'pdf' : file.type === 'image/png' ? 'png' : 'jpg'}`);
    return upload(new Request(request.url, { method: 'POST', body, headers: { Authorization: request.headers.get('authorization') ?? '' } }));
  } catch { return NextResponse.json({ error: 'No se pudo adjuntar el comprobante' }, { status: 400 }); }
}
