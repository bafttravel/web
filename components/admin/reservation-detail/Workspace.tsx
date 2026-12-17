'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import * as Tabs from '@radix-ui/react-tabs';
import {
  ArrowLeft,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  Database,
  CreditCard,
  History,
  House,
  Info,
  MessageCircle,
  Pencil,
  Scale,
  Ticket,
  User,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { Reservation } from '@/components/landing-reserva/types';
import { financeStatusLabel, type VentaFinance } from '@/lib/sales/finance';
import { formatSaleAmount } from '@/lib/utils/currency';
import { reservationBusinessStatus, reservationServiceExecuted, reservationStatusLabels } from '@/lib/reservas/business-status';
import { adminDateLabel } from '@/lib/admin/dates';
import './workspace.css';

const sections = [
  ['Resumen', House],
  ['Pasajeros', User],
  ['Operación', BriefcaseBusiness],
  ['Pagos', CreditCard],
  ['Comunicaciones', MessageCircle],
  ['Historial', History],
] as const;
export type Section = (typeof sections)[number][0] | 'Documentos';

export function Panel({
  icon: Icon,
  title,
  hint,
  action,
  children,
  className = '',
}: {
  icon: LucideIcon;
  title: string;
  hint?: string;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rd-card ${className}`}>
      <header className="rd-heading">
        <span>
          <Icon aria-hidden size={23} />
        </span>
        <div>
          <h2>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rd-note">
      <Info size={19} />
      <div>
        <strong>{title}</strong>
        <div>{children}</div>
      </div>
    </div>
  );
}

export function FinancialSummary({ finance, compact = false }: { finance: VentaFinance; compact?: boolean }) {
  const values = [
    [Wallet, compact ? 'Total' : 'Total de la venta', finance.billedTotal],
    [Database, 'Cobrado', finance.totalPaid],
    [Scale, finance.balance < 0 ? 'Saldo a favor' : 'Saldo', Math.abs(finance.balance)],
  ] as const;
  return (
    <dl className="rd-money" aria-label="Resumen de importes">
      {values.map(([Icon, label, amount], i) => (
        <div key={label}>
          <Icon aria-hidden size={27} />
          <div>
            <dt>{label}</dt>
            <dd>
              {finance.currency ? formatSaleAmount(amount, finance.currency) : 'A confirmar'}
              {i === 2 && !amount && !compact && <Check aria-hidden size={22} />}
            </dd>
          </div>
        </div>
      ))}
    </dl>
  );
}

function Hero({ reservation: r, finance, actions }: { reservation: Reservation; finance: VentaFinance; actions: ReactNode }) {
  const status = reservationBusinessStatus(r, finance);
  const date = adminDateLabel(r.date);
  const parts = date.split('/');
  const month = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][Number(parts[1]) - 1];
  const paid = finance.status === 'settled';
  return (
    <header className="rd-hero">
      <Link href="/admin/ventas">
        <ArrowLeft size={20} />
        Todas las reservas
      </Link>
      <div className="rd-actions">{actions}</div>
      <div className="rd-name">
        Detalle de reserva<h1>{r.packageTitle || r.experienceTitle || 'Reserva'}</h1>
        <div className="rd-meta">
          <span>
            <Ticket />#{r.reservationCode?.replace(/^#/, '') || 'Pendiente'}
          </span>
          <span>
            <CalendarDays />
            {!r.date || r.date === 'sin-fecha' ? 'Fecha a coordinar' : month ? `${parts[0]} ${month} ${parts[2]}` : date}
          </span>
          <span>
            <User />
            {r.people} pasajero{r.people !== 1 && 's'}
          </span>
        </div>
        <div className="rd-badges">
          <span data-state={status}>
            {status === 'completed' && <Check />}
            {reservationStatusLabels[status]}
          </span>
          <span data-state={finance.status}>
            {paid && <Check />}
            {r.complimentary && !finance.billedTotal
              ? 'Cortesía'
              : !finance.balance && finance.status === 'pending'
                ? 'Sin saldo'
                : paid
                  ? 'Pagada'
                  : financeStatusLabel(finance)}
          </span>
          {reservationServiceExecuted(r) && <span data-state="completed">Realizada</span>}
        </div>
      </div>
      <FinancialSummary finance={finance} />
    </header>
  );
}

export function Drawer({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="rd-drawer" aria-describedby={undefined}>
        <DialogTitle>{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function ContextualSidebar({ children, dirty }: { children: ReactNode; dirty: boolean }) {
  const [context, setContext] = useState(false);
  return (
    <>
      <button className="rd-context" onClick={() => setContext(true)}>
        <Info size={16} />
        Detalles y acciones{dirty && ' · Cambios pendientes'}
      </button>
      {context ? (
        <Drawer title="Detalles y acciones" close={() => setContext(false)}>
          <div className="rd-stack">{children}</div>
        </Drawer>
      ) : (
        <aside className="rd-stack">{children}</aside>
      )}
    </>
  );
}

export function ReservationWorkspace({
  reservation,
  finance,
  section,
  navigate,
  editing,
  edit,
  cancel,
  save,
  dirty,
  busy,
  children,
  side,
}: {
  reservation: Reservation;
  finance: VentaFinance;
  section: Section;
  navigate: (section: Section) => void;
  editing: boolean;
  edit: () => void;
  cancel: () => void;
  save: () => void;
  dirty: boolean;
  busy: boolean;
  children: ReactNode;
  side: ReactNode;
}) {
  const [compact, setCompact] = useState(false);
  const hero = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || window.location.hash !== '#editar-operacion') return;
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    navigate('Operación');
    edit();
  }, [busy, navigate, edit]);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setCompact(entry.boundingClientRect.bottom <= 64), {
      rootMargin: '-64px 0px 0px',
    });
    if (hero.current) observer.observe(hero.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const guard = (e: MouseEvent) => {
      const link = e.target instanceof Element && e.target.closest('a');
      if (
        link &&
        !link.target &&
        !link.hash &&
        !e.metaKey &&
        !e.ctrlKey &&
        !window.confirm('Hay cambios sin guardar. ¿Salir y descartarlos?')
      )
        e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', guard, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', guard, true);
    };
  }, [dirty]);
  const actions = editing ? (
    <>
      <button disabled={busy} onClick={cancel}>
        Cancelar
      </button>
      <button className="rd-primary" disabled={!dirty || busy} onClick={save}>
        {busy ? 'Guardando…' : 'Guardar'}
      </button>
    </>
  ) : (
    <button className="rd-primary" disabled={busy} onClick={edit}>
      <Pencil size={19} />
      Editar reserva
    </button>
  );
  const active = section === 'Documentos' ? 'Pagos' : section;
  return (
    <div className="rd">
      <div ref={hero}>
        <Hero reservation={reservation} finance={finance} actions={compact ? null : actions} />
      </div>
      <Tabs.Root value={active} onValueChange={(v) => navigate(v as Section)}>
        <div className="rd-sticky">
          {compact && (
            <div className="rd-mini">
              <strong>
                #{reservation.reservationCode} · {reservation.packageTitle || reservation.experienceTitle}
              </strong>
              <div className="rd-actions">{actions}</div>
            </div>
          )}
          <Tabs.List className="rd-tabs" aria-label="Detalle de reserva">
            {sections.map(([name, Icon]) => (
              <Tabs.Trigger
                value={name}
                key={name}
                onClick={() => {
                  if (section === 'Documentos' && name === 'Pagos') navigate(name);
                }}
              >
                <Icon aria-hidden size={23} />
                {name}
                {name === 'Pasajeros' && ` (${reservation.people})`}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </div>
        <Tabs.Content value={active} className="rd-columns" data-section={section}>
          <div className="rd-stack">{children}</div>
          <ContextualSidebar key={section} dirty={dirty}>
            {side}
          </ContextualSidebar>
        </Tabs.Content>
      </Tabs.Root>
      <span className="sr-only" aria-live="polite">
        {dirty ? 'Cambios sin guardar' : ''}
      </span>
    </div>
  );
}
