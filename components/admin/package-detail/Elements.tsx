import type { ReactNode } from 'react';
import Image from 'next/image';
import { ImageIcon, type LucideIcon } from 'lucide-react';
export function Box({
  title,
  hint,
  icon: Icon,
  children,
}: {
  title: string;
  hint?: string;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <section className="pk-box">
      <header>
        {Icon && (
          <span>
            <Icon size={21} />
          </span>
        )}
        <div>
          <h2>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pk-fact">
      <small>{label}</small>
      {children || '—'}
    </div>
  );
}
export function Flag({ name, hint, on }: { name: string; hint: string; on?: boolean }) {
  return (
    <div className="pk-row">
      <div>
        {name}
        <small>{hint}</small>
      </div>
      <span role="img" aria-label={on ? 'Activado' : 'Desactivado'} className="pk-flag" data-on={!!on} />
    </div>
  );
}
export function Photo({ url, alt = '' }: { url?: string; alt?: string }) {
  return (
    <span className="pk-photo">{url ? <Image unoptimized src={url} alt={alt} fill /> : <ImageIcon aria-label="Sin imagen" />}</span>
  );
}
