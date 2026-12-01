import { adminDateLabel } from './dates.ts';
import { hotelReceiptExplanation, paymentEntryLabels, type PaymentEntryKind, type PaymentView } from './payments.ts';
import { salesChannelLabel } from './sales-channels.ts';
import { paymentMethodLabel } from '../operations/labels.ts';
import type { BaftravelLiquidationData, HotelBalanceObligation } from '../operations/finance';
import type { LedgerEntry } from '../operations/types';

export const PAYMENT_SEARCH_MAX_LENGTH = 160;

type SearchField = string | number | null | undefined;
type LiquidationReservation = Omit<BaftravelLiquidationData['reservations'][number], 'email' | 'phone'>;

function normalize(value: SearchField) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/(\p{Sc})\s+(?=\d)/gu, '$1').replace(/\s+/g, ' ').trim();
}

export function createPaymentSearch(query: string, currency: string) {
  const text = normalize(query.slice(0, PAYMENT_SEARCH_MAX_LENGTH));
  if (!text) return null;
  const terms = text.split(' ');
  const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency });
  const plain = new Intl.NumberFormat('es-AR', { useGrouping: false, minimumFractionDigits: 2 });
  const matches = (fields: SearchField[], amounts: Array<number | null> = []) => {
    const formattedAmounts = amounts.flatMap((amount) => {
      if (amount === null) return ['Por revisar'];
      const units = amount / 100;
      return [money.format(units), plain.format(units), String(units)];
    });
    const values = [...fields, ...formattedAmounts, currency].map(normalize);
    return terms.every((term) => values.some((value) => value.includes(term)));
  };

  return {
    obligation(view: PaymentView, row: HotelBalanceObligation) {
      const fields = [row.name, row.excursion, row.customer, row.reservationCode, row.date, adminDateLabel(row.date)];
      if (view === 'balance') {
        const receiptNeedsReview = row.receiptStatus === 'review';
        return matches([
          ...fields, String(row.people), row.name ? null : 'Hotel sin nombre',
          row.excursion ? null : 'Sin excursión', row.customer ? null : 'Sin informar',
          row.provisional || receiptNeedsReview ? 'Pendiente o por revisar' : row.payable || row.receivable ? 'Pendiente' : 'Saldado',
        ], [row.provisional ? null : row.payable, receiptNeedsReview ? null : row.receivable, row.provisional || receiptNeedsReview ? null : row.payable - row.receivable]);
      }
      if (view === 'cobros-hoteles') {
        return matches([
          ...fields,
          row.receiptStatus && hotelReceiptExplanation(row.receiptStatus),
          row.receiptStatus === 'not_collected' ? 'Sin cobro registrado en hotel' : undefined,
          row.receiptStatus === 'receivable' ? 'Con saldo por recibir' : undefined,
          row.receiptStatus === 'settled' ? 'Saldado' : undefined,
        ], [row.receiptStatus === 'review' ? null : row.receivable]);
      }
      return matches([
        ...fields,
        row.provisional ? 'Por completar' : row.payable > 0 ? 'Pendiente' : 'Saldado',
        row.provisional ? (row.type === 'hotel' ? 'Falta definir el medio de comisión.' : 'Disponible al completar la reserva.') : undefined,
      ], row.provisional && row.payable === 0 ? [] : [row.payable]);
    },
    history(entry: LedgerEntry & { kind: PaymentEntryKind }, partyName?: string, reservation?: string, reversal?: LedgerEntry) {
      const date = adminDateLabel(entry.occurredAt);
      return matches([
        date, /^\d{2}\/\d{2}\/\d{4}$/.test(date) ? date.split('/').reverse().join('-') : undefined,
        partyName, reservation, paymentEntryLabels[entry.kind], entry.note, entry.recordedBy, paymentMethodLabel(entry.method),
        reversal ? 'Anulado' : 'Registrado', reversal ? reversal.note?.trim() || 'Motivo no informado' : undefined,
        entry.receiptUrl ? 'Comprobante' : undefined,
      ], [entry.amount]);
    },
    liquidation(row: LiquidationReservation) {
      return matches([
        row.date, adminDateLabel(row.date), row.reservationCode, row.customerName,
        ...row.pax, row.pax.length ? null : 'Sin informar', `${row.people} ${row.people === 1 ? 'pasajero' : 'pasajeros'}`,
        row.excursion, salesChannelLabel(row.channel), row.commissionReviewReason, ...row.providers.map((provider) => provider.name),
      ], [row.total, row.commission]);
    },
  };
}
