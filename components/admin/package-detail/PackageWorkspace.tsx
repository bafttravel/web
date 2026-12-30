'use client';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Clock,
  Database,
  FileText,
  Globe,
  Home,
  ImageIcon,
  Info,
  Layers,
  Pencil,
  Tag,
  Users,
} from 'lucide-react';
import type { PackageFormProps } from '../PackageForm';
import { TRANSPORTE_OPTIONS } from '@/lib/packages/admin-form';
import { humanizeExcursionType } from '@/lib/packages/package-types';
import { sanitizePackageRichHtml } from '@/lib/packages/rich-text-sanitize';
import { scrollToFormTarget } from '@/lib/packages/admin-submit-feedback';
import { DeparturePanel, useDepartureDraft } from '../SalidasManager';
import PackageOperationsEditor from '../PackageOperationsEditor';
import { EMPTY_PACKAGE_OPERATIONS } from '@/lib/operations/types';
import { AddonWorkspace } from './AddonWorkspace';
import DragDropOrderManager from '../DragDropOrderManager';
import { Box, Fact, Flag, Photo } from './Elements';
import './package.css';

const sections = [
  ['editor-basics', 'Información', Home],
  ['editor-content', 'Contenido', FileText],
  ['salidas-section', 'Fechas y salidas', CalendarDays],
  ['adicionales-section', 'Adicionales', Layers],
  ['editor-operations', 'Operación y costos', Database],
  ['editor-publication', 'Publicación', Globe],
  ['imagenes-section', 'Imágenes', ImageIcon],
] as const;
const aliases: Record<string, number> = {
  'descripcion-editor': 1,
  'itinerario-section': 1,
  mostrarItinerario: 1,
  'categorias-section': 0,
  'tipos-section': 0,
  'package-service-start-time': 4,
  visible: 5,
  ctaWhatsApp: 5,
  reservasHabilitadas: 5,
  manualBookingEnabled: 5,
  maxPersonasPorReserva: 5,
  destacado: 5,
};
function subscribe(update: () => void) {
  window.addEventListener('hashchange', update);
  window.addEventListener('popstate', update);
  return () => {
    window.removeEventListener('hashchange', update);
    window.removeEventListener('popstate', update);
  };
}
function active() {
  const hash = location.hash.slice(1);
  return (
    aliases[hash] ??
    Math.max(
      0,
      sections.findIndex(([id]) => id === hash)
    )
  );
}
function navigate(index: number) {
  const hash = '#' + sections[index][0];
  if (location.hash !== hash) {
    history.pushState(null, '', hash);
    window.dispatchEvent(new Event('hashchange'));
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}
function problemTab(field: string) {
  if (/^(descripcion$|mostrarItinerario|itinerarioSteps|condiciones)/.test(field)) return 1;
  if (field.startsWith('salidas')) return 2;
  if (field.startsWith('addons')) return 3;
  if (field.startsWith('operations')) return 4;
  if (/^(peopleCategories|maxPersonas|minLeadHours|reservas|manualBooking|visible|destacado|ctaWhatsApp)/.test(field)) return 5;
  return field.startsWith('imagenes') ? 6 : 0;
}
function Rich({ html }: { html: string }) {
  return <div className="pk-rich" dangerouslySetInnerHTML={{ __html: sanitizePackageRichHtml(html) }} />;
}
type Panels = Record<
  | 'notice'
  | 'identity'
  | 'description'
  | 'steps'
  | 'map'
  | 'duration'
  | 'classification'
  | 'prices'
  | 'transport'
  | 'from'
  | 'featured'
  | 'lists'
  | 'conditions'
  | 'operations'
  | 'visibility'
  | 'capacity'
  | 'categories'
  | 'pictures'
  | 'gallery',
  ReactNode
>;
export default function PackageWorkspace({
  form,
  panels: p,
  busy,
  dirty,
  orderPending,
  originalAddons,
}: {
  form: PackageFormProps;
  panels: Panels;
  busy: boolean;
  dirty: boolean;
  orderPending: boolean;
  originalAddons: PackageFormProps['addons'];
}) {
  const startEditing = useSearchParams().get('editar') === '1';
  const [editing, setEditing] = useState(startEditing);
  useEffect(() => {
    // Consume the shortcut once so saving or cancelling can remount the read-only view.
    if (!startEditing) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('editar');
    window.history.replaceState(null, '', url);
  }, [startEditing]);
  const [sub, setSub] = useState(0);
  const [selection, select] = useState('');
  const [reading, setReading] = useState(false);
  const departures = useDepartureDraft(form.salidas);
  const nav = useRef<HTMLElement>(null);
  const banner = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setCompact(!entry.isIntersecting), { rootMargin: '-132px 0px 0px' });
    if (banner.current) observer.observe(banner.current);
    return () => observer.disconnect();
  }, []);
  const tab = useSyncExternalStore(subscribe, active, () => 0);
  const v = form.watch();
  const problem = form.problem;
  const locked = busy || reading;
  const cover = form.imagenPortadaDesktopPreview[0] || form.imagenPortadaMobilePreview[0] || form.imagenTarjetaPreview[0];
  const category = v.categoriaIds?.map((id) => form.categorias.find((c) => c.id === id)?.nombre ?? id).join(' · ');
  const types = v.tipos
    ?.map((id) => form.excursionTypes.find((t) => t.value === id)?.label ?? humanizeExcursionType(id))
    .join(' · ');
  const price = '$' + Number(v.precio ?? 0).toLocaleString('es-AR');
  const pending = editing && dirty;
  const editingDeparture = editing && !!departures.list.panel;
  useEffect(() => {
    const current = nav.current;
    const el = current?.children[tab] as HTMLElement | undefined;
    if (!el || !current) return;
    const center = () => {
      current.scrollLeft = el.offsetLeft - (current.clientWidth - el.clientWidth) / 2;
    };
    const observer = new ResizeObserver(center);
    observer.observe(current);
    return () => observer.disconnect();
  }, [tab]);
  useEffect(() => {
    if (!problem) return;
    const frame = requestAnimationFrame(() => {
      navigate(problemTab(problem.path));
      if (problem.path.startsWith('condiciones')) setSub(2);
      if (problem.path === 'descripcion') setSub(0);
      if (problem.path.startsWith('addons')) select(form.addons[problem.index ?? 0]?.id ?? '');
      requestAnimationFrame(() =>
        scrollToFormTarget(
          problem.path === 'condiciones' ? `#condition-${problem.index}` : problem.path === 'addons' ? '#addon-title' : problem.path
        )
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [problem]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pending && !orderPending && !editingDeparture) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const guard = (event: MouseEvent) => {
      const link = event.target instanceof Element && event.target.closest('a');
      if (!link || link.target || event.ctrlKey || event.metaKey || event.button !== 0) return;
      if (link.pathname === location.pathname && link.search === location.search && link.hash) return;
      if (!confirm('Hay cambios sin guardar. ¿Salir y descartarlos?')) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', guard, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', guard, true);
    };
  }, [pending, orderPending, editingDeparture]);
  const actions = (
    <div className="pk-actions" data-edit={editing}>
      {!editing ? (
        <button type="button" disabled={locked} onClick={() => setEditing(true)}>
          <Pencil size={18} />
          Editar paquete
        </button>
      ) : (
        <>
          {(pending || orderPending) && <span role="status">{orderPending ? 'Orden pendiente' : 'Cambios sin guardar'}</span>}
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              if ((pending || orderPending || editingDeparture) && !confirm('¿Descartar los cambios del paquete?')) return;
              form.onDiscard?.();
              departures.list.reset();
              setEditing(false);
              select('');
            }}
          >
            Cancelar
          </button>
          {pending && (
            <button type="submit" disabled={locked || orderPending || editingDeparture} data-package-save>
              <Check size={18} />
              {busy ? 'Guardando…' : 'Guardar'}
            </button>
          )}
        </>
      )}
    </div>
  );
  return (
    <div className="pk" data-edit={editing} data-compact={compact}>
      <div className="pk-action-anchor">{actions}</div>
      <header ref={banner} className="pk-banner">
        {cover && <Image priority unoptimized fill alt="" src={cover} />}
        <Link href="/admin/paquetes">
          <ArrowLeft size={20} />
          Volver a Excursiones
        </Link>
        <p>Editor de excursiones</p>
        <h1>{v.titulo || 'Sin título'}</h1>
        <div>
          <span data-public={!!v.visible}>
            {v.visible && <Check size={16} />}
            {v.visible ? 'Visible' : 'Oculta'} {v.visible === form.savedVisible ? 'en la web' : 'al guardar'}
          </span>
          <span>
            <Tag size={21} />
            {v.moneda} {price}
          </span>
          <span>
            <Clock size={21} />
            {v.duracion}
          </span>
        </div>
      </header>
      <nav ref={nav} aria-label="Secciones de la excursión" className="pk-tabs">
        {sections.map(([id, label, Icon], i) => (
          <a
            key={id}
            href={'#' + id}
            aria-current={tab === i ? 'location' : undefined}
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey) return;
              e.preventDefault();
              navigate(i);
            }}
            onKeyDown={(e) => {
              const next = ({ ArrowRight: (i + 1) % 7, ArrowLeft: (i + 6) % 7, Home: 0, End: 6 } as Record<string, number>)[e.key];
              if (next !== undefined) {
                e.preventDefault();
                navigate(next);
                (nav.current?.children[next] as HTMLElement)?.focus();
              }
            }}
          >
            <Icon size={20} />
            {label}
          </a>
        ))}
      </nav>
      {p.notice}
      {orderPending && (
        <p className="pk-note" role="status">
          Guardá o deshacé el orden de destacados en{' '}
          <button type="button" onClick={() => navigate(5)}>
            Publicación
          </button>{' '}
          antes de guardar el paquete.
        </p>
      )}
      {editingDeparture && (
        <p className="pk-note" role="status">
          Aplicá o cancelá la edición en{' '}
          <button type="button" onClick={() => navigate(2)}>
            Fechas y salidas
          </button>{' '}
          antes de guardar el paquete.
        </p>
      )}
      <div key={tab} className="pk-panel" inert={busy} aria-label={sections[tab][1]} role="region">
        {tab === 0 && (
          <div className="pk-cols">
            <Box title="Información de la excursión" hint="Datos comerciales y clasificación del paquete." icon={Home}>
              {editing ? (
                <div className="pk-stack">
                  {p.identity}
                  {p.duration}
                  {p.classification}
                  {p.transport}
                  {p.map}
                </div>
              ) : (
                <div className="pk-facts">
                  <Fact label="Título">{v.titulo}</Fact>
                  <Fact label="Duración">{v.duracion}</Fact>
                  <div className="pk-wide">
                    <Fact label={`Descripción corta · ${v.descripcionCorta?.length ?? 0}/160`}>{v.descripcionCorta}</Fact>
                  </div>
                  <Fact label="Categorías">{category}</Fact>
                  <Fact label="Tipo">{types}</Fact>
                  <Fact label="Transporte">
                    {form.selectedTransportes.map((t) => TRANSPORTE_OPTIONS.find((x) => x.value === t)?.label ?? t).join(' · ')}
                  </Fact>
                  <Fact label="Google Maps embebido">{v.mapaGoogleEmbedUrl ? 'URL configurada' : 'Sin configurar'}</Fact>
                </div>
              )}
            </Box>
            <div className="pk-stack">
              <Box title="Tarifa base" hint="Precio y presentación comercial." icon={Database}>
                {editing ? (
                  <div className="pk-stack">
                    {p.prices}
                    {p.from}
                  </div>
                ) : (
                  <>
                    <Fact label="Precio base">
                      <strong>{price}</strong> {v.moneda}
                    </Fact>
                    <Flag
                      name="Tarifa especial"
                      hint={
                        v.tarifaEspecialHabilitada
                          ? `${v.moneda} ${v.tarifaEspecialPrecio} · Hasta ${v.tarifaEspecialFechaLimite}`
                          : 'Precio promocional con fecha límite.'
                      }
                      on={v.tarifaEspecialHabilitada}
                    />
                    <Flag name="Mostrar “Desde”" hint="En la tarjeta pública." on={v.mostrarDesde} />
                  </>
                )}
              </Box>
              <Box title="Vista de tarjeta" hint="Referencia de la ficha pública." icon={ImageIcon}>
                <div className="pk-preview">
                  <Photo url={form.imagenTarjetaPreview[0]} />
                  <div>
                    <small>{[category, types].filter(Boolean).join(' · ')}</small>
                    <b>{v.titulo}</b>
                    <div>
                      {v.mostrarDesde ? 'Desde ' : ''}
                      {price} {v.moneda}
                    </div>
                    <small>{v.duracion}</small>
                  </div>
                </div>
              </Box>
            </div>
          </div>
        )}
        {tab === 1 && (
          <div className="pk-cols">
            <div className="pk-stack">
              <Box title="Descripción completa" hint="Contenido enriquecido de la ficha de la excursión." icon={FileText}>
                <div className="pk-sub">
                  {['Descripción', 'Incluye / No incluye', 'Condiciones'].map((label, i) => (
                    <button type="button" key={label} aria-pressed={sub === i} onClick={() => setSub(i)}>
                      {label}
                    </button>
                  ))}
                </div>
                {sub === 0 && (editing ? p.description : <Rich html={v.descripcion} />)}
                {sub === 1 &&
                  (editing ? (
                    p.lists
                  ) : (
                    <div className="pk-facts">
                      {[form.includeItems, form.noIncludeItems].map((items, i) => (
                        <Fact key={i} label={i ? 'No incluye' : 'Incluye'}>
                          {items.map((x, j) => (
                            <p key={j}>{x}</p>
                          ))}
                        </Fact>
                      ))}
                    </div>
                  ))}
                {sub === 2 &&
                  (editing
                    ? p.conditions
                    : form.condicionesItems.map((c, i) => (
                        <details key={i}>
                          <summary>{c.titulo}</summary>
                          <p className="whitespace-pre-wrap">{c.texto}</p>
                        </details>
                      )))}
              </Box>
              <Box title="Incluidos y condiciones" hint="Acceso a los grupos de contenido.">
                <div className="pk-metrics">
                  {[form.includeItems, form.noIncludeItems, form.condicionesItems].map((items, i) => (
                    <button key={i} type="button" onClick={() => setSub(i === 2 ? 2 : 1)}>
                      <b>{items.length}</b>
                      <small>{['Incluye', 'No incluye', 'Condiciones'][i]}</small>
                    </button>
                  ))}
                </div>
              </Box>
            </div>
            <Box title="Itinerario por pasos" hint="Programa de la excursión." icon={Layers}>
              {editing ? (
                p.steps
              ) : (
                <>
                  <Flag name="Mostrar en la ficha pública" hint="" on={v.mostrarItinerario} />
                  {v.itinerarioSteps?.map((x, i) => (
                    <details key={x.id}>
                      <summary>
                        <b>{i + 1}</b>
                        {x.titulo || `Paso ${i + 1}`}
                      </summary>
                      {x.descripcion ? <Rich html={x.descripcion} /> : <small>Sin descripción</small>}
                    </details>
                  ))}
                </>
              )}
            </Box>
          </div>
        )}
        {tab === 2 && (
          <DeparturePanel
            state={departures}
            salidas={form.salidas}
            onSalidasChange={form.onSalidasChange}
            readOnly={!editing}
            currency={v.moneda || 'ARS'}
          />
        )}
        {tab === 3 && (
          <AddonWorkspace
            key={problem?.path === 'addons' ? problem.index : 'normal'}
            {...{ form, editing, selection, select, reading, setReading, originalAddons }}
          />
        )}
        {tab === 4 &&
          (editing ? (
            p.operations
          ) : (
            <PackageOperationsEditor
              directory={form.directory}
              directoryError={form.directoryError}
              retryDirectory={form.retryDirectory}
              readOnly
              value={v.operations ?? EMPTY_PACKAGE_OPERATIONS}
              onChange={() => {}}
            />
          ))}
        {tab === 5 && (
          <div className="pk-cols">
            <div className="pk-stack">
              <Box title="Configuración y publicación" hint="Controlá la disponibilidad comercial de la excursión." icon={Globe}>
                {editing ? (
                  p.visibility
                ) : (
                  <>
                    <Flag name="Visible en la web" hint="Publica la excursión en el sitio web." on={v.visible} />
                    <Flag name="Botón de WhatsApp" hint="Contacto directo en el detalle." on={v.ctaWhatsApp} />
                    <Flag name="Reservas en la web" hint="Activa el calendario público y checkout." on={v.reservasHabilitadas} />
                    <Flag
                      name="Disponible para reservas manuales"
                      hint="Permite cargar reservas desde el panel."
                      on={v.manualBookingEnabled}
                    />
                  </>
                )}
              </Box>
              <Box title="Categorías de pasajeros" hint="Límites por tipo de pasajero." icon={Layers}>
                {editing ? (
                  p.categories
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Nombre</th>
                        <th>Mín.</th>
                        <th>Máx.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.peopleCategories?.map((c) => (
                        <tr key={c.key}>
                          <td>{c.label}</td>
                          <td>{c.min}</td>
                          <td>{c.max}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Box>
            </div>
            <div className="pk-stack">
              <Box title="Capacidad por reserva" hint="Límite total por operación." icon={Users}>
                {editing ? (
                  p.capacity
                ) : (
                  <>
                    <Fact label="Máximo de personas por reserva">
                      <strong>{v.maxPersonasPorReserva}</strong> personas
                    </Fact>
                    <p className="pk-note">
                      <Info />
                      No establece un límite total de ventas por fecha.
                    </p>
                  </>
                )}
              </Box>
              <Box title="Excursión destacada y orden" hint="Posición en la página de inicio." icon={Layers}>
                {editing ? (
                  p.featured
                ) : (
                  <>
                    <Flag name="Marcar como destacado" hint="Visible en la sección de destacados." on={v.destacado} />
                    {form.currentId && (
                      <DragDropOrderManager
                        readOnly
                        collectionName="paquetes"
                        currentId={form.currentId}
                        onlyDestacados
                        maxItems={9}
                      />
                    )}
                  </>
                )}
              </Box>
            </div>
          </div>
        )}
        {tab === 6 && (
          <div className="pk-stack">
            <Box
              title="Imágenes de la excursión"
              hint="Tres archivos principales con funciones y formatos diferentes."
              icon={ImageIcon}
            >
              <div className="pk-images">
                {editing
                  ? p.pictures
                  : [form.imagenTarjetaPreview, form.imagenPortadaMobilePreview, form.imagenPortadaDesktopPreview].map(
                      (images, i) => (
                        <div key={i}>
                          <Photo url={images[0]} />
                          <b>{['Imagen de tarjeta', 'Portada móvil', 'Portada PC'][i]}</b>
                          <small>
                            {
                              [
                                '1200 × 900 px · Tarjetas del sitio',
                                '1080 × 1350 px · Portada móvil',
                                '1920 × 900 px · Portada de escritorio',
                              ][i]
                            }
                          </small>
                          <span className="pk-pill" data-visible={!!images.length}>
                            {images.length ? '1 imagen seleccionada' : 'Sin imagen'}
                          </span>
                        </div>
                      )
                    )}
              </div>
            </Box>
            <Box title="Galería de imágenes" hint={`${form.galeriaPreview.length} de 8 imágenes adicionales.`} icon={Layers}>
              {editing ? (
                p.gallery
              ) : (
                <div className="pk-images">
                  {form.galeriaPreview.map((url, i) => (
                    <Photo key={i} url={url} alt={`Imagen ${i + 1}`} />
                  ))}
                </div>
              )}
            </Box>
          </div>
        )}
      </div>
    </div>
  );
}
