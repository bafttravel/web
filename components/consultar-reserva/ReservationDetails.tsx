import { Clock3, MapPin } from 'lucide-react';
import type { ReservationMoneyRow } from '@/lib/sales/reservation-breakdown';
import styles from './reservation-details.module.css';

const spanishDepartureLabels = {
  date: 'Fecha',
  departureTime: 'Horario de salida',
  pickupTime: 'Horario de encuentro',
  pickupPoint: 'Punto de encuentro',
  toConfirm: 'A confirmar',
};

export function ReservationDepartureFacts({ date, departureTime, pickupTime, pickup, labels = spanishDepartureLabels }: {
  date: string;
  departureTime?: string;
  pickupTime?: string;
  pickup?: string;
  labels?: typeof spanishDepartureLabels;
}) {
  return (
    <dl className={styles.departureFacts}>
      <div>
        <dt>{labels.date}</dt>
        <dd>{date}</dd>
      </div>
      {departureTime && (
        <div>
          <dt>{labels.departureTime}</dt>
          <dd><time dateTime={departureTime}>{departureTime}</time></dd>
        </div>
      )}
      <div>
        <dt><Clock3 aria-hidden="true" size={15} />{labels.pickupTime}</dt>
        <dd>{pickupTime ? <time className={styles.pickupTime} dateTime={pickupTime}>{pickupTime}</time> : labels.toConfirm}</dd>
      </div>
      <div>
        <dt><MapPin aria-hidden="true" size={15} />{labels.pickupPoint}</dt>
        <dd>{pickup || labels.toConfirm}</dd>
      </div>
    </dl>
  );
}

export function ReservationMoneyTable({ rows, label }: { rows: ReservationMoneyRow[]; label: string }) {
  return (
    <table className={styles.moneyTable} aria-label={label}>
      <tbody>
        {rows.map(({ label, value, emphasis, details }, index) => (
          <tr key={`${label}-${index}`} data-emphasis={emphasis}>
            <th scope="row">
              {label}
              {details?.map((detail) => <span key={detail} className={styles.moneyDetail}>{detail}</span>)}
            </th>
            <td>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
