import { adminDateLabel } from './dates.ts';
import { hotelReceiptExplanation, paymentEntryLabels, type PaymentEntryKind, type PaymentReportView, type PaymentReservationInfo } from './payments.ts';
import { salesChannelLabel } from './sales-channels.ts';
import { paymentMethodLabel } from '../operations/labels.ts';
import { liquidationPaymentLabels, type HotelBalanceObligation, type LiquidationReservation } from '../operations/finance.ts';
import type { LedgerEntry } from '../operations/types';
import { hotelAccountStatusLabels, type HotelAccount } from '../operations/hotel-accounts.ts';
import { providerPaymentStatusLabels, type ProviderPaymentRow } from '../operations/provider-payments.ts';

export const PAYMENT_SEARCH_MAX_LENGTH = 160;

type SearchField = string | number | null | undefined;

function normalize(value: SearchField) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/(\p{Sc})\s+(?=\d)/gu, '$1').replace(/\s+/g, ' ').trim();
}

export function createPaymentSearch(query: string, currency: string, reservations?: ReadonlyMap<string, PaymentReservationInfo>) {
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

  const reservationFields = (id: string) => {
    const info = reservations?.get(id);
    return info ? [adminDateLabel(info.created), ...info.pax, ...info.extraNames, `${info.people} ${info.people === 1 ? 'pasajero' : 'pasajeros'}`, salesChannelLabel(info.channel)] : [];
  };
  return {
    provider(row: ProviderPaymentRow) {
      const fields = [...reservationFields(row.reservationId), row.name, row.excursion, row.customer, row.reservationCode, row.date, adminDateLabel(row.date), providerPaymentStatusLabels[row.status],
        row.status === 'waiting' ? 'Servicio sin realizar' : row.status === 'ready' ? 'Por pagar' : null];
      const amounts = [row.pending, row.paid, row.commission, ...(row.netSale == null ? [] : [row.netSale])];
      return matches(fields, amounts) || row.movements.some(({ payment, reversal }) =>
        matches([...fields, payment.note, payment.recordedBy, adminDateLabel(payment.occurredAt), paymentMethodLabel(payment.method),
          reversal ? 'Anulado' : 'Registrado', reversal?.note, payment.receiptUrl ? 'Comprobante' : undefined], [...amounts, payment.amount]));
    },
    hotelAccount(account: HotelAccount) {
      const fields = [account.name, account.paymentAlias, hotelAccountStatusLabels[account.status]];
      const amounts = [
        account.netSale, account.receivable, account.payable,
        account.status === 'review' ? null : account.receivable - account.payable,
      ];
      return matches(fields, amounts)
        || account.reservations.some((row) => matches([...fields, ...reservationFields(row.reservationId), row.reservationCode, row.excursion, row.customer, row.date, adminDateLabel(row.date)], [...amounts, row.netSale ?? null]))
        || account.missingCurrency.some((row) => matches([...fields, ...reservationFields(row.reservationId), row.reservationCode, row.excursion, row.date, adminDateLabel(row.date)], amounts));
    },
    obligation(view: PaymentReportView, row: HotelBalanceObligation) {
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
      const parties = [...row.providers, row.hotel, row.vendor].filter((party) => party !== null);
      return matches([
        row.date, adminDateLabel(row.date), adminDateLabel(reservations?.get(row.reservationId)?.created), row.reservationCode, row.customerName,
        ...row.pax, row.pax.length ? null : 'Sin informar', `${row.people} ${row.people === 1 ? 'pasajero' : 'pasajeros'}`,
        row.excursion, ...(row.extraNames ?? []), salesChannelLabel(row.channel), row.commissionReviewReason, row.vendor?.bonusPercent ? 'Plus BAFT' : null,
        !row.providers.length ? 'Sin proveedor' : null, !row.hotel ? 'Sin hotel' : null,
        ...parties.flatMap(({ name, status, paymentDate }) => [name, liquidationPaymentLabels[status], paymentDate && adminDateLabel(paymentDate)]),
      ], [row.total, row.extras || null, row.providerCost, row.commission, row.hotel?.receivable ?? null,
        row.vendor?.baseCommission ?? null, row.vendor?.bonusAmount || null,
        ...row.providers.map(provider => provider.commission), ...parties.flatMap(({ amount, paid, payable }) => [amount, paid, payable])]);
    },
  };
}
