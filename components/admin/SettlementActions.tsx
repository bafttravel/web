import { ArrowDownLeft, ArrowUpRight, ArrowsLeftRight } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import type { LiquidationReservation } from '@/lib/operations/finance';
import type { SettlementTarget } from './SettlementDialog';

export type StartMovement = (action: {
  kind: SettlementTarget['kind']; reservationId: string; currency: string; partyId: string; balance: number;
}) => void;

export default function SettlementActions({ participant, partyId, reservationId, currency, status, payable, receivable, start }: {
  participant: 'provider' | 'hotel' | 'vendor'; partyId: string; reservationId: string; currency: string;
  status?: NonNullable<LiquidationReservation['vendor']>['status']; payable: number | null; receivable?: number | null;
  start: StartMovement;
}) {
  if (!partyId || !currency || !status || status === 'review' || status === 'waiting') return null;
  const pay = payable && (status === 'payable' || status === 'partial') ? payable : 0;
  const collect = participant === 'hotel' ? receivable ?? 0 : 0;
  if (!pay && !collect) return null;
  const open = (kind: SettlementTarget['kind'], balance: number) => start({ kind, partyId, reservationId, currency, balance });
  const name = { provider: 'proveedor', vendor: 'vendedor', hotel: 'hotel' }[participant];
  return <div className="settlement-actions">
    {pay > 0 && <Button type="button" size="sm" variant="outline" aria-haspopup="dialog"
      data-settlement-action={`${participant}_payment:${partyId}`}
      onClick={() => open(`${participant}_payment`, pay)}>
      <ArrowUpRight aria-hidden="true" />{status === 'partial' ? 'Pagar saldo' : 'Pagar'} al {name}
    </Button>}
    {collect > 0 && <Button type="button" size="sm" variant="outline" aria-haspopup="dialog"
      data-settlement-action={`hotel_receipt:${partyId}`}
      onClick={() => open('hotel_receipt', collect)}><ArrowDownLeft aria-hidden="true" />Cobrar al hotel</Button>}
    {pay > 0 && collect > 0 && <Button type="button" size="sm" variant="outline" aria-haspopup="dialog"
      data-settlement-action={`offset:${partyId}`}
      onClick={() => open('offset', Math.min(pay, collect))}><ArrowsLeftRight aria-hidden="true" />Compensar</Button>}
  </div>;
}
