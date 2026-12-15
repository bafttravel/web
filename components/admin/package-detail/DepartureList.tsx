'use client';

import { useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  MapPin,
  MessageSquareText,
  Pencil,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Salida } from '@/types';
import { adminDateLabel, dateOnly, dateOnlyKey } from '@/lib/admin/dates';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import './departures.css';
import AdminDatePicker from '../AdminDatePicker';

const weekdays = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const currencies = ['ARS', 'USD', 'EUR'];
const defaults = { period: 'future', month: '', start: '', end: '', query: '', currency: '', days: [] as number[] };
const number = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
const monthLabel = (key: string) =>
  dateOnly(key + '-01')?.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' }) || key;
const money = (row: Salida) => `${row.moneda} ${number.format(row.precio)}`;
const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const count = (n: number) => `${n} ${n === 1 ? 'salida' : 'salidas'}`;
type Action = 'edit' | 'price' | 'city' | 'delete';
type Panel = { action: Action; targets: Salida[] };

const titles = {
  edit: 'Editar salida',
  price: 'Cambiar tarifa',
  city: 'Cambiar ciudad de salida',
  delete: 'Eliminar salidas',
};
const operations = {
  fixed: 'Establecer precio',
  increase: 'Aumentar un porcentaje',
  decrease: 'Reducir un porcentaje',
  add: 'Sumar un importe',
  subtract: 'Restar un importe',
};

function DepartureEditor({
  targets,
  action,
  rows,
  today,
  apply,
  close,
}: Panel & {
  rows: Salida[];
  today: string;
  apply: (updated: Salida[]) => void;
  close: () => void;
}) {
  const first = targets[0];
  const [draft, setDraft] = useState({ ...first, fechaVuelta: first.fechaVuelta || first.fecha });
  const [city, setCity] = useState('');
  const mixed = new Set(targets.map((s) => s.moneda)).size > 1;
  const [operation, setOperation] = useState<keyof typeof operations>(mixed ? 'increase' : 'fixed');
  const [amount, setAmount] = useState(action === 'edit' ? String(first.precio) : '');
  const value = Number(amount.replace(',', '.'));
  const percent = operation === 'increase' || operation === 'decrease';
  const price = action === 'price';
  const editing = action === 'edit';
  const deleting = action === 'delete';
  function calculate(current: number) {
    const cents = Math.round(current * 100);
    const adjustment = Math.round(value * 100);
    switch (operation) {
      case 'increase':
        return (cents + Math.round((cents * adjustment) / 10000)) / 100;
      case 'decrease':
        return (cents - Math.round((cents * adjustment) / 10000)) / 100;
      case 'add':
        return (cents + adjustment) / 100;
      case 'subtract':
        return (cents - adjustment) / 100;
      case 'fixed':
        return adjustment / 100;
    }
  }
  const updated = targets.map((row) => {
    if (editing)
      return {
        ...draft,
        precio: value,
        ciudadSalida: draft.ciudadSalida?.trim() || '',
        observaciones: draft.observaciones?.trim() || '',
      };
    if (price) return { ...row, precio: calculate(row.precio) };
    if (action === 'city') return { ...row, ciudadSalida: city.trim() };
    return row;
  });
  function validate() {
    if (targets.some((row) => row.fecha < today)) return 'Las salidas pasadas son de solo lectura.';
    if (editing) {
      if (!dateOnly(draft.fecha) || draft.fecha < today) return 'Elegí una fecha de ida desde hoy.';
      if (!dateOnly(draft.fechaVuelta) || draft.fechaVuelta < draft.fecha)
        return 'La vuelta no puede ser anterior a la ida.';
      if (rows.some((row) => row.id !== first.id && row.fecha === draft.fecha))
        return 'Ya existe una salida para esa fecha.';
    }
    if (action === 'city' && !city.trim()) return 'Ingresá la ciudad de salida.';
    if (price || editing) {
      if (!/^\d+([.,]\d{1,2})?$/.test(amount) || value <= 0)
        return 'Ingresá un valor positivo con hasta dos decimales, sin separador de miles.';
      if (mixed && !percent) return 'Filtrá una sola moneda para ajustar un importe.';
      if (updated.some((row) => row.precio <= 0 || !Number.isSafeInteger(Math.round(row.precio * 100))))
        return 'Todas las tarifas deben ser positivas y válidas.';
    }
    return '';
  }
  const error = validate();
  const amountField = (
    <label>
      {percent ? 'Porcentaje (%)' : `Importe (${editing ? draft.moneda : first.moneda})`}
      <input
        inputMode="decimal"
        placeholder={percent ? 'Ej. 10' : 'Ej. 125000'}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="dep-drawer"
        onPointerDownOutside={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
      >
        <div>
          <DialogTitle>{deleting && targets.length === 1 ? 'Eliminar salida' : titles[action]}</DialogTitle>
          <DialogDescription>
            {count(targets.length)} · {adminDateLabel(first.fecha)}
            {targets.length > 1 && ` – ${adminDateLabel(targets[targets.length - 1].fecha)}`}
          </DialogDescription>
        </div>
        <div className="dep-fields">
          {editing && (
            <>
              <div className="dep-pair">
                <label>
                  Ida
                  <AdminDatePicker
                    aria-label="Ida"
                    min={today}
                    value={draft.fecha}
                    onValueChange={(fecha) => {
                      setDraft({
                        ...draft,
                        fecha,
                        fechaVuelta:
                          draft.fechaVuelta === draft.fecha || draft.fechaVuelta < fecha ? fecha : draft.fechaVuelta,
                      });
                    }}
                  />
                </label>
                <label>
                  Vuelta
                  <AdminDatePicker
                    aria-label="Vuelta"
                    min={draft.fecha}
                    value={draft.fechaVuelta}
                    onValueChange={(fechaVuelta) => setDraft({ ...draft, fechaVuelta })}
                  />
                </label>
              </div>
              <div className="dep-pair">
                {amountField}
                <label>
                  Moneda
                  <select
                    value={draft.moneda}
                    onChange={(e) => setDraft({ ...draft, moneda: e.target.value as Salida['moneda'] })}
                  >
                    {currencies.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Ciudad de salida
                <input
                  value={draft.ciudadSalida || ''}
                  onChange={(e) => setDraft({ ...draft, ciudadSalida: e.target.value })}
                />
              </label>
              <label>
                Observaciones
                <textarea
                  rows={4}
                  value={draft.observaciones || ''}
                  onChange={(e) => setDraft({ ...draft, observaciones: e.target.value })}
                />
              </label>
            </>
          )}
          {action === 'city' && (
            <label>
              Ciudad de salida
              <input value={city} onChange={(e) => setCity(e.target.value)} />
            </label>
          )}
          {price && (
            <>
              {mixed && (
                <p>Seleccionaste varias monedas. Podés ajustar por porcentaje o filtrar una moneda para aplicar importes.</p>
              )}
              <label>
                Tipo de cambio de tarifa
                <select
                  value={operation}
                  onChange={(e) => {
                    setOperation(e.target.value as keyof typeof operations);
                    setAmount('');
                  }}
                >
                  {Object.entries(operations).map(([key, label]) => (
                    <option key={key} value={key} disabled={mixed && !['increase', 'decrease'].includes(key)}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {amountField}
            </>
          )}
          {deleting && (
            <p>Se quitarán del borrador las siguientes fechas. Podés recuperarlas antes de guardar el paquete.</p>
          )}
          {error && (amount || editing || city) && <p role="alert">{error}</p>}
          <div className="dep-preview">
            <strong>{deleting ? 'Fechas a eliminar' : 'Vista previa'}</strong>
            {targets.map((row, i) => (
              <div key={row.id}>
                <span>{adminDateLabel(row.fecha)}</span>
                <span>
                  {action === 'city' ? row.ciudadSalida || 'Sin ciudad' : money(row)}
                  {!deleting && !error && <b> → {action === 'city' ? updated[i].ciudadSalida : money(updated[i])}</b>}
                </span>
              </div>
            ))}
          </div>
        </div>
        <footer>
          <p>Los cambios se publican al guardar el paquete.</p>
          <div>
            <button type="button" onClick={close}>
              Cancelar
            </button>
            <button type="button" data-danger={deleting} disabled={!!error} onClick={() => apply(updated)}>
              {deleting ? `Eliminar ${count(targets.length)}` : 'Aplicar al borrador'}
            </button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

export function useDepartureList(initial: Salida[]) {
  const [original] = useState(() => new Map(initial.map((row) => [row.id, row])));
  const [history, setHistory] = useState<Salida[][]>([]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [filters, setFilters] = useState(defaults);
  function filter(patch: Partial<typeof defaults>) {
    setFilters((prev) => ({ ...prev, ...patch }));
    setSelected([]);
    setCollapsed([]);
  }
  function showMonth(month: string) {
    filter({ ...defaults, period: 'month', month });
  }
  function showRange(start: string, end: string) {
    filter({ ...defaults, period: 'range', start, end });
  }
  function reset() {
    filter(defaults);
    setHistory([]);
    setPanel(null);
  }
  return {
    original,
    history,
    setHistory,
    panel,
    setPanel,
    selected,
    setSelected,
    collapsed,
    setCollapsed,
    filters,
    filter,
    showRange,
    showMonth,
    reset,
  };
}

function ranges(rows: Salida[]) {
  const rates = new Map<string, number[]>();
  for (const row of rows) {
    const prices = rates.get(row.moneda) || [];
    prices.push(row.precio);
    rates.set(row.moneda, prices);
  }
  return Array.from(rates, ([currency, prices]) => {
    const min = Math.min(...prices),
      max = Math.max(...prices);
    return (
      <span key={currency}>
        {currency} · {number.format(min)}
        {min !== max && ` – ${number.format(max)}`}
      </span>
    );
  });
}

export function DepartureList({
  rows,
  state,
  today,
  change,
  undo,
  moveCalendar,
  readOnly,
}: {
  rows: Salida[];
  state: ReturnType<typeof useDepartureList>;
  today: string;
  change: (rows: Salida[]) => void;
  undo: () => void;
  moveCalendar: (value: string) => void;
  readOnly: boolean;
}) {
  const { original, history, filters: f, filter, selected, setSelected, panel, setPanel, collapsed, setCollapsed } = state;
  const sorted = [...rows].sort((a, b) => a.fecha.localeCompare(b.fecha));
  const future = sorted.filter((row) => row.fecha >= today);
  const currentMonth = today.slice(0, 7);
  const next = dateOnly(currentMonth + '-01')!;
  next.setMonth(next.getMonth() + 1);
  const nextMonth = dateOnlyKey(next).slice(0, 7);
  const months = Array.from(new Set([currentMonth, nextMonth, ...sorted.map((row) => row.fecha.slice(0, 7))])).sort();
  const ids = new Set(rows.map((row) => row.id));
  const removed = new Map<string, Salida>();
  for (const snapshot of history) {
    for (const row of snapshot) if (!ids.has(row.id)) removed.set(row.id, row);
  }
  const grouped = new Map<string, Salida[]>();
  const query = normalize(f.query);
  const visible = sorted.filter((row) => {
    if ((f.period === 'future' && row.fecha < today) || (f.period === 'past' && row.fecha >= today)) return false;
    if ((f.period === 'today' && row.fecha !== today) || (f.period === 'month' && !row.fecha.startsWith(f.month)))
      return false;
    if (f.period === 'range' && ((f.start && row.fecha < f.start) || (f.end && row.fecha > f.end))) return false;
    if (f.currency && row.moneda !== f.currency) return false;
    if (f.days.length && !f.days.includes(dateOnly(row.fecha)?.getDay() ?? -1)) return false;
    if (
      query &&
      !normalize(
        `${row.fecha} ${adminDateLabel(row.fecha)} ${row.ciudadSalida} ${row.observaciones || ''} ${row.precio} ${money(row)}`,
      ).includes(query)
    )
      return false;
    const key = row.fecha.slice(0, 7);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(row);
    return true;
  });
  const eligible = visible.filter((row) => row.fecha >= today);
  const checked = new Set(selected);
  const targets = eligible.filter((row) => checked.has(row.id));
  function selection(items: Salida[], label: string) {
    if (readOnly || !items.length) return null;
    const all = items.every((row) => checked.has(row.id));
    return (
      <input
        type="checkbox"
        aria-label={label}
        checked={all}
        ref={(node) => {
          if (node) node.indeterminate = !all && items.some((row) => checked.has(row.id));
        }}
        onChange={() => {
          const next = new Set(selected);
          for (const row of items) {
            if (all) next.delete(row.id);
            else next.add(row.id);
          }
          if (!all) moveCalendar(items[0].fecha);
          setSelected([...next]);
        }}
      />
    );
  }
  function chooseMonth(month: string) {
    filter({ period: 'month', month });
    moveCalendar(month);
  }
  function apply(updated: Salida[]) {
    if (!panel || readOnly) return;
    const replacements = new Map(updated.map((row) => [row.id, row]));
    const affected = new Set(panel.targets.map((row) => row.id));
    change(
      rows.filter((row) => panel.action !== 'delete' || !affected.has(row.id)).map((row) => replacements.get(row.id) ?? row),
    );
    if (panel.action === 'delete') setSelected(selected.filter((id) => !affected.has(id)));
    setPanel(null);
    toast.success('Borrador actualizado. Guardá el paquete para confirmar.', { id: 'departures-draft' });
  }
  const extra = f.days.length + Number(!!f.currency);
  return (
    <section
      className="pk-box pk-wide departures"
      id="configured-departures"
      aria-label="Salidas configuradas"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}
    >
      <header>
        <span>
          <CalendarDays size={21} />
        </span>
        <div>
          <h2>Salidas configuradas</h2>
          <p>
            {count(rows.length)} · {future.length} por venir
          </p>
        </div>
        {!readOnly && history.length > 0 && (
          <button
            type="button"
            className="dep-outline"
            onClick={() => {
              undo();
              setSelected([]);
            }}
          >
            <Undo2 size={16} />
            Deshacer
          </button>
        )}
      </header>
      {!readOnly && removed.size > 0 && (
        <details className="dep-removed">
          <summary>{count(removed.size)} {removed.size === 1 ? 'pendiente' : 'pendientes'} de eliminación</summary>
          {Array.from(removed.values(), (row) => (
            <div key={row.id}>
              {adminDateLabel(row.fecha)} · {money(row)}
              <button
                type="button"
                disabled={rows.some((item) => item.fecha === row.fecha)}
                onClick={() => {
                  const snapshot = history.findLast(items => items.includes(row));
                  const restored = [...rows];
                  restored.splice(snapshot?.indexOf(row) ?? rows.length, 0, row);
                  change(restored);
                }}
              >
                Recuperar
              </button>
            </div>
          ))}
        </details>
      )}
      {rows.length === 0 ? (
        <div className="dep-empty">
          Todavía no hay salidas.{' '}
          {readOnly ? 'Activá «Editar paquete» para empezar.' : 'Elegí una fecha y un precio en el calendario de arriba.'}
        </div>
      ) : (
        <>
          <div className="dep-summary">
            <div>
              <small>Próxima salida</small>
              <strong>{future.length ? adminDateLabel(future[0].fecha) : 'Sin programar'}</strong>
            </div>
            <div>
              <small>Tarifas por persona · próximas salidas</small>
              <div>{future.length ? ranges(future) : '—'}</div>
            </div>
          </div>
          <div className="dep-toolbar">
            <label className="dep-search">
              <Search size={17} />
              <input
                type="search"
                placeholder="Fecha, ciudad, precio o nota"
                aria-label="Buscar salidas"
                value={f.query}
                onChange={(e) => filter({ query: e.target.value })}
              />
            </label>
            <select
              aria-label="Mes y año"
              value={f.period === 'month' ? f.month : ''}
              onChange={(e) => (e.target.value ? chooseMonth(e.target.value) : filter({ period: 'future' }))}
            >
              <option value="">Mes y año</option>
              {months.map((key) => (
                <option key={key} value={key}>
                  {monthLabel(key)}
                </option>
              ))}
            </select>
            <details className="dep-more" onKeyDown={event=>{
              if(event.key==='Escape'){
                event.currentTarget.open=false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }} onBlur={event=>{
              if(event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open=false;
            }}>
              <summary>
                <SlidersHorizontal size={16} />
                Filtros{extra ? ` (${extra})` : ''}
              </summary>
              <div>
                <label>
                  Moneda
                  <select value={f.currency} onChange={(e) => filter({ currency: e.target.value })}>
                    <option value="">Todas</option>
                    {currencies.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <span>Días de la semana</span>
                <div className="dep-pills">
                  {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                    <button
                      type="button"
                      key={d}
                      aria-label={weekdays[d]}
                      aria-pressed={f.days.includes(d)}
                      onClick={() => filter({ days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d] })}
                    >
                      {weekdays[d].slice(0, 2)}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="dep-outline"
                  onClick={(e) => (e.currentTarget.closest('details')!.open = false)}
                >
                  Ver {count(visible.length)}
                </button>
              </div>
            </details>
          </div>
          <div className="dep-pills">
            {Object.entries({
              future: 'Próximas',
              today: 'Hoy',
              current: 'Este mes',
              next: 'Próximo mes',
              range: 'Personalizado',
              past: 'Anteriores',
            }).map(([key, label]) => {
              const month = key === 'current' ? currentMonth : key === 'next' ? nextMonth : '';
              return (
                <button
                  type="button"
                  key={key}
                  aria-pressed={month ? f.period === 'month' && f.month === month : f.period === key}
                  onClick={() => {
                    if (month) chooseMonth(month);
                    else {
                      filter({ period: key });
                      if (key === 'today') moveCalendar(today);
                    }
                  }}
                >
                  {label}
                </button>
              );
            })}
            {(extra > 0 || f.query || f.period !== 'future') && (
              <button type="button" onClick={() => filter(defaults)}>
                Limpiar filtros
              </button>
            )}
          </div>
          {f.period === 'range' && (
            <div className="dep-range">
              {(['start', 'end'] as const).map((key) => (
                <label key={key}>
                  {key === 'start' ? 'Salida desde' : 'Salida hasta'}
                  <AdminDatePicker
                    aria-label={key === 'start' ? 'Salida desde' : 'Salida hasta'}
                    value={f[key]}
                    onValueChange={(value) => {
                      filter({ [key]: value });
                      if (value) moveCalendar(value);
                    }}
                  />
                </label>
              ))}
            </div>
          )}
          <div className="dep-count">
            <label>
              {selection(eligible, 'Seleccionar todas las salidas filtradas')}
              {!readOnly && eligible.length > 0 ? `Seleccionar ${count(eligible.length)}` : count(visible.length)}
            </label>
            {visible.length > eligible.length && <small>Fechas pasadas · Solo lectura</small>}
            {grouped.size > 1 && (
              <button type="button" onClick={() => setCollapsed(collapsed.length ? [] : [...grouped.keys()])}>
                {collapsed.length ? 'Expandir meses' : 'Contraer meses'}
              </button>
            )}
          </div>
          {!visible.length && (
            <div className="dep-empty">
              {f.period === 'range' && f.end && f.start > f.end
                ? 'La fecha final debe ser igual o posterior al inicio.'
                : 'No hay salidas con estos filtros.'}
              <button type="button" onClick={() => filter({ ...defaults, period: future.length ? 'future' : 'past' })}>
                Ver {future.length ? 'próximas' : 'anteriores'}
              </button>
            </div>
          )}
          {Array.from(grouped, ([key, items]) => {
            const folded = collapsed.includes(key);
            return (
              <div className="dep-group" key={key}>
                <div className="dep-month">
                  {selection(
                    items.filter((row) => row.fecha >= today),
                    `Seleccionar ${monthLabel(key)}`,
                  )}
                  <button
                    type="button"
                    aria-expanded={!folded}
                    onClick={() => setCollapsed(folded ? collapsed.filter((x) => x !== key) : [...collapsed, key])}
                  >
                    {monthLabel(key).replace(/^./,c=>c.toUpperCase())} <span>{count(items.length)}</span>
                    <ChevronDown size={18} />
                  </button>
                  <button type="button" aria-label="Volver a los filtros" title="Volver a los filtros"
                    onClick={()=>document.getElementById('configured-departures')?.scrollIntoView({block:'start'})}>
                    <SlidersHorizontal size={16}/>
                  </button>
                </div>
                {!folded &&
                  items.map((row) => {
                    const past = row.fecha < today;
                    const before = original.get(row.id);
                    const day = dateOnly(row.fecha);
                    const label = adminDateLabel(row.fecha);
                    const note = row.observaciones;
                    return (
                      <div key={row.id} className="dep-item" data-selected={checked.has(row.id)} data-past={past}>
                        <div className="dep-date">
                          {!past && selection([row], `Seleccionar salida ${label}`)}
                          <b>{row.fecha.slice(-2)}</b>
                          <div>
                            {day ? weekdays[day.getDay()] : label}
                            <small>
                              {past
                                ? 'Pasada'
                                : row.fecha === today
                                  ? 'Hoy'
                                  : row === future[0]
                                    ? 'Próxima salida'
                                    : 'Programada'}
                              {row.fechaVuelta &&
                                row.fechaVuelta !== row.fecha &&
                                ` · Vuelve ${adminDateLabel(row.fechaVuelta)}`}
                            </small>
                          </div>
                        </div>
                        <div className="dep-city">
                          <MapPin size={15} />
                          {row.ciudadSalida || 'Sin ciudad'}
                          {note && (
                            <details>
                              <summary aria-label={`Observaciones ${label}`}>
                                <MessageSquareText size={17} />
                              </summary>
                              <p>{note}</p>
                            </details>
                          )}
                        </div>
                        <div className="dep-price">
                          {money(row)}
                          {!before ? (
                            <small>Nueva</small>
                          ) : before !== row && JSON.stringify(before) !== JSON.stringify(row) ? (
                            <small>Modificada</small>
                          ) : null}
                        </div>
                        {!past && !readOnly && (
                          <div className="dep-actions">
                            <button
                              type="button"
                              aria-label={`Editar salida ${label}`}
                              onClick={() => setPanel({ action: 'edit', targets: [row] })}
                            >
                              <Pencil size={16} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Eliminar salida ${label}`}
                              onClick={() => setPanel({ action: 'delete', targets: [row] })}
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            );
          })}
          {targets.length > 0 && !readOnly && (
            <div className="dep-bulk">
              <button type="button" aria-label="Quitar selección" onClick={() => setSelected([])}>
                <X size={17} />
              </button>
              <strong>
                {targets.length} seleccionada{targets.length === 1 ? '' : 's'}
              </strong>
              <button type="button" onClick={() => setPanel({ action: 'price', targets })}>
                Cambiar tarifa
              </button>
              <button type="button" onClick={() => setPanel({ action: 'city', targets })}>
                Ciudad
              </button>
              <button
                type="button"
                aria-label="Eliminar seleccionadas"
                onClick={() => setPanel({ action: 'delete', targets })}
              >
                <Trash2 size={17} />
              </button>
            </div>
          )}
        </>
      )}
      {panel && !readOnly && (
        <DepartureEditor {...panel} rows={rows} today={today} close={() => setPanel(null)} apply={apply} />
      )}
    </section>
  );
}
