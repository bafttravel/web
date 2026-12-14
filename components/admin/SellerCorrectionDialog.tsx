'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { adminDateLabel } from '@/lib/admin/dates';
import { moneyLabel } from '@/lib/operations/currency';
import { operationsFetch } from '@/lib/operations/client';
import type {
  SellerCollectorChoice, SellerCorrectionConfirmation, SellerCorrectionPreview, SellerCorrectionRequest,
} from '@/lib/operations/seller-correction';

export default function SellerCorrectionDialog({ draft, onClose, onConfirm, saving }: {
  draft: SellerCorrectionRequest;
  onClose: () => void;
  onConfirm: (confirmation: SellerCorrectionConfirmation) => Promise<void>;
  saving: boolean;
}) {
  const [collectors, setCollectors] = useState<SellerCollectorChoice[]>([]);
  const [review, setReview] = useState<{ preview: SellerCorrectionPreview; collectors: SellerCollectorChoice[]; attempt: number } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const preview = review?.preview;
  const updating = !error && (review?.collectors !== collectors || review.attempt !== attempt);
  const busy = saving || confirming;

  useEffect(() => {
    const controller = new AbortController();
    operationsFetch<{ preview: SellerCorrectionPreview }>('/api/admin/reservation-operations', {
      method: 'PATCH', signal: controller.signal, body: JSON.stringify({ ...draft, sellerCorrection: { collectors } }),
    }).then(({ preview }) => {
      if (controller.signal.aborted) return;
      setReview({ preview, collectors, attempt }); setError('');
    }).catch((issue) => {
      if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : 'No se pudo comprobar el cambio.');
    });
    return () => controller.abort();
  }, [draft, collectors, attempt]);

  const choose = (id: string, collector: string) => {
    setError('');
    setCollectors((current) => {
      const others = current.filter((choice) => choice.id !== id);
      return collector === 'baft' || collector === 'hotel' ? [...others, { id, collector }] : others;
    });
  };

  const confirm = async () => {
    if (!preview?.after || updating || error || busy) return;
    setConfirming(true);
    try { await onConfirm({ expected: preview.expected, collectors }); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'No se pudo guardar la corrección.'); }
    finally { setConfirming(false); }
  };

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>Cambiar quién realizó la venta</DialogTitle>
        <DialogDescription>Los importes, fechas y comprobantes se conservan. Confirmá quién recibió o devolvió el dinero antes de guardar.</DialogDescription>
      </DialogHeader>
      {preview && <>
        <p className="text-sm"><strong>{preview.from}</strong> → <strong>{preview.to}</strong></p>
        {preview.payments.length > 0 && <ul className="max-h-[35dvh] space-y-2 overflow-y-auto" aria-label="Cobros y reintegros a revisar">
          {preview.payments.map((payment) => <li key={payment.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
            <div>
              <p className="font-medium">{payment.refund ? 'Reintegro' : 'Cobro'} · {moneyLabel(payment.amount, payment.currency)}</p>
              <p className="text-muted-foreground">{payment.date ? `${adminDateLabel(payment.date)} · ` : ''}Registrado a nombre de {payment.before === 'hotel' ? preview.from : 'BAFT'}</p>
            </div>
            <label className="grid gap-1">
              {payment.refund ? '¿Quién devolvió?' : '¿Quién cobró?'}
              <select className="rounded border px-2 py-1" disabled={busy}
                value={collectors.find(({ id }) => id === payment.id)?.collector ?? payment.collector ?? ''}
                onChange={(event) => choose(payment.id, event.target.value)}>
                <option value="" disabled>Seleccioná</option>
                <option value="baft">BAFT</option>
                {preview.hasHotel && <option value="hotel">{preview.to}</option>}
              </select>
            </label>
          </li>)}
        </ul>}
        {preview.issue && !updating && !error && <p role="status" className="text-sm text-amber-900">{preview.issue}</p>}
        {preview.after && !updating && !error && preview.hasHotel && <dl className="grid gap-2 rounded-md bg-slate-50 p-3 text-sm sm:grid-cols-3">
          <div><dt>Comisión del hotel</dt><dd className="font-medium">{moneyLabel(preview.after.commission, preview.currency)}</dd></div>
          <div><dt>BAFT debe al hotel</dt><dd className="font-medium">{moneyLabel(preview.after.payable, preview.currency)}</dd></div>
          <div><dt>Hotel debe a BAFT</dt><dd className="font-medium">{moneyLabel(preview.after.receivable, preview.currency)}</dd></div>
        </dl>}
      </>}
      {updating && <p role="status" className="text-sm">Calculando el saldo…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Volver a la edición</Button>
        {error
          ? <Button type="button" variant="outline" disabled={busy} onClick={() => { setError(''); setAttempt(attempt + 1); }}>Reintentar vista previa</Button>
          : <Button type="button" disabled={!preview?.after || updating || busy} onClick={() => void confirm()}>{busy ? 'Guardando…' : 'Confirmar cambio'}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
