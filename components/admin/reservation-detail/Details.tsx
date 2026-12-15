import Link from 'next/link';
import { useState } from 'react';
import { auditActions, auditModules, type AuditEvent } from '@/lib/admin/audit';
import { operationsFetch } from '@/lib/operations/client';
import {
  BedDouble,
  BriefcaseBusiness,
  CalendarDays,
  Clock3,
  Copy,
  Flag,
  Globe,
  History,
  Layers,
  Mail,
  MessageCircle,
  Phone,
  Send,
  ShoppingBag,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Reservation } from '@/components/landing-reserva/types';
import type { ReservaPaymentEvent } from '@/lib/reservas';
import { adminCreationTime, adminDateLabel, adminDateTimeLabel } from '@/lib/admin/dates';
import { reservationOperationLabels } from '@/lib/admin/reservation-operation-labels';
import { salesChannelLabel } from '@/lib/admin/sales-channels';
import { reservationEmailKinds, reservationEmailStatus, type ReservationCommunication } from '@/lib/admin/reservation-communication';
import { formatSaleAmount } from '@/lib/utils/currency';
import { labels } from '../ReservationCommunicationPanel';
import { Note, Panel } from './Workspace';

export function Fact({ icon: Icon, label, value }: { icon?: LucideIcon; label: string; value?: string | null }) {
  return (
    <div>
      {Icon && <Icon aria-hidden size={22} />}
      <div>
        <dt>{label}</dt>
        <dd>{value || '—'}</dd>
      </div>
    </div>
  );
}

export function TripOverview({ r }: { r: Reservation }) {
  const op = reservationOperationLabels(r);
  return (
    <>
      <dl className="rd-facts">
        <Fact icon={CalendarDays} label="Fecha de salida" value={r.date === 'sin-fecha' ? 'A coordinar' : adminDateLabel(r.date)} />
        <Fact icon={Clock3} label="Horario" value={op.pickupTime || 'A confirmar'} />
        <Fact icon={Users} label="Pasajeros" value={`${r.people} persona${r.people === 1 ? '' : 's'}`} />
        <Fact icon={Flag} label="Proveedor" value={op.providers} />
      </dl>
      <dl className="rd-facts">
        <Fact icon={BedDouble} label={op.pickupLabel} value={op.pickup} />
        <Fact icon={User} label="Vendedor" value={op.sellerHotel} />
        <Fact icon={Layers} label="Canal" value={salesChannelLabel(r.operations?.channel ?? '')} />
      </dl>
    </>
  );
}

export function OperationDetails({ r, method }: { r: Reservation; method: string }) {
  const op = reservationOperationLabels(r);
  const commission = r.operations?.commissionMethod;
  return (
    <Panel icon={BriefcaseBusiness} title="Operación y retiro" hint="Datos necesarios para coordinar el servicio.">
      <dl className="rd-grid">
        <Fact label="Proveedor" value={op.providers} />
        <Fact label={op.pickupLabel} value={op.pickup} />
        <Fact label="Horario" value={op.pickupTime || 'A confirmar'} />
        <Fact label="Venta realizada por" value={op.sellerHotel} />
        <Fact label="Canal" value={salesChannelLabel(r.operations?.channel ?? '')} />
        <Fact
          label={r.operations?.sellerHotelId ? 'Medio de comisión' : 'Medio de pago'}
          value={
            r.operations?.sellerHotelId
              ? commission
                ? { cash: 'Pesos / efectivo', transfer: 'Transferencia / depósito', card: 'Tarjeta de crédito' }[commission]
                : 'Sin definir'
              : method
          }
        />
      </dl>
    </Panel>
  );
}

export function CustomerSummary({ r }: { r: Reservation }) {
  return (
    <Panel icon={User} title="Cliente y pasajero" hint="Datos del cliente que realiza la reserva.">
      <dl className="rd-facts">
        <div>
          <div>
            <dt>
              <strong>{r.customerName || 'Sin nombre'}</strong>
            </dt>
            <dd>
              <Mail size={16} />
              {r.whatsappOnly ? 'Solo WhatsApp' : r.customerEmail || 'Sin email'}
            </dd>
          </div>
        </div>
        <Fact icon={Phone} label="Teléfono" value={r.customerPhone} />
        <Fact icon={Globe} label="País" value={r.customerCountry} />
      </dl>
    </Panel>
  );
}

export function Contact({ r }: { r: Reservation }) {
  return (
    <>
      <Panel icon={Mail} title="Información de contacto">
        {Object.entries({ 'Correo electrónico': r.customerEmail, Teléfono: r.customerPhone }).map(([label, value]) => (
          <div className="rd-row" key={label}>
            {label}
            <strong>{value || '—'}</strong>
            {value && (
              <button
                aria-label={`Copiar ${label}`}
                title={`Copiar ${label}`}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(value);
                    toast.success('Copiado');
                  } catch {
                    toast.error('No se pudo copiar');
                  }
                }}
              >
                <Copy size={15} />
              </button>
            )}
          </div>
        ))}
      </Panel>
      <Note title="Datos de esta reserva">La información se modifica mediante el modo de edición global.</Note>
    </>
  );
}

export function Purchases({ items }: { items: Reservation[] }) {
  return (
    <Panel icon={ShoppingBag} title="Otras compras del cliente" hint="Reservas asociadas al mismo cliente.">
      {items.length ? (
        <table className="rd-table">
          <thead>
            <tr>
              <th>Excursión</th>
              <th>Fecha</th>
              <th>Importe</th>
            </tr>
          </thead>
          <tbody>
            {items.map((o) => (
              <tr key={o.id}>
                <td>
                  <Link href={`/admin/ventas/${o.id}`}>{o.packageTitle || o.experienceTitle || 'Venta'}</Link>
                </td>
                <td>{adminDateLabel(o.date)}</td>
                <td>{formatSaleAmount(o.amountTotal, o.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>Sin otras compras disponibles.</p>
      )}
    </Panel>
  );
}

export function CommunicationTimeline({
  data,
  mode,
  open,
  id,
}: {
  data: ReservationCommunication | null;
  mode: 'Resumen' | 'Historial' | 'Comunicaciones';
  open: () => void;
  id: string;
}) {
  const rows = data?.rows.map((row) => ({ ...row, status: reservationEmailStatus(row, data.checkedAt) })) ?? [];
  if (mode === 'Comunicaciones')
    return (
      <>
        <Panel icon={Send} title="Resumen de comunicaciones">
          {data ? (
            <>
              {Array.from(new Set(rows.map((r) => r.status))).map((status) => (
                <div key={status} className="rd-row">
                  {labels[status]}
                  <strong>{rows.filter((r) => r.status === status).length}</strong>
                </div>
              ))}
              <div className="rd-row">
                Última consulta<strong>{adminDateTimeLabel(data.checkedAt)}</strong>
              </div>
            </>
          ) : (
            <p>Sin datos actualizados.</p>
          )}
        </Panel>
        <Panel icon={History} title="Historial de comunicaciones" hint="Consultá el registro de envíos disponible.">
          <Link
            className="rd-button"
            href={`/admin/emails?${new URLSearchParams({ reservationId: id, view: rows.some((row) => row.job?.status === 'sent' || row.previousSentAt) ? 'sent' : rows.some((row) => row.job?.status === 'failed') ? 'problems' : 'queue' })}`}
          >
            <History size={16} />
            Ver historial
          </Link>
        </Panel>
        <Note title="Envíos manuales">Cada envío conserva su acción y confirmación específica.</Note>
      </>
    );
  const summary = mode === 'Resumen';
  return (
    <Panel
      icon={summary ? MessageCircle : Mail}
      title={summary ? 'Comunicaciones' : 'Actividad de comunicaciones'}
      hint={summary ? 'Envíos vinculados a esta reserva.' : undefined}
    >
      <button className={summary ? 'rd-timeline' : 'rd-mail-list'} onClick={open} aria-label="Ver comunicaciones">
        {rows.map(({ kind, status, job, voucherScheduledFor }) => (
          <span key={kind} data-state={status}>
            <strong>{reservationEmailKinds.find((k) => k.id === kind)?.label}</strong>
            <span>
              {labels[status]}
              {summary && status === 'scheduled' && (job?.nextAttemptAt || voucherScheduledFor)
                ? `: ${adminDateTimeLabel(job?.nextAttemptAt || voucherScheduledFor)}`
                : ''}
            </span>
          </span>
        ))}
        {!data && 'Consultar estado de envíos'}
      </button>
    </Panel>
  );
}

export function ReservationActivity({
  r,
  rows,
  describe,
}: {
  r: Reservation;
  rows: ReservaPaymentEvent[];
  describe: (p: ReservaPaymentEvent) => string;
}) {
  const events = [
    ...(r.createdAt ? [{ date: r.createdAt, title: 'Reserva creada', note: '', state: 'created' }] : []),
    ...(r.statusHistory ?? []).map((h) => ({
      date: h.createdAt,
      title:
        h.event === 'service_executed' || (h.status === 'completed' && (h.actor === 'admin' || r.createdByAdmin !== false))
          ? 'Servicio realizado'
          : h.status === 'cancelled'
            ? 'Cancelada'
            : 'Reserva activa',
      note: h.note || '',
      state: h.status,
    })),
    ...rows.map((p) => ({
      date: p.occurredAt ?? p.createdAt,
      title: describe(p),
      state: p.status,
      note: [formatSaleAmount(p.amount, p.currency || r.currency), p.recordedBy, p.correctionReason, p.message]
        .filter(Boolean)
        .join(' · '),
    })),
  ].sort((a, b) => (adminCreationTime(a.date) ?? 0) - (adminCreationTime(b.date) ?? 0));
  return (
    <Panel icon={History} title="Historial de la reserva" hint="Registro cronológico disponible.">
      <ol className="rd-timeline">
        {events.map(({ date, title, note, state }, i) => (
          <li key={i} data-state={state}>
            <strong>{title}</strong>
            <span>{adminDateTimeLabel(date)}</span>
            {note && <span>{note}</span>}
          </li>
        ))}
      </ol>
      {!events.length && <p>Sin eventos registrados.</p>}
    </Panel>
  );
}

export function AuditTrail({ id, request = operationsFetch }: { id: string; request?: typeof operationsFetch }) {
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function more() {
    if (busy || cursor === null) return;
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams({ q: id, view: 'events' });
      if (cursor) params.set('cursor', cursor);
      const result = await request<{ rows: AuditEvent[]; next: string | null }>(`/api/admin/auditoria?${params}`);
      setItems((old) => [...old, ...result.rows.filter((row) => row.recordId === id && !old.some((e) => e.id === row.id))]);
      setCursor(result.next);
    } catch {
      setError('No se pudo consultar la auditoría. Volvé a intentarlo.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="rd-audit"
      onToggle={(event) => {
        if (event.currentTarget.open && cursor === '') void more();
      }}
    >
      <summary>Auditoría de la reserva</summary>
      {items.map((item) => (
        <div className="rd-row" key={item.id}>
          <span>
            {auditModules[item.module]} · {auditActions[item.action]}
            <small className="block">{item.actor?.email || item.actor?.role}</small>
          </span>
          <strong>{adminDateTimeLabel(item.recordedAt)}</strong>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      {!error && !busy && !items.length && (
        <p>{cursor ? 'Sin coincidencias en las páginas consultadas.' : 'Sin eventos de auditoría asociados.'}</p>
      )}
      {cursor !== null && (
        <button className="rd-button" disabled={busy} onClick={more}>
          {busy ? 'Consultando…' : error ? 'Reintentar' : 'Consultar eventos anteriores'}
        </button>
      )}
    </details>
  );
}
