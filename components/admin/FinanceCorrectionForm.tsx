'use client';

import { useRef, useState } from 'react';
import { ArrowRight, Check, PencilLine } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { argentinaDateKey } from '@/lib/admin/dates';
import { RECEIPT_ACCEPT, RECEIPT_MAX_SIZE } from '@/lib/admin/files';
import { commissionPaymentMethod, commissionRuleForMethod, dateKey } from '@/lib/operations/calculations';
import { operationsFetch, uploadFinanceReceipt } from '@/lib/operations/client';
import type { FinancialCorrectionPreview } from '@/lib/operations/finance-correction';
import type { FinanceReservationDetail } from '@/lib/operations/finance-detail';
import { paymentMethodLabel } from '@/lib/operations/labels';
import { providerRuleLabel } from '@/lib/operations/reservation-provider';
import { parseHotelSettlementAmount } from '@/lib/operations/hotel-accounts';
import { moneyMethodLabels, moneyMethods, paymentPartsTotal } from '@/lib/operations/payment-allocation';
import { commissionRuleSchema, currencySchema } from '@/lib/operations/schemas';
import type { FinancialCorrection } from '@/lib/operations/payment-schemas';
import type { CommissionPaymentMethod, CommissionRule, MoneyCurrency } from '@/lib/operations/types';
import AdminDatePicker from './AdminDatePicker';
import AdminFilePicker from './AdminFilePicker';
import CommissionRuleEditor from './CommissionRuleEditor';
import PaymentAllocationFields, { paymentAllocation, singlePayment } from './PaymentAllocationFields';

type Ledger = FinanceReservationDetail['movements'][number];
type Passenger = FinanceReservationDetail['passengerMovements'][number];
type Hotel = NonNullable<FinanceReservationDetail['hotel']>;
export type FinanceEditTarget = { kind: 'commission'; hotel: Hotel } | { kind: 'ledger'; movement: Ledger } | { kind: 'passenger'; movement: Passenger };
type CommissionLine = { method: CommissionPaymentMethod; share: string; rule: CommissionRule | null };

function initialCommission(hotel: Hotel): CommissionLine[] {
  if (hotel.commissionParts.length) return hotel.commissionParts.map(({ method, share, rule }) => ({ method, share: String(share / 100), rule }));
  const method = hotel.commissionMethod || 'cash';
  return [{ method, share: '100', rule: commissionRuleForMethod(hotel.rules ?? {}, method) ?? null }];
}

function CommissionFields({ rows, onChange, currency, hotel }: {
  rows: CommissionLine[]; onChange: (rows: CommissionLine[]) => void; currency: MoneyCurrency; hotel: Hotel;
}) {
  const unused = moneyMethods.filter((method) => !rows.some((row) => row.method === method));
  const changeRow = (index: number, next: CommissionLine) => onChange(rows.map((row, i) => i === index ? next : row));
  const split = rows.length > 1;
  return <div className="finance-edit-allocation">
    <label>Medios para calcular la comisión
      <select value={split ? 'split' : 'single'} onChange={(event) => onChange(event.target.value === 'single'
        ? [{ ...rows[0], share: '100' }]
        : [{ ...rows[0], share: '50' }, { method: unused[0], share: '50', rule: null }])}>
        <option value="single">Un solo medio</option><option value="split">Varios medios</option>
      </select>
    </label>
    {rows.map((row, index) => <div key={index} className="finance-edit-rule">
      <div className="finance-edit-allocation-row">
        <label>Medio {split ? index + 1 : 'de comisión'}<select value={row.method} onChange={(event) => {
          const method = event.target.value as CommissionPaymentMethod;
          changeRow(index, { ...row, method, rule: commissionRuleForMethod(hotel.rules ?? {}, method) ?? null });
        }}>
          {moneyMethods.filter((method) => method === row.method || unused.includes(method)).map((method) =>
            <option key={method} value={method}>{moneyMethodLabels[method]}</option>)}
        </select></label>
        {split && <label>Parte de la base (%)<Input inputMode="decimal" value={row.share} onChange={(event) =>
          changeRow(index, { ...row, share: event.target.value })} /></label>}
        <label>Condición<select aria-label={`Condición en ${moneyMethodLabels[row.method].toLowerCase()}`}
          value={row.rule ? 'custom' : 'current'} onChange={(event) => changeRow(index, {
          ...row, rule: event.target.value === 'current' ? null : { type: 'percent', value: NaN, currency },
        })}>
          <option value="current">Usar la comisión vigente de la excursión</option>
          <option value="custom">Definir para esta reserva</option>
        </select></label>
      </div>
      {row.rule && <CommissionRuleEditor label={`Comisión en ${moneyMethodLabels[row.method].toLowerCase()}`}
        value={row.rule} onChange={(rule) => changeRow(index, { ...row, rule })} hidePercentageCurrency currencyLocked allowBlank />}
      {split && <Button type="button" size="sm" variant="ghost" onClick={() => {
        const next = rows.filter((_, i) => i !== index);
        onChange(next.length === 1 ? [{ ...next[0], share: '100' }] : next);
      }}>Quitar {moneyMethodLabels[row.method]}</Button>}
    </div>)}
    {split && unused.length > 0 && <Button type="button" variant="outline" size="sm"
      onClick={() => onChange([...rows, { method: unused[0], share: '', rule: null }])}>Agregar medio</Button>}
    {split && <p className="finance-detail-caption">Las partes deben sumar 100 %. Los porcentajes y los valores fijos se ponderan por la parte de cada medio.</p>}
  </div>;
}

function CorrectionComparison({ preview, money, hotel, commission, moneyMovement }: {
  preview: FinancialCorrectionPreview; money: (amount: number | null) => string; hotel: boolean; commission: boolean; moneyMovement: boolean;
}) {
  const fields = [
    { key: 'passenger', label: 'Saldo del pasajero' },
    ...(hotel ? [{ key: 'hotelReceivable', label: 'Por cobrar al hotel' }, { key: 'hotelPayable', label: 'Por pagar al hotel' }] as const : []),
    ...(preview.provider ? [{ key: 'provider', label: 'Por pagar al proveedor' }] as const : []),
  ] as const;
  return <section className="finance-edit-review" aria-label="Vista previa de la corrección" aria-live="polite">
    <h3>Antes de confirmar</h3>
    <dl>
      <div><dt>{commission ? 'Comisión del hotel' : 'Importe del movimiento'}</dt><dd>{money(preview.previousAmount)} <ArrowRight aria-label="cambia a" /> <strong>{money(preview.newAmount)}</strong></dd></div>
      {fields.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{money(preview.before[key])} <ArrowRight aria-label="cambia a" /> <strong>{money(preview.after[key])}</strong></dd></div>)}
    </dl>
    {preview.distribution && moneyMovement && <div className="finance-edit-distribution-review">
      <p>Medio anterior: <strong>{paymentMethodLabel(preview.distribution.previousMethod) || 'Sin informar'}</strong></p>
      <ul>{preview.distribution.parts.map(({ method, amount }) =>
        <li key={method}>{moneyMethodLabels[method]}: <strong>{money(amount)}</strong></li>)}</ul>
    </div>}
    {preview.commission.length > 0 && <ul>{preview.commission.map(({ method, share, amount, rule }) =>
      <li key={method}>{moneyMethodLabels[method]} · {share / 100} % de la base · {providerRuleLabel(rule)}: <strong>{money(amount)}</strong></li>)}</ul>}
  </section>;
}

export default function FinanceCorrectionForm({ detail, target, demo = false, onCancel, onSaved }: {
  detail: FinanceReservationDetail; target: FinanceEditTarget; demo?: boolean; onCancel: () => void; onSaved: () => void;
}) {
  const movement = target.kind === 'commission' ? undefined : target.movement;
  const currency = detail.reservation?.currency || '';
  const isDelivery = target.kind === 'ledger' && target.movement.kind === 'hotel_receipt';
  const moneyMovement = target.kind !== 'passenger' || target.movement.type === 'payment' || target.movement.type === 'refund';
  const method = commissionPaymentMethod(movement?.method ?? '') ?? 'transfer';
  const requestId = useRef(crypto.randomUUID());
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<FinancialCorrectionPreview | null>(null);
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState(movement ? String(movement.amount / 100) : '');
  const [date, setDate] = useState(() => dateKey(movement?.occurredAt) || argentinaDateKey());
  const [reference, setReference] = useState(movement?.reference ?? '');
  const [note, setNote] = useState(movement?.note ?? '');
  const [receipt, setReceipt] = useState(movement?.receiptUrl ?? '');
  const [file, setFile] = useState<File>();
  const [distribution, setDistribution] = useState(() => singlePayment(isDelivery && method === 'card' ? 'transfer' : method));
  const [commission, setCommission] = useState(() => target.kind === 'commission' ? initialCommission(target.hotel) : []);
  const commissionCurrency = currencySchema.safeParse(currency);
  const total = parseHotelSettlementAmount(amount) ?? 0;
  const parts = paymentAllocation(distribution, total);
  const commissionParts = commission.map(({ method: medium, share, rule }) => ({
    method: medium, share: parseHotelSettlementAmount(share) ?? 0, rule,
  }));
  const valid = target.kind === 'commission' ? commissionCurrency.success &&
    commissionParts.every(({ share, rule }) => share > 0 && (!rule || commissionRuleSchema.safeParse(rule).success)) &&
    commissionParts.reduce((sum, { share }) => sum + share, 0) === paymentPartsTotal : !!parts;
  const money = (value: number | null) => value === null ? 'Por revisar' : `${(value / 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })} ${currency}`;
  const invalidate = () => { setPreview(null); setError(''); };

  async function save() {
    if (inFlight.current || !detail.reservation || !valid || reason.trim().length < 3) return;
    if (demo) { toast.info('Vista de prueba: no se guardan correcciones.'); return; }
    const edit: FinancialCorrection['edit'] | null = target.kind === 'commission' ? { kind: target.kind, parts: commissionParts }
      : parts ? { kind: target.kind, movementId: target.movement.id, parts, occurredOn: date, reference, note, receiptUrl: receipt } : null;
    if (!edit) return;
    inFlight.current = true;
    setBusy(true); setError('');
    const input: FinancialCorrection = { requestId: requestId.current, reservationId: detail.reservation.id, reason, edit, expected: preview?.expected };
    try {
      const result = await operationsFetch<FinancialCorrectionPreview | { saved: true }>('/api/admin/finanzas/detalle', { method: 'PATCH', body: JSON.stringify(input) });
      if ('saved' in result) { toast.success('Corrección registrada'); onSaved(); }
      else setPreview(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo procesar el cambio.';
      if (message.startsWith('Los datos financieros cambiaron')) setPreview(null);
      setError(message);
    } finally { inFlight.current = false; setBusy(false); }
  }

  const attach = async (nextFile: File) => {
    inFlight.current = true;
    setBusy(true);
    try {
      setReceipt(demo ? '' : await uploadFinanceReceipt(nextFile));
      setFile(nextFile); invalidate();
    } finally { inFlight.current = false; setBusy(false); }
  };

  return <form className="finance-edit-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <header className="finance-edit-heading"><PencilLine size={18} aria-hidden="true" /><div>
      <h3>{target.kind === 'commission' ? 'Editar comisión del hotel' : `Editar · ${movement?.title ?? 'Movimiento'}`}</h3>
      <p>{detail.reservation?.code} · {currency}. La corrección conservará el registro anterior.</p>
    </div><Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>Volver al detalle</Button></header>
    <fieldset disabled={busy} className="finance-edit-fields">
      {target.kind === 'commission' ? commissionCurrency.success && <CommissionFields rows={commission}
        currency={commissionCurrency.data} hotel={target.hotel} onChange={(rows) => { invalidate(); setCommission(rows); }} /> : <>
        <div className="finance-edit-allocation-row">
          <label>Importe total en {currency}<Input required inputMode="decimal" value={amount} onChange={(event) => { invalidate(); setAmount(event.target.value); }} /></label>
          <label>Fecha del movimiento<AdminDatePicker aria-label="Fecha del movimiento" required value={date} max={argentinaDateKey()}
            onValueChange={(value) => { invalidate(); setDate(value); }} /></label>
        </div>
        {moneyMovement && <PaymentAllocationFields draft={distribution} total={total} money={money}
          methods={isDelivery ? ['cash', 'transfer'] : undefined} onChange={(value) => { invalidate(); setDistribution(value); }} />}
        <label>Referencia<Input value={reference} maxLength={160} onChange={(event) => { invalidate(); setReference(event.target.value); }} /></label>
        <label>Detalle<textarea rows={2} value={note} maxLength={1000} onChange={(event) => { invalidate(); setNote(event.target.value); }} /></label>
        {receipt && !file && <div className="finance-edit-current-file">
          <a className="finance-detail-link" href={receipt} target="_blank" rel="noopener noreferrer">Ver comprobante actual</a>
          <Button type="button" variant="ghost" size="sm" onClick={() => { invalidate(); setReceipt(''); }}>Quitar comprobante</Button>
        </div>}
        <AdminFilePicker label={receipt && !file ? 'Reemplazar comprobante' : 'Adjuntar comprobante'}
          description="PDF, JPG o PNG"
          accept={RECEIPT_ACCEPT} maxSize={RECEIPT_MAX_SIZE} disabled={busy} busy={busy} files={file ? [file] : []}
          onFilesSelected={async ([next]) => { if (next) await attach(next); }} onRemove={() => { setFile(undefined); setReceipt(''); invalidate(); }} />
      </>}
      <label>Motivo de la corrección<Input required minLength={3} maxLength={160} value={reason}
        placeholder="Ej.: el hotel entregó una parte por transferencia" onChange={(event) => { invalidate(); setReason(event.target.value); }} /></label>
    </fieldset>
    {preview && <CorrectionComparison preview={preview} money={money} hotel={!!detail.hotel}
      commission={target.kind === 'commission'} moneyMovement={moneyMovement} />}
    {error && <p role="alert" className="finance-detail-review">{error}</p>}
    <div className="finance-edit-actions">
      <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Cancelar edición</Button>
      {preview && <Button type="button" variant="ghost" disabled={busy} onClick={invalidate}>Recalcular vista previa</Button>}
      <Button type="submit" disabled={busy || !valid || reason.trim().length < 3}>
        {busy ? 'Procesando…' : preview ? <><Check aria-hidden="true" /> Confirmar corrección</> : 'Revisar cambios'}
      </Button>
    </div>
  </form>;
}
