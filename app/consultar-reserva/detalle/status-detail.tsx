'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { Armchair, BusFront, Calendar, Check, CircleAlert, Clock, CreditCard, Download, Link2, MapPin, Plus, Users, X, type LucideIcon } from 'lucide-react';
import { RESERVATIONS_EMAIL } from '@/lib/constants';
import type { ReservationBusinessStatus } from '@/lib/reservas/business-status';
import styles from './status-detail.module.css';

type Detail = {
  code: string; status: ReservationBusinessStatus; statusLabel: string; title: string; date: string; departureTime: string;
  pickup: string; pickupTime: string; people: number; seats: string[]; extras: string[];
  total: number; paid: number; balance: number; currency: string; voucherAvailable: boolean;
};

type DetailRow = readonly [label: string, value: ReactNode, icon?: LucideIcon];

function DetailRows({ rows }: { rows: ReadonlyArray<DetailRow> }) {
  return rows.map(([label, value, Icon]) => (
    <div key={label} className={styles.row}>
      <dt>{Icon && <Icon aria-hidden="true" size={22} />}{label}</dt>
      <dd>{value}</dd>
    </div>
  ));
}

function Skeleton({ width, height }: { width: string; height?: string }) {
  return <span className={styles.skeleton} style={{ '--placeholder-width': width, '--placeholder-height': height } as CSSProperties} />;
}

function ReservationSkeleton() {
  return (
    <div aria-hidden="true">
      <div className={styles.hero}>
        <span className={styles.heroIcon}><Skeleton width="54%" height="48%" /></span>
        <div className={styles.skeletonLines}>
          <Skeleton width="85%" height="2.3em" />
          <Skeleton width="62%" height="1.25em" />
        </div>
      </div>
      <div className={styles.statusSlot}><Skeleton width="256px" height="42px" /></div>
      <div className={styles.section}>
        <div className={styles.sectionTitle}><Skeleton width="140px" /></div>
        {[62, 142, 124, 145, 92].map((width) => (
          <div key={width} className={styles.row}>
            <Skeleton width={`${width}px`} /><Skeleton width="28%" />
          </div>
        ))}
      </div>
      <div className={styles.section}>
        <div className={styles.sectionTitle}><Skeleton width="98px" /></div>
        <div className={styles.row}><Skeleton width="44px" /><Skeleton width="100px" /></div>
        <div className={styles.row}><Skeleton width="76px" /><Skeleton width="80px" /></div>
        <div className={styles.balance}><Skeleton width="140px" /><Skeleton width="100px" /></div>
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
      setError('Abrí el enlace completo que recibiste por correo.');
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
    ? new Intl.NumberFormat('es-AR', { style: 'currency', currency: reservation.currency }).format(amount / 100)
    : 'A confirmar';
  const loading = !reservation && !error;
  const cancelled = reservation?.status === 'cancelled';
  const title = error ? 'No pudimos abrir tu reserva'
    : cancelled ? 'Tu reserva está cancelada'
    : reservation?.status === 'completed' ? 'Tu reserva está confirmada'
    : 'Tu reserva está registrada';
  const HeroIcon = error ? CircleAlert : cancelled ? X : Check;

  return (
    <div className={styles.page}>
      {loading && <p role="status" className="sr-only">Consultando tu reserva…</p>}
      <article className={styles.card} aria-busy={loading}>
        <header className={styles.top}>
          <p className={styles.brand}>BAFT</p>
          {loading ? <span className={styles.codeSkeleton} aria-hidden="true"><Skeleton width="100%" height="36px" /></span> : reservation?.code && (
            <p className={styles.code}><Link2 aria-hidden="true" size={20} /> Reserva #{reservation.code}</p>
          )}
        </header>
        {loading ? <ReservationSkeleton /> : (
          <div className={styles.content}>
            <div className={styles.hero}>
              <span className={`${styles.heroIcon} ${cancelled || error ? styles.heroIconCancelled : ''}`}>
                <HeroIcon aria-hidden="true" size={38} strokeWidth={3} />
              </span>
              <div className={styles.heroCopy}>
                <h1>{title}</h1>
                {error ? <p role="alert">{error}</p> : (
                  <p>{reservation?.title || 'Accedé al detalle de tu salida.'}</p>
                )}
              </div>
            </div>
            {error ? (
              <div className={styles.errorLinks}>
                <a href={`/${locale}/consultar-reserva`}>Consultar con código de reserva</a>
                <p>Para pedir un enlace nuevo, escribinos a <a href={`mailto:${RESERVATIONS_EMAIL}`}>{RESERVATIONS_EMAIL}</a>.</p>
              </div>
            ) : reservation && (
              <>
                <div className={styles.statusSlot}>
                  <p className={`${styles.status} ${cancelled ? styles.statusCancelled : ''}`}>
                    <CreditCard aria-hidden="true" size={24} /> {reservation.statusLabel}
                  </p>
                </div>
                <section aria-labelledby="reservation-departure" className={styles.section}>
                  <h2 id="reservation-departure" className={styles.sectionTitle}><Calendar aria-hidden="true" size={26} />Tu salida</h2>
                  <dl>
                    <DetailRows rows={[
                      ['Fecha', /^\d{4}-\d{2}-\d{2}$/.test(reservation.date) ? reservation.date.split('-').reverse().join('/') : 'A coordinar', Calendar],
                      ['Horario de salida', reservation.departureTime || 'A confirmar', Clock],
                      ['Lugar de retiro', reservation.pickup || 'A confirmar', MapPin],
                      ['Horario de retiro', reservation.pickupTime || 'A confirmar', BusFront],
                      ['Pasajeros', reservation.people, Users],
                      ...(reservation.seats.length ? [['Butacas', reservation.seats.join(', '), Armchair] as const] : []),
                      ...(reservation.extras.length ? [[
                        'Adicionales',
                        <ul key="extras" className="space-y-1">
                          {reservation.extras.map((extra, index) => <li key={`${index}-${extra}`}>{extra}</li>)}
                        </ul>,
                        Plus,
                      ] as const] : []),
                    ]} />
                  </dl>
                </section>
                <section aria-labelledby="reservation-payment" className={styles.section}>
                  <h2 id="reservation-payment" className={styles.sectionTitle}><CreditCard aria-hidden="true" size={26} />Pago</h2>
                  <dl className={styles.amounts}>
                    <DetailRows rows={[['Total', money(reservation.total)], ['Abonado', money(reservation.paid)]]} />
                    <div className={styles.balance}>
                      <dt>{reservation.balance < 0 ? 'Saldo a favor' : reservation.balance === 0 ? 'Saldo' : 'Saldo pendiente'}</dt>
                      <dd>{reservation.balance === 0 ? 'Sin saldo pendiente' : money(Math.abs(reservation.balance))}</dd>
                    </div>
                  </dl>
                </section>
                {reservation.voucherAvailable && (
                  <button type="button" className={styles.voucherButton} disabled={downloading} onClick={() => void downloadVoucher()}>
                    <Download aria-hidden="true" size={18} /> {downloading ? 'Descargando…' : 'Descargar voucher'}
                  </button>
                )}
                {downloadError && <p role="alert" className={styles.downloadError}>{downloadError}</p>}
              </>
            )}
          </div>
        )}
      </article>
    </div>
  );
}
