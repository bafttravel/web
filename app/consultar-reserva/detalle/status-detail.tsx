'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import Image from 'next/image';
import { useLocale } from 'next-intl';
import { ArrowUpRight, CalendarDays, Check, ChevronDown, CircleAlert, CircleDot, Clock3, CreditCard, Download, Instagram, Mail, MapPin, UserRound, X, type LucideIcon } from 'lucide-react';
import { SiWhatsapp } from 'react-icons/si';
import { RESERVATIONS_EMAIL, SOCIAL_MEDIA } from '@/lib/constants';
import type { ReservationBusinessStatus } from '@/lib/reservas/business-status';
import type { ReservationPassengerSummary } from '@/lib/reservas/passengers';
import type { ReservationMoneyDetails } from '@/lib/sales/reservation-breakdown';
import { fractionDigitsForCents } from '@/lib/utils/currency';
import styles from './status-detail.module.css';

type Detail = {
  code: string; status: ReservationBusinessStatus; title: string; customerName?: string; dateFormatted?: string; departureTime: string;
  pickup: string; pickupTime: string; people: number | null; seats: string[]; extras: string[]; paymentMethods?: string[];
  passengers?: ReservationPassengerSummary[];
  moneyDetails?: ReservationMoneyDetails | null;
  total: number; paid: number; balance: number; currency: string; voucherAvailable: boolean; complimentary?: boolean;
};

const statusBadges = {
  completed: { label: 'Confirmada', icon: Check },
  reserved: { label: 'Con seña', icon: CircleDot },
  pending: { label: 'Sin pago', icon: CircleAlert },
  cancelled: { label: 'Cancelada', icon: X },
} satisfies Record<ReservationBusinessStatus, { label: string; icon: LucideIcon }>;

function DetailItem({ label, children, icon: Icon }: { label: string; children: ReactNode; icon?: LucideIcon }) {
  return (
    <div className={styles.detail}>
      <dt>{Icon && <Icon aria-hidden="true" size={15} />}{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Skeleton({ width, height }: { width: string; height?: string }) {
  return <span className={styles.skeleton} style={{ '--placeholder-width': width, '--placeholder-height': height } as CSSProperties} />;
}

function ReservationSkeleton() {
  return (
    <div aria-hidden="true">
      <div className={styles.hero}>
        <div className={styles.skeletonLines}>
          <Skeleton width="76px" />
          <Skeleton width="420px" height="2.6em" />
        </div>
        <Skeleton width="110px" height="34px" />
      </div>
      <div className={styles.sections}>
        <div className={styles.section}>
          <Skeleton width="94px" height="22px" />
          <div className={styles.departureFacts}>
            <Skeleton width="90%" height="43px" />
            <Skeleton width="80%" height="43px" />
          </div>
          <Skeleton width="100%" height="106px" />
        </div>
        <div className={styles.section}>
          <Skeleton width="100px" height="22px" />
          <div className={styles.departureFacts}><Skeleton width="65%" /><Skeleton width="50%" /></div>
        </div>
        <div className={`${styles.section} ${styles.payment}`}>
          <div className={styles.skeletonLines}>
            <Skeleton width="68px" height="22px" />
            <Skeleton width="100%" height="69px" />
            <Skeleton width="100%" height="48px" />
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ReservationStatusDetail() {
  const locale = useLocale();
  const [reservation, setReservation] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    const token = window.location.hash.slice(1);
    if (!token) {
      setError('Abrí el enlace completo que recibiste por correo o WhatsApp.');
      return;
    }
    fetch('/api/reservas/detalle', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ token }), signal: request.signal,
    }).then(async (response) => {
      if (!response.ok) {
        setError(response.status === 404 ? 'El enlace no es válido o venció.' : 'No pudimos consultar la reserva. Volvé a intentar.');
        return;
      }
      setReservation((await response.json()).reservation);
    }).catch(() => {
      if (!request.signal.aborted) setError('No pudimos consultar la reserva. Volvé a intentar.');
    });
    return () => request.abort();
  }, []);

  async function downloadVoucher() {
    setDownloading(true);
    setDownloadError('');
    try {
      const response = await fetch('/api/reservas/detalle', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ token: window.location.hash.slice(1), voucher: true }),
      });
      if (!response.ok) throw new Error('Voucher no disponible');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'voucher-BAFT.pdf';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setDownloadError('No pudimos descargar el voucher. Actualizá la página y volvé a intentar.');
    } finally {
      setDownloading(false);
    }
  }

  const money = (amount: number) => reservation && /^[A-Z]{3}$/i.test(reservation.currency)
    ? (amount / 100).toLocaleString('es-AR', { style: 'currency', currency: reservation.currency, ...fractionDigitsForCents(amount) })
    : 'A confirmar';
  const loading = !reservation && !error;
  const badge = reservation && statusBadges[reservation.status];
  const StatusIcon = badge?.icon;
  const supportUrl = SOCIAL_MEDIA.whatsapp || `mailto:${RESERVATIONS_EMAIL}`;
  const passengers = reservation?.passengers ?? [];
  const paymentConfirmed = Boolean(reservation?.complimentary || (reservation?.paid ?? 0) > 0);
  const paymentState = reservation?.complimentary ? 'Cortesía' : paymentConfirmed ? 'Pago completado' : 'Importe a confirmar';

  return (
    <div className={styles.page}>
      {loading && <p role="status" className="sr-only">Consultando tu reserva…</p>}
      <article className={styles.pass} aria-busy={loading}>
        <header className={styles.brandBar}>
          <Image className={styles.brand} src="/images/logo.png" width={100} height={36} alt="BAFT" />
          {loading ? <span aria-hidden="true"><Skeleton width="120px" height="28px" /></span> : reservation?.code && (
            <p className={styles.code}><span>Código de reserva</span><strong>#{reservation.code}</strong></p>
          )}
        </header>
        {loading ? <ReservationSkeleton /> : error ? (
          <section className={styles.errorCard}>
            <span className={styles.errorIcon}><CircleAlert aria-hidden="true" size={23} /></span>
            <h1>No pudimos abrir tu reserva</h1>
            <p role="alert">{error}</p>
            <a className={styles.supportLink} href={`/${locale}/consultar-reserva`}>
              Consultar con código de reserva <ArrowUpRight aria-hidden="true" size={16} />
            </a>
            <p>Para pedir un enlace nuevo, escribinos a <a href={`mailto:${RESERVATIONS_EMAIL}`}>{RESERVATIONS_EMAIL}</a>.</p>
          </section>
        ) : reservation && (
          <>
            <div className={styles.hero}>
              <div>
                <p className={styles.eyebrow}>Excursión</p>
                <h1>{reservation.title || 'Tu reserva'}</h1>
              </div>
              {badge && StatusIcon && (
                <span className={styles.badge} data-status={reservation.status}><StatusIcon aria-hidden="true" size={16} />{badge.label}</span>
              )}
            </div>
            <div className={styles.sections}>
              <section aria-labelledby="reservation-departure" className={styles.section}>
                <h2 id="reservation-departure" className={styles.sectionTitle}><CalendarDays aria-hidden="true" size={19} />Tu salida</h2>
                <dl className={styles.departureFacts}>
                  <DetailItem label="Fecha">{reservation.dateFormatted || 'A coordinar'}</DetailItem>
                  {reservation.departureTime && (
                    <DetailItem label="Horario de salida"><time dateTime={reservation.departureTime}>{reservation.departureTime}</time></DetailItem>
                  )}
                </dl>
                <dl className={styles.meeting}>
                  <DetailItem label="Horario de encuentro" icon={Clock3}>
                    {reservation.pickupTime ? <time dateTime={reservation.pickupTime}>{reservation.pickupTime}</time> : 'A confirmar'}
                  </DetailItem>
                  <DetailItem label="Punto de encuentro" icon={MapPin}>{reservation.pickup || 'A confirmar'}</DetailItem>
                </dl>
              </section>
              <section aria-labelledby="reservation-travellers" className={styles.section}>
                <h2 id="reservation-travellers" className={styles.sectionTitle}><UserRound aria-hidden="true" size={19} />Tu reserva</h2>
                <dl className={styles.travellers}>
                  <DetailItem label="A nombre de">{reservation.customerName || 'Sin informar'}</DetailItem>
                  <DetailItem label="Pasajeros">{reservation.people ?? 'Sin informar'}</DetailItem>
                  {reservation.seats.length > 0 && (
                    <DetailItem label="Butacas">
                      <ul role="list" className={styles.tags}>{reservation.seats.map((seat, index) => <li key={`${seat}-${index}`}>{seat}</li>)}</ul>
                    </DetailItem>
                  )}
                  {reservation.extras.length > 0 && (!reservation.moneyDetails || reservation.moneyDetails.incomplete) && (
                    <DetailItem label="Adicionales incluidos">
                      <ul role="list" className={styles.extras}>
                        {reservation.extras.map((extra, index) => <li key={`${extra}-${index}`}>{extra}</li>)}
                      </ul>
                    </DetailItem>
                  )}
                </dl>
                {passengers.length > 0 && (
                  <details className={styles.passengerDetails}>
                    <summary>Ver pasajeros <ChevronDown aria-hidden="true" size={18} /></summary>
                    <ul role="list" className={styles.passengerList}>
                      {passengers.map(({ name, category }, index) => (
                        <li key={`${name}-${index}`}>
                          <span>{name}</span>
                          {category && <span className={styles.passengerCategory}>{category === 'minor' ? 'Menor' : 'Adulto'}</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>
              <section aria-labelledby="reservation-payment" className={`${styles.section} ${styles.payment}`}>
                <h2 id="reservation-payment" className={styles.sectionTitle}><CreditCard aria-hidden="true" size={19} />Pago</h2>
                <dl className={styles.amounts}>
                  {reservation.paymentMethods?.length ? (
                    <DetailItem label="Medio de pago">
                      <ul role="list" className={styles.tags}>{reservation.paymentMethods.map((method) => <li key={method}>{method}</li>)}</ul>
                    </DetailItem>
                  ) : null}
                  {reservation.moneyDetails === null ? <DetailItem label="Importe">A confirmar</DetailItem> : reservation.moneyDetails ? reservation.moneyDetails.rows.map(({ label, value, emphasis }, index) => {
                    if (emphasis === 'paymentState') return null;
                    if (emphasis === 'due' || emphasis === 'credit') return (
                      <div key={`${label}-${index}`} className={styles.balance} data-pending={emphasis === 'due'}><dt>{label}</dt><dd>{value}</dd></div>
                    );
                    return <DetailItem key={`${label}-${index}`} label={label}>{emphasis === 'total' ? <strong>{value}</strong> : value}</DetailItem>;
                  }) : (
                    <>
                      <DetailItem label="Total">{money(reservation.total)}</DetailItem>
                      <DetailItem label="Abonado">{money(reservation.paid)}</DetailItem>
                      {reservation.balance !== 0 && (
                        <div className={styles.balance} data-pending={reservation.balance > 0}>
                          <dt>{reservation.balance < 0 ? 'Saldo a favor' : 'Saldo pendiente'}</dt>
                          <dd>{money(Math.abs(reservation.balance))}</dd>
                        </div>
                      )}
                    </>
                  )}
                </dl>
                {reservation.balance === 0 && reservation.moneyDetails !== null && (
                  <p className={styles.paymentState} data-confirmed={paymentConfirmed}>{paymentState}</p>
                )}
                {reservation.voucherAvailable && (
                  <button type="button" className={styles.voucherButton} disabled={downloading} onClick={() => void downloadVoucher()}>
                    <Download aria-hidden="true" size={18} /> {downloading ? 'Descargando…' : 'Descargar voucher'}
                  </button>
                )}
                {downloadError && <p role="alert" className={styles.downloadError}>{downloadError}</p>}
              </section>
            </div>
          </>
        )}
        {!loading && (
          <footer className={styles.footer}>
            <div><strong>Equipo BAFT</strong><p>¿Necesitás ayuda con tu reserva?</p></div>
            <div className={styles.footerLinks}>
              <a href={supportUrl} className={styles.supportLink}>
                 {SOCIAL_MEDIA.whatsapp ? <SiWhatsapp aria-hidden="true" size={17} /> : <Mail aria-hidden="true" size={17} />}
                 {SOCIAL_MEDIA.whatsapp ? 'Contactar por WhatsApp' : 'Contactar por email'}
                 <ArrowUpRight aria-hidden="true" size={15} />
              </a>
              {SOCIAL_MEDIA.instagram && SOCIAL_MEDIA.instagramHandle && (
                <a href={SOCIAL_MEDIA.instagram} className={styles.supportLink} aria-label={`Instagram ${SOCIAL_MEDIA.instagramHandle}`}>
                  <Instagram aria-hidden="true" size={17} />{SOCIAL_MEDIA.instagramHandle}
                </a>
              )}
            </div>
          </footer>
        )}
      </article>
    </div>
  );
}
