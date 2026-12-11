'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowLeft, CalendarDays, Compass, Eye, EyeOff, FileText, Image as ImageIcon, ListChecks, PenLine, Plus, Settings2, SlidersHorizontal } from 'lucide-react';

const sections = [
  { id: 'editor-basics', label: 'Información', icon: ListChecks },
  { id: 'editor-content', label: 'Contenido', icon: FileText },
  { id: 'salidas-section', label: 'Fechas y salidas', icon: CalendarDays },
  { id: 'adicionales-section', label: 'Adicionales', icon: Plus },
  { id: 'editor-operations', label: 'Operación y costos', icon: SlidersHorizontal },
  { id: 'editor-publication', label: 'Publicación', icon: Settings2 },
  { id: 'imagenes-section', label: 'Imágenes', icon: ImageIcon },
] as const;
type SectionId = (typeof sections)[number]['id'];

export default function PackageEditorHeader({ mode, name, cover, visible, savedVisible, hasChanges, submit }: {
  mode: 'create' | 'edit';
  name: string;
  cover?: string;
  visible: boolean;
  savedVisible?: boolean;
  hasChanges: boolean;
  submit: ReactNode;
}) {
  const creating = mode === 'create';
  const visibilityChanged = savedVisible !== undefined && visible !== savedVisible;
  const visibilityPending = creating || visibilityChanged;
  const visibility = visible ? 'Visible' : 'Oculta';
  const visibilityLabel = creating ? `${visibility} al crear`
    : visibilityChanged ? `${visibility} al guardar`
    : savedVisible === undefined ? 'Visibilidad sin confirmar' : `${visibility} en la web`;
  const VisibilityIcon = visible ? Eye : EyeOff;

  return <header className="admin-excursion-header">
    <div className="admin-excursion-header-top">
      <Link href="/admin/paquetes" className="admin-excursion-back">
        <ArrowLeft size={16} aria-hidden="true" />
        Volver a Excursiones
      </Link>
      <span className="admin-excursion-mode"><PenLine size={14} aria-hidden="true" />{creating ? 'Creación' : 'Edición'}</span>
    </div>
    <div className="admin-excursion-header-body">
      <div className="admin-excursion-identity">
        <div className="admin-excursion-cover">
          <Compass size={32} strokeWidth={1.5} aria-hidden="true" />
          {cover && <Image src={cover} alt="" fill sizes="(max-width: 600px) 60px, 112px" />}
        </div>
        <div className="admin-excursion-identity-text">
          <p className="admin-excursion-kicker">Editor de excursiones</p>
          <h1>{name.trim() || (creating ? 'Nueva excursión' : 'Editar excursión')}</h1>
          <p className="admin-excursion-description">
            {creating ? 'Prepará la ficha, las salidas y las condiciones antes de publicar.' : 'Gestioná la ficha, las salidas y la publicación de esta excursión.'}
          </p>
          <div className="admin-excursion-statuses" aria-live="polite">
            <span className="admin-excursion-status" data-tone={!visibilityPending && savedVisible ? 'public' : 'neutral'}>
              <VisibilityIcon size={14} aria-hidden="true" />{visibilityLabel}
            </span>
            {(creating || hasChanges) && <span className="admin-excursion-status" data-tone="pending">
              <span aria-hidden="true" />{creating ? 'Sin guardar' : 'Cambios sin guardar'}
            </span>}
          </div>
        </div>
      </div>
      <div className="admin-excursion-header-actions">{submit}</div>
    </div>
  </header>;
}

export function PackageEditorNavigation() {
  const ref = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState<SectionId>('editor-basics');

  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const targets = sections.flatMap(({ id }) => {
      const element = document.getElementById(id);
      return element ? [{ id, element }] : [];
    });
    let frame = 0;
    const update = () => {
      frame = 0;
      const marker = nav.getBoundingClientRect().bottom + 28;
      let visible: SectionId = 'editor-basics';
      for (const { id, element } of targets) {
        if (element.getBoundingClientRect().top > marker) break;
        visible = id;
      }
      const last = targets.at(-1);
      if (last && Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight &&
          last.element.getBoundingClientRect().top < window.innerHeight) {
        visible = last.id;
      }
      setCurrent(visible);
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update); };

    // The edit form can render after a bookmarked section's anchor was first resolved.
    targets.find(({ id }) => window.location.hash === `#${id}`)?.element.scrollIntoView({ block: 'start', behavior: 'instant' });
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    const form = nav.closest('form');
    if (form) observer.observe(form);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  useEffect(() => {
    const nav = ref.current;
    const link = nav?.querySelector('[aria-current="location"]');
    if (!nav || !link) return;
    const bounds = nav.getBoundingClientRect();
    const active = link.getBoundingClientRect();
    if (active.left < bounds.left) nav.scrollLeft += active.left - bounds.left - 6;
    else if (active.right > bounds.right) nav.scrollLeft += active.right - bounds.right + 6;
  }, [current]);

  return <nav ref={ref} className="admin-editor-nav" aria-label="Secciones de la excursión">
    {sections.map(({ id, label, icon: Icon }) => <a key={id} href={`#${id}`} aria-current={current === id ? 'location' : undefined}>
      <Icon size={16} aria-hidden="true" />{label}
    </a>)}
  </nav>;
}
