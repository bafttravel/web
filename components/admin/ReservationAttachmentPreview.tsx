'use client';

import { useEffect, useRef, useState } from 'react';
import { FileText, ImageIcon } from 'lucide-react';
import type { ReservationAttachment } from '@/components/landing-reserva/types';
import { attachmentPreviewInfo } from '@/lib/admin/attachment-preview';

type TokenSource = { getIdToken: () => Promise<string> };

function PdfThumbnail({ endpoint, session }: { endpoint: string; session: TokenSource | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !session) return;
    const controller = new AbortController();
    const { signal } = controller;
    let cleanup: (() => Promise<void>) | undefined;

    const render = async () => {
      try {
        const token = await session.getIdToken();
        const result = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` }, signal });
        if (!result.ok) return;
        const bytes = new Uint8Array(await result.arrayBuffer());
        const pdfjs = await import('pdfjs-dist');
        if (signal.aborted) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        const task = pdfjs.getDocument({ data: bytes, useWasm: false, useSystemFonts: true });
        cleanup = () => task.destroy();
        const document = await task.promise;
        const page = await document.getPage(1);
        if (signal.aborted) return;
        const original = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 192 / Math.max(original.width, original.height) });
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        await page.render({ canvas: element, viewport }).promise;
        if (!signal.aborted) setReady(true);
      } catch { /* Keep the file tile and the link if rendering isn't possible. */ }
      finally {
        if (cleanup) {
          const destroy = cleanup;
          cleanup = undefined;
          await destroy().catch(() => null);
        }
      }
    };

    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer?.disconnect();
      void render();
    }, { rootMargin: '160px' });
    if (observer) observer.observe(element);
    else void render();
    return () => {
      observer?.disconnect();
      controller.abort();
      const destroy = cleanup;
      cleanup = undefined;
      if (destroy) void destroy().catch(() => null);
    };
  }, [endpoint, session]);

  return <canvas ref={canvas} data-rendered={ready} className={`absolute inset-0 size-full object-contain ${ready ? 'bg-white' : 'opacity-0'}`} aria-hidden="true" />;
}

export default function ReservationAttachmentPreview({ attachment, reservationId, session }: {
  attachment: ReservationAttachment;
  reservationId: string;
  session: TokenSource | null;
}) {
  const { href, kind, label } = attachmentPreviewInfo(attachment);
  const [failedImage, setFailedImage] = useState<string>();
  const name = attachment.name || 'Archivo adjunto';
  const endpoint = `/api/admin/reservas/${encodeURIComponent(reservationId)}/adjuntos/${encodeURIComponent(attachment.id)}/vista-previa`;
  const contents = <>
    <span className="relative flex h-20 w-16 shrink-0 flex-col items-center justify-center gap-1 overflow-hidden rounded-md border border-slate-200 bg-slate-50 text-slate-600" aria-hidden="true">
      {kind === 'image' ? <ImageIcon className="size-5" /> : <FileText className="size-5" />}
      <span className="max-w-full truncate px-1 text-xs font-medium">{label}</span>
      {href && kind === 'image' && failedImage !== href && (
        // eslint-disable-next-line @next/next/no-img-element -- Older attachments can use different storage hosts.
        <img src={href} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedImage(href)} className="absolute inset-0 size-full bg-white object-contain" />
      )}
      {href && kind === 'pdf' && <PdfThumbnail key={endpoint} endpoint={endpoint} session={session} />}
    </span>
    <span className="min-w-0">
      <span className="block truncate text-sm font-medium text-slate-900 group-hover:underline">{name}</span>
      <span className="text-xs text-slate-500">{label}{href && ' · Abrir archivo'}</span>
    </span>
  </>;

  return href
    ? <a className="group flex min-w-0 flex-1 items-center gap-3" href={href} target="_blank" rel="noopener noreferrer">{contents}</a>
    : <div className="flex min-w-0 flex-1 items-center gap-3">{contents}</div>;
}
