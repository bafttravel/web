'use client';
import type { Reservation, ReservationAttachment } from '@/components/landing-reserva/types';
import { Panel, type Section } from './Workspace';
import { Download, Loader2, Paperclip, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { attachmentPreviewInfo } from '@/lib/admin/attachment-preview';
import AdminFilePicker from '../AdminFilePicker';
import ReservationAttachmentPreview from '../ReservationAttachmentPreview';
import { RESERVATION_ATTACHMENT_ACCEPT } from '@/lib/admin/files';
import { MAX_MULTIPART_FILE_BYTES } from '@/lib/utils/imageValidation';

export function DocumentsManager({
  reserva,
  user,
  section,
  navigate,
  attachments,
  uploading,
  uploadFiles,
  removingIds,
  setRemoveFile,
}: {
  reserva: Reservation;
  user: { getIdToken: () => Promise<string> };
  section: Section;
  navigate: (section: Section) => void;
  attachments: ReservationAttachment[];
  uploading: boolean;
  uploadFiles: (files: File[]) => Promise<void>;
  removingIds: string[];
  setRemoveFile: (file: ReservationAttachment) => void;
}) {
  return (
    <Panel
      icon={Paperclip}
      title={section === 'Pagos' ? 'Comprobantes (' + attachments.length + ')' : 'Comprobantes de la reserva'}
      hint="Archivos relacionados con la venta y sus pagos."
      action={
        section === 'Pagos' && (
          <button className="rd-button" onClick={() => navigate('Documentos')}>
            Gestionar
          </button>
        )
      }
    >
      {section === 'Documentos' && (
        <AdminFilePicker
          className="mt-4"
          label="Adjuntar comprobantes"
          description="PDF, JPG, PNG o WebP"
          accept={RESERVATION_ATTACHMENT_ACCEPT}
          maxSize={MAX_MULTIPART_FILE_BYTES}
          multiple
          maxFiles={10}
          busy={uploading}
          onFilesSelected={uploadFiles}
          processingLabel="Subiendo comprobantes…"
          successLabel="Comprobantes adjuntos"
          showSelectedFiles={false}
        />
      )}
      {attachments.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">Sin archivos.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100 rounded-xl ring-1 ring-black/[0.04]">
          {attachments.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <ReservationAttachmentPreview attachment={a} reservationId={reserva.id} session={user} />

              {attachmentPreviewInfo(a).href && (
                <a
                  href={attachmentPreviewInfo(a).href}
                  download={a.name}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={'Descargar ' + a.name}
                >
                  <Download size={18} />
                </a>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 text-slate-400 hover:text-rose-600"
                aria-label={`Quitar ${a.name || 'archivo adjunto'}`}
                disabled={removingIds.includes(a.id)}
                onClick={() => setRemoveFile(a)}
              >
                {removingIds.includes(a.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
