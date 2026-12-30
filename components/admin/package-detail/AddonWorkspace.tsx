'use client';
import { useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp, Copy, FileText, Info, Layers, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { FormattedAmountInput } from '@/components/ui/formatted-amount-input';
import { createEmptyAddon, MAX_PACKAGE_ADDONS, type AddonFormItem } from '@/lib/packages/package-addons';
import { IMAGE_ACCEPT, IMAGE_MAX_SIZE } from '@/lib/admin/files';
import AdminFilePicker from '../AdminFilePicker';
import { AddonImporter } from '../AddonsManager';
import AddonProviderTerms, { AddonProviderList } from '../AddonProviderTerms';
import { GlobalAddonPicker } from '../ExcursionGlobalAddons';
import type { PackageFormProps } from '../PackageForm';
import { Box, Photo } from './Elements';

const mobile = () => matchMedia('(max-width: 900px)');
function subscribe(update: () => void) {
  const media = mobile();
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
export function AddonWorkspace({
  form,
  editing,
  selection,
  select,
  reading,
  setReading,
  originalAddons,
}: {
  originalAddons: AddonFormItem[];
  form: PackageFormProps;
  editing: boolean;
  selection: string;
  select: (id: string) => void;
  reading: boolean;
  setReading: (value: boolean) => void;
}) {
  const { addons: items, onAddonsChange: change } = form;
  const compact = useSyncExternalStore(
    subscribe,
    () => mobile().matches,
    () => false
  );
  const [open, setOpen] = useState(form.problem?.path === 'addons');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [importing, setImporting] = useState(false);
  const [drag, setDrag] = useState('');
  const currency = form.watch('moneda');
  const rows = items.filter(
    (x) => (!filter || String(x.enabled && !x.globalInactive) === filter) && x.title.toLowerCase().includes(search.trim().toLowerCase())
  );
  const item = rows.find((x) => x.id === selection) ?? rows[0];
  const index = items.indexOf(item);
  const original = originalAddons.find((x) => x.id === item?.id);
  const links = form.watch('operations')?.addonLinks ?? [];
  const linked = links.some(link => link.addonId === item?.id);
  const room = MAX_PACKAGE_ADDONS - items.length;
  const price = (x: AddonFormItem) => '$' + x.price.toLocaleString('es-AR');
  const pick = (id: string) => {
    select(id);
    setOpen(true);
  };
  function add(next: AddonFormItem[]) {
    if (!next.length || room <= 0) return;
    change([...items, ...next.slice(0, room)]);
    setFilter('');
    setSearch('');
    setImporting(false);
    pick(next[0].id);
    if (next.length > room) toast.warning(`Se importaron ${room} adicionales. Máximo: ${MAX_PACKAGE_ADDONS}.`);
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
  }
  function patch(values: Partial<AddonFormItem>) {
    change(items.map((x) => (x.id === item.id ? { ...x, ...values } : x)));
  }
  const invalid = form.problem?.path === 'addons' && form.problem.index === index;
  const inspector = (
    <Box title="Detalle del adicional" hint={editing ? 'Campos editables del servicio seleccionado.' : item?.title} icon={FileText}>
      {!item ? (
        <p>Seleccioná un adicional para ver su detalle.</p>
      ) : (
        <>
          {editing ? (
            <fieldset key={item.id} className="pk-stack" disabled={reading}>
              <label>
                Título *
                <input
                  id="addon-title"
                  disabled={linked}
                  maxLength={80}
                  value={item.title}
                  onChange={(e) => {
                    setSearch('');
                    patch({ title: e.target.value });
                  }}
                />
              </label>
              {invalid && !item.title.trim() && <p role="alert">Ingresá un título.</p>}
              <label>
                Descripción
                <textarea
                  data-changed={!!original && original.description !== item.description}
                  maxLength={400}
                  rows={3}
                  value={item.description}
                  onChange={(e) => patch({ description: e.target.value })}
                />
              </label>
              <div className="pk-facts">
                {!linked && <label>
                  Precio por {item.scope === 'per_booking' ? 'reserva' : 'pasajero'} * ({currency})
                  <FormattedAmountInput value={item.price} onChange={(price) => patch({ price })} />
                </label>}
                {!linked && <label>Aplicación
                  <select value={item.scope ?? 'per_person'} onChange={e => patch({ scope: e.target.value === 'per_booking' ? 'per_booking' : 'per_person' })}>
                    <option value="per_booking">Por reserva</option><option value="per_person">Por pasajero</option>
                  </select>
                </label>}
                {!linked && <label className="pk-row">Exclusivo de esta excursión
                  <Switch checked={!!item.exclusive} onCheckedChange={exclusive => patch({ exclusive })} />
                </label>}
                <label className="pk-row">
                  Visible en el modal
                  <Switch
                    checked={item.enabled}
                    onCheckedChange={(enabled) => {
                      setFilter('');
                      patch({ enabled });
                    }}
                  />
                </label>
              </div>
              {invalid && item.price <= 0 && <p role="alert">Ingresá un precio mayor a cero.</p>}
            </fieldset>
          ) : (
            <>
              <div className="pk-row">
                Precio por {item.scope === 'per_booking' ? 'reserva' : 'pasajero'}
                <b>
                  {currency} {price(item)}
                </b>
              </div>
              <div className="pk-row">
                Visible en el modal
                <span className="pk-pill" data-visible={item.enabled && !item.globalInactive}>
                  {item.enabled && !item.globalInactive ? 'Visible' : 'Oculto'}
                </span>
              </div>
              <div className="pk-row">
                Descripción<span>{item.description || 'Sin descripción'}</span>
              </div>
            </>
          )}
          <AddonProviderTerms form={form} item={item} readOnly={!editing || reading} />
          <div className="pk-preview">
            <Photo url={item.image} />
            <div>
              <b>Imagen de tarjeta</b>
              <small>800 × 600 px · Hasta 10 MB</small>
              <small>Se sube al guardar la excursión.</small>
              {editing && (
                <AdminFilePicker
                  label="Imagen del adicional"
                  description="800 × 600 px"
                  accept={IMAGE_ACCEPT}
                  maxSize={IMAGE_MAX_SIZE}
                  busy={reading}
                  showSelectedFiles={false}
                  successLabel=""
                  onFilesSelected={async ([file]) => {
                    if (!file) return;
                    setReading(true);
                    try {
                      const image = await new Promise<string>((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(String(reader.result));
                        reader.onerror = () => reject(new Error('No se pudo leer la imagen'));
                        reader.readAsDataURL(file);
                      });
                      patch({ image, imageKey: null });
                    } finally {
                      setReading(false);
                    }
                  }}
                />
              )}
            </div>
          </div>
          {editing && (
            <div className="pk-row">
              <button
                type="button"
                aria-label="Subir adicional"
                disabled={!index || reading}
                onClick={() => move(index, index - 1)}
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                aria-label="Bajar adicional"
                disabled={index === items.length - 1 || reading}
                onClick={() => move(index, index + 1)}
              >
                <ArrowDown />
              </button>
              {item.image && (
                <button type="button" disabled={reading} onClick={() => patch({ image: '', imageKey: null })}>
                  Quitar imagen
                </button>
              )}
              {linked && original ? <small>Para dejar de ofrecerlo, ocultalo y conservá el vínculo histórico.</small> : <button
                type="button"
                disabled={reading}
                className="text-red-700"
                onClick={() => {
                  if (confirm('¿Quitar este adicional del borrador?')) {
                    change(items.filter((x) => x !== item));
                    setOpen(false);
                  }
                }}
              >
                <Trash2 size={16} />
                Eliminar
              </button>}
            </div>
          )}
        </>
      )}
    </Box>
  );
  return (
    <div className="pk-cols">
      <div className="pk-stack">
        <Box
          title="Adicionales de la excursión"
          hint={
            editing ? 'Modo edición · Los cambios se mantienen en el borrador.' : 'Servicios opcionales después de elegir la fecha.'
          }
          icon={Layers}
        >
          <div className="pk-tools">
            <input
              type="search"
              placeholder="Buscar adicional…"
              aria-label="Buscar adicional"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select aria-label="Visibilidad" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">Todos los estados</option>
              <option value="true">Visibles</option>
              <option value="false">Ocultos</option>
            </select>
            {editing && (
              <button type="button" disabled={room <= 0 || reading} onClick={() => setImporting(!importing)}>
                <Copy size={16} />
                Importar
              </button>
            )}
          </div>
          {editing && importing && (
            <AddonImporter
              currentId={form.currentId}
              disabled={reading}
              onImport={(list) => {
                const titles = new Set(items.map((x) => x.title.trim().toLowerCase()));
                const fresh = list.filter((x) => !titles.has(x.title.trim().toLowerCase()));
                if (!fresh.length) toast.info('Esos adicionales ya están en esta excursión.');
                add(fresh);
              }}
            />
          )}
          {editing && <GlobalAddonPicker form={form} disabled={reading} onAdd={item => add([item])} />}
          {editing && <AddonProviderList form={form} disabled={reading} />}
          <table className="pk-addons">
            <thead>
              <tr>
                <th>Adicional</th>
                <th>Precio unitario</th>
                <th>Visibilidad</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr
                  key={x.id}
                  data-selected={item === x}
                  onClick={() => pick(x.id)}
                  draggable={editing && !reading && !filter && !search}
                  onDragStart={() => setDrag(x.id)}
                  onDragEnd={() => setDrag('')}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (editing && drag)
                      move(
                        items.findIndex((y) => y.id === drag),
                        items.indexOf(x)
                      );
                  }}
                >
                  <td>
                    <button type="button" aria-pressed={item === x}>
                      <Photo url={x.image} />
                      <span>
                        {x.title || 'Sin título'}
                        <small>{links.some(link => link.addonId === x.id) ? 'Global' : x.exclusive ? 'Exclusivo' : 'Local'} · Orden {items.indexOf(x) + 1}</small>
                      </span>
                    </button>
                  </td>
                  <td>{price(x)}</td>
                  <td>
                    <span className="pk-pill" data-visible={x.enabled && !x.globalInactive}>
                      {x.enabled && !x.globalInactive ? 'Visible' : 'Oculto'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="py-3">No hay adicionales para mostrar.</p>}
          <div className="pk-row">
            <small>
              {items.length} de {MAX_PACKAGE_ADDONS} adicionales configurados
            </small>
            <small>Moneda: {currency}</small>
          </div>
          {editing && (
            <button type="button" className="pk-primary" disabled={room <= 0 || reading} onClick={() => add([createEmptyAddon()])}>
              <Plus size={16} />
              Agregar adicional
            </button>
          )}
          <p className="pk-note">
            <Info />
            Los adicionales nuevos son exclusivos de esta excursión por defecto. La comisión del hotel incluye el importe neto.
          </p>
        </Box>
        {!editing && (
          <Box title="Organización" hint="Administrá el catálogo desde el modo edición.">
            <div className="pk-metrics">
              <div>
                <Copy />
                Importar desde otra excursión<small>Reutilizá adicionales existentes.</small>
              </div>
              <div>
                <Plus />
                Agregar adicional<small>Hasta 20 por excursión.</small>
              </div>
              <div>
                <Layers />
                Reordenar<small>Definí el orden de visualización.</small>
              </div>
            </div>
          </Box>
        )}
      </div>
      {compact ? (
        <Dialog open={open && !!item} onOpenChange={setOpen}>
          <DialogContent className="pk pk-drawer" aria-describedby={undefined}>
            <DialogTitle className="sr-only">Detalle del adicional</DialogTitle>
            {inspector}
          </DialogContent>
        </Dialog>
      ) : (
        inspector
      )}
    </div>
  );
}
