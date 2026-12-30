'use client';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import type { Reservation } from '@/components/landing-reserva/types';
import type { CommissionPaymentMethod } from '@/lib/operations/types';
import type { ReservationOperationDraft } from '@/lib/operations/reservation-provider';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import { operationsDownload } from '@/lib/operations/client';
import ReservationOperationsFields from './ReservationOperationsFields';
import { Button } from '@/components/ui/button';
import { voucherFilename } from '@/lib/vouchers/model';
import { reservationWhatsAppRecipient, reservationWhatsAppUrl } from '@/lib/reservas/whatsapp-message';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { ExternalLink, FileDown, Pencil, Ticket } from 'lucide-react';
import { SiWhatsapp } from 'react-icons/si';
import ReservationProviderEditor from './ReservationProviderEditor';
import type { ServiceInfo } from './ReservationAddonServices';
import { useReservationCatalog } from './ReservationProviderField';
import { reservationOperationLabels } from '@/lib/admin/reservation-operation-labels';
import type { ReservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { commissionPaymentMethod } from '@/lib/operations/calculations';

const commissionMethodLabel = (method?: CommissionPaymentMethod | '') => method ? ({ cash: 'Pesos / efectivo', transfer: 'Transferencia / depósito', card: 'Tarjeta de crédito' } satisfies Record<CommissionPaymentMethod, string>)[method] : 'Sin definir';

export default function ReservationOperationsPanel({ reservation, value, onChange, onCancel, payments = [], paymentMethods, statusLink, moneyDetails, disabled = false, downloadPdf = operationsDownload, getProviderToken, mode, serviceInfo }: {
  serviceInfo?: ServiceInfo;
  mode?: 'Resumen' | 'Operación' | 'Documentos' | 'edit';
  reservation: Reservation;
  value: ReservationOperationDraft;
  onChange: (value: ReservationOperationDraft) => void;
  onCancel: () => void;
  payments?: readonly ReservaPaymentEvent[];
  paymentMethods?: readonly string[];
  statusLink?: string | null;
  moneyDetails?: ReservationMoneyDetails | null;
  disabled?: boolean;
  downloadPdf?: (path: string) => Promise<Blob>;
  getProviderToken?: () => Promise<string>;
}) {
  const [localEdit, setEditing] = useState(false);
  const editing = mode ? mode === 'edit' : localEdit;
  const catalog = useReservationCatalog(editing ? reservation.packageId || reservation.experienceId : '', getProviderToken, reservation.currency);
  const [downloading, setDownloading] = useState(false);
  const summaryHintId = useId();
  const operation = reservationOperationLabels(reservation);
  const commissionMethods = new Set(paymentMethods?.map(commissionPaymentMethod));
  const suggestedCommissionMethod = commissionMethods.size === 1 ? [...commissionMethods][0] ?? '' : '';
  const whatsappRecipient = reservationWhatsAppRecipient(reservation);
  const whatsappLabel = whatsappRecipient ? 'Abrir chat de WhatsApp' : 'Compartir por WhatsApp';
  const summaryLink = reservation.status === 'cancelled' ? null : statusLink;
  const summaryUnavailable = reservation.status === 'cancelled'
    ? 'El enlace privado no está disponible para una reserva cancelada.'
    : String(reservation.customerEmail ?? '').trim()
      ? 'El enlace privado no está disponible ahora. Actualizá la venta para volver a intentarlo.'
      : 'Cargá el email del titular para generar el enlace privado.';
  const cancelEditing = () => {
    onCancel();
    setEditing(false);
  };
  const download = async () => {
    setDownloading(true);
    try {
      const blob = await downloadPdf(`/api/admin/reservas/${encodeURIComponent(reservation.id)}/voucher`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url;
      link.download = voucherFilename(String(reservation.reservationCode || 'Sin código'));
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'No se pudo generar el PDF'); }
    finally { setDownloading(false); }
  };
  const summaryText = mode === 'Resumen' ? 'Ver resumen' : 'Ver resumen de la reserva';
  const actions = <>
      {summaryLink ? (
        <Button asChild size="sm" variant="outline">
          <a href={summaryLink} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />{summaryText}</a>
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" aria-describedby={summaryHintId} disabled>
          <ExternalLink aria-hidden="true" />{summaryText}
        </Button>
      )}
      <Button type="button" size="sm" variant="outline" aria-label="Descargar voucher PDF" disabled={downloading} onClick={() => void download()}>{mode === 'Resumen' ? <Ticket/> : <FileDown className="h-4 w-4" />}{downloading ? 'Generando PDF…' : mode === 'Resumen' ? 'Voucher' : 'Voucher PDF'}</Button>
      {mode !== 'Documentos' && <Button type="button" size="sm" variant="outline" className="admin-sale-whatsapp" disabled={disabled}
        title={whatsappRecipient ? `Chat con +${whatsappRecipient}` : 'Elegí el destinatario en WhatsApp'}
        onClick={() => window.open(reservationWhatsAppUrl(reservation, paymentMethods, moneyDetails), '_blank', 'noopener,noreferrer')}>
        <SiWhatsapp aria-hidden="true" />{mode ? 'Compartir por WhatsApp' : whatsappLabel}
      </Button>}
  </>;
  const editor = editing && <form className="admin-sale-operations-form" onSubmit={(event) => event.preventDefault()}><fieldset disabled={disabled} className="admin-sale-operations-fieldset">
    <ReservationOperationsFields value={value} onChange={onChange} catalog={catalog} existing={reservation.operations} getToken={getProviderToken}
      suggestedCommissionMethod={suggestedCommissionMethod} />
    <ReservationProviderEditor reservation={reservation} payments={payments} value={value} onChange={onChange} catalog={catalog} serviceInfo={serviceInfo} />
  </fieldset>
    <div className="admin-sale-inline-hint">Los cambios de esta sección se aplicarán con el botón de guardar.</div>
  </form>;
  if (mode === 'edit') return editor;
  if (mode) return <><div className="rd-links" data-mode={mode}>{actions}</div>{!summaryLink && <p id={summaryHintId}>{summaryUnavailable}</p>}</>;
  return <section className="admin-sale-card admin-sale-operations">
    <header className="admin-sale-section-heading"><div><h2>Operación y retiro</h2><p>Quién vendió, qué proveedor presta el servicio y cómo se coordina el retiro.</p></div><div className="admin-sale-section-actions">
      {actions}
      <Button type="button" size="sm" variant={editing ? 'outline' : 'default'} disabled={disabled} onClick={() => editing ? cancelEditing() : setEditing(true)}>{editing ? 'Cancelar edición' : <><Pencil className="h-4 w-4" />Editar operación</>}</Button>
    </div></header>
    {!summaryLink && <p id={summaryHintId} className="mb-3 text-sm text-slate-600">{summaryUnavailable}</p>}
    <div className="grid gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-2">
      <p>Venta realizada por: <strong>{operation.sellerHotel}</strong></p>
      <p>Canal: <strong>{salesChannelLabel(reservation.operations?.channel ?? '')}</strong></p>
      {reservation.operations?.sellerHotelId && <p>Medio de pago: <strong>{commissionMethodLabel(reservation.operations.commissionMethod)}</strong></p>}
      <p>{operation.pickupLabel}: <strong>{operation.pickup}</strong></p>
      <p>Horario: <strong>{operation.pickupTime || 'A confirmar'}</strong></p>
      <p>Proveedor: <strong>{operation.providers}</strong></p>
    </div>
     {editor}
  </section>;
}
