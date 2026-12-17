'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { ArrowsLeftRight } from '@phosphor-icons/react';
import { fractionDigitsForCents } from '@/lib/utils/currency';
import { reconciliationReasons, type PaymentReview } from '@/lib/sales/payment-reconciliation';

function amountLabel(amount: number | null, currency: string) {
  if (amount === null || !Number.isSafeInteger(amount) || !currency) return 'Sin verificar';
  return `${currency} ${(amount / 100).toLocaleString('es-AR', fractionDigitsForCents(amount))}`;
}

export default function PaymentReconciliationPanel({ reload }: { reload: number }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [reviews, setReviews] = useState<PaymentReview[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  const [updating, setUpdating] = useState<string | null>(null);
  const cursor = cursors.at(-1);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams(cursor ? { cursor } : {});
    void user.getIdToken().then(async (token) => {
      const response = await fetch(`/api/admin/ventas/conciliacion?${params}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal });
      if (!response.ok) throw new Error('No se pudo cargar la bandeja');
      const result: { reviews: PaymentReview[]; next: string | null } = await response.json();
      if (signal.aborted) return;
      setReviews(result.reviews);
      setNext(result.next);
      setError(false);
    }).catch(() => { if (!signal.aborted) setError(true); });
    return () => controller.abort();
  }, [user, cursor, reload, refresh]);

  async function acknowledge(review: PaymentReview) {
    if (!user || updating) return;
    setUpdating(review.id);
    try {
      const response = await fetch('/api/admin/ventas/conciliacion', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ id: review.id, revision: review.revision }),
      });
      if (!response.ok) throw new Error(response.status === 409 ? 'El caso cambió. Actualizamos la bandeja.' : 'No se pudo marcar el caso como revisado.');
      toast.success('Caso marcado como revisado');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo actualizar la bandeja');
    } finally {
      setUpdating(null);
      setRefresh((value) => value + 1);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline">
        <ArrowsLeftRight aria-hidden="true" /> Conciliación de pagos{!cursor && reviews.length > 0 ? ` · ${reviews.length}${next ? '+' : ''}` : ''}
      </Button></DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Conciliación de pagos</DialogTitle></DialogHeader>
      {error ? <p role="alert" className="text-sm text-red-700">No se pudo cargar la bandeja de conciliación.</p> : (
        <>
          <p className="text-sm text-slate-600">Los casos requieren comprobación con la pasarela. Marcarlos como revisados no cambia la reserva ni el cobro.</p>
          {!reviews.length && <p className="text-sm text-slate-600">{cursor ? 'No hay casos en esta página.' : 'No hay diferencias pendientes de revisión.'}</p>}
          <ul className="space-y-2">
            {reviews.map((review) => (
              <li key={review.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm">
                <div className="min-w-0 break-words">
                  <p className="font-medium">{review.provider === 'mercadopago' ? 'Mercado Pago' : 'WeeTravel'} · {reconciliationReasons[review.reason]}</p>
                  <p>Esperado: {amountLabel(review.expectedAmount, review.expectedCurrency)} · Pasarela: {amountLabel(review.payment?.amount ?? null, review.payment?.currency ?? '')}</p>
                  {!!review.payment?.refunded && <p>Devuelto: {amountLabel(review.payment.refunded, review.payment.currency)}</p>}
                  <p className="text-slate-500">Checkout: {review.id}{review.orderId && ` · Orden: ${review.orderId}`}
                    {review.payment?.id && ` · ${review.provider === 'wetravel' ? 'Pedido WeeTravel' : 'Pago'}: ${review.payment.id}`}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {review.reservationId && <Button asChild variant="outline" size="sm"><Link href={`/admin/ventas/${encodeURIComponent(review.reservationId)}`}>Abrir reserva</Link></Button>}
                  <Button variant="outline" size="sm" disabled={!!updating} onClick={() => void acknowledge(review)}>Marcar revisado</Button>
                </div>
              </li>
            ))}
          </ul>
          {(cursor || next) && <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!cursor} onClick={() => setCursors(cursors.slice(0, -1))}>Casos anteriores</Button>
            <Button variant="outline" size="sm" disabled={!next} onClick={() => { if (next) setCursors([...cursors, next]); }}>Más casos</Button>
          </div>}
        </>
      )}
      </DialogContent>
    </Dialog>
  );
}
