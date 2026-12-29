'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEventHandler, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export type CatalogOption = {
  value: string;
  label: string;
  detail?: string;
  keywords?: string;
};

type Props = {
  id?: string;
  label: string;
  options: readonly CatalogOption[];
  value: string;
  onValueChange: (value: string) => void;
  selectedValues?: readonly string[];
  placeholder?: string;
  valueLabel?: string;
  className?: string;
  required?: boolean;
  disabled?: boolean;
  onInvalid?: FormEventHandler<HTMLInputElement>;
};

export const normalizeCatalogSearch = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

export default function AdminCatalogSelect({ id, label, options, value, onValueChange, selectedValues, placeholder = 'Escribí para buscar…', valueLabel, className, required, disabled, onInvalid }: Props) {
  const generatedId = useId();
  const listId = `${generatedId}-catalog`;
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(-1);
  const expanded = open && !disabled;
  const selected = options.find((option) => option.value === value);
  const isSelected = (option: CatalogOption) => selectedValues ? selectedValues.includes(option.value) : option.value === value;
  const searchable = useMemo(() => options.map((option) => ({
    option, title: normalizeCatalogSearch(option.label),
    text: normalizeCatalogSearch(`${option.label} ${option.detail ?? ''} ${option.keywords ?? ''}`),
  })), [options]);
  const filtered = useMemo(() => {
    const text = normalizeCatalogSearch(query);
    if (!text) return options;
    const terms = text.split(' ');
    const rank = (title: string) => title === text ? 3 : title.startsWith(text) ? 2 : title.includes(text) ? 1 : 0;
    return searchable.filter((item) => terms.every((word) => item.text.includes(word)))
      .sort((a, b) => rank(b.title) - rank(a.title))
      .map(({ option }) => option);
  }, [options, query, searchable]);
  const highlighted = Math.min(cursor, filtered.length - 1);

  useEffect(() => {
    input.current?.setCustomValidity(required && !value ? 'Seleccioná una opción de la lista.' : '');
  }, [required, value]);

  useEffect(() => {
    if (expanded && highlighted >= 0) list.current?.children.item(highlighted)?.scrollIntoView({ block: 'nearest' });
  }, [expanded, highlighted]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setCursor(-1);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    // The editable field is outside the portaled list. Close it before a parent dialog handles Escape.
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.target !== input.current) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [close, expanded]);
  const choose = (option: CatalogOption) => {
    if (selectedValues || option.value !== value) onValueChange(option.value);
    if (selectedValues && option.value) {
      setQuery('');
      setCursor(-1);
      return;
    }
    close();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Tab') {
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      setCursor(event.key === 'ArrowDown'
        ? Math.min(highlighted + 1, filtered.length - 1)
        : highlighted < 0 ? filtered.length - 1 : Math.max(highlighted - 1, 0));
    } else if (event.key === 'Enter' && expanded) {
      event.preventDefault();
      const option = filtered[Math.max(highlighted, 0)];
      if (option) choose(option);
    }
  };

  return <Popover open={expanded} onOpenChange={(next) => { if (!next) close(); }}>
    <PopoverAnchor asChild>
      <div ref={anchor} className={cn('admin-catalog-select relative min-w-0', className)}>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
        <Input ref={input} id={id ?? generatedId} role="combobox" aria-label={label} aria-expanded={expanded}
          aria-autocomplete="list" aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
          autoComplete="off" disabled={disabled} required={required && !value} aria-required={required}
          placeholder={expanded ? 'Escribí para buscar…' : placeholder}
          value={expanded ? query : selectedValues ? valueLabel : selected?.label ?? valueLabel ?? ''}
          className="truncate"
          style={{ paddingInline: '2.25rem 2rem' }}
          onFocus={(event) => event.currentTarget.select()}
          onClick={() => setOpen(true)}
          onChange={(event) => { setQuery(event.target.value); setCursor(0); setOpen(true); }}
          onKeyDown={onKeyDown} onInvalid={onInvalid} />
        <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
      </div>
    </PopoverAnchor>
    <PopoverContent role="presentation"
      className="pointer-events-auto z-[320] w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)] border-slate-200 p-1.5 shadow-lg"
      onOpenAutoFocus={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => event.preventDefault()}
      onEscapeKeyDown={(event) => { event.preventDefault(); close(); }}
      onInteractOutside={(event) => { if (anchor.current?.contains(event.target as Node)) event.preventDefault(); }}>
      <div ref={list} id={listId} role="listbox" aria-label={label} aria-multiselectable={selectedValues ? true : undefined}
        className="max-h-[min(17rem,calc(var(--radix-popover-content-available-height)-12px))] overflow-y-auto overscroll-contain">
        {filtered.map((option, index) => <div key={option.value} id={`${listId}-${index}`} role="option"
          aria-selected={isSelected(option)}
          className={cn('flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm text-slate-800 hover:bg-slate-100',
            index === highlighted && 'bg-slate-100', isSelected(option) && 'font-medium text-slate-950')}
          onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
          <span className="min-w-0 break-words">{option.label}{option.detail && <small className="block text-xs font-normal text-slate-600">{option.detail}</small>}</span>
          {isSelected(option) && <Check aria-hidden="true" className="size-4 shrink-0 text-blue-700" />}
        </div>)}
      </div>
      {!filtered.length && <p role="status" className="px-3 py-2 text-sm text-slate-600">{query.trim() ? 'No hay coincidencias.' : 'No hay opciones disponibles.'}</p>}
    </PopoverContent>
  </Popover>;
}

export function AdminCatalogMultiSelect({ label, options, values, onChange }: {
  label: string; options: readonly CatalogOption[]; values: string[]; onChange: (values: string[]) => void;
}) {
  const selected = options.filter((option) => values.includes(option.value));
  return <div className="mt-1.5 space-y-2">
    <AdminCatalogSelect label={label} value="" options={options.filter((option) => !values.includes(option.value))}
      onValueChange={(value) => onChange([...values, value])} />
    {selected.length > 0 && <ul className="flex flex-wrap gap-2" aria-label={`${label} seleccionados`}>
      {selected.map((option) => <li key={option.value}>
        <button type="button" onClick={() => onChange(values.filter((value) => value !== option.value))}
          aria-label={`Quitar ${option.label}`} className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-slate-100 px-3 text-sm text-slate-800 hover:bg-slate-200">
          {option.label}<X size={14} aria-hidden="true" />
        </button>
      </li>)}
    </ul>}
  </div>;
}
