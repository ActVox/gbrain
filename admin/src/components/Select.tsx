import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Breakable } from './Copy';

// Brand-styled listbox select. The admin ships no native <select>: the browser
// draws its own grey popup, which breaks the ActVox theme (owner rule, 2026-12-01).
export type SelectOption = { value: string; label: string };

export function Select({ id, value, onChange, options, disabled, ariaLabel, placeholder, style, className }: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  style?: CSSProperties;
  className?: string;
}) {
  const auto = useId();
  const buttonId = id ?? `select-${auto}`;
  const listId = `${buttonId}-listbox`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const selectedIndex = options.findIndex(option => option.value === value);
  const current = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    list.current?.focus();
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const show = (index = Math.max(selectedIndex, 0)) => { if (disabled || options.length === 0) return; setActive(index); setOpen(true); };
  const close = () => { setOpen(false); button.current?.focus(); };
  const pick = (index: number) => { const option = options[index]; if (option) { if (option.value !== value) onChange(option.value); } close(); };

  const typeahead = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at > 600 ? '' : typed.current.text) + key.toLowerCase(), at: now };
    const start = open ? active : Math.max(selectedIndex, 0);
    for (let step = 1; step <= options.length; step++) {
      const index = (start + (typed.current.text.length > 1 ? step - 1 : step)) % options.length;
      if (options[index].label.toLowerCase().startsWith(typed.current.text)) return index;
    }
    return -1;
  };

  const onButtonKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      show(event.key === 'ArrowUp' && selectedIndex < 0 ? options.length - 1 : undefined);
    } else if (event.key.length === 1 && /\S/.test(event.key)) {
      const index = typeahead(event.key);
      if (index >= 0 && options[index].value !== value) onChange(options[index].value);
    }
  };

  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const last = options.length - 1;
    const moves: Record<string, () => number> = {
      ArrowDown: () => Math.min(active + 1, last), ArrowUp: () => Math.max(active - 1, 0),
      Home: () => 0, End: () => last, PageDown: () => Math.min(active + 8, last), PageUp: () => Math.max(active - 8, 0),
    };
    if (moves[event.key]) { event.preventDefault(); setActive(moves[event.key]()); return; }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(active); return; }
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    if (event.key === 'Tab') { close(); return; } // Tab then moves on from the button.
    if (event.key.length === 1 && /\S/.test(event.key)) { const index = typeahead(event.key); if (index >= 0) setActive(index); }
  };

  return <div ref={root} className={`gb-select${className ? ` ${className}` : ''}`} style={style}>
    <button ref={button} id={buttonId} type="button" className="gb-select-trigger" disabled={disabled} data-value={value}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} aria-label={ariaLabel}
      onClick={() => (open ? close() : show())} onKeyDown={onButtonKey}>
      <span className={current ? 'gb-select-value' : 'gb-select-value gb-select-placeholder'}><Breakable text={current?.label ?? placeholder ?? 'Choose…'} /></span>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    {open && <div className="gb-select-backdrop" onClick={close} />}
    {open && <ul ref={list} id={listId} role="listbox" tabIndex={-1} className="gb-select-list"
      aria-labelledby={ariaLabel ? undefined : buttonId} aria-label={ariaLabel}
      aria-activedescendant={`${listId}-${active}`} onKeyDown={onListKey}>
      {options.map((option, index) => <li key={`${option.value}-${index}`} id={`${listId}-${index}`} data-index={index} data-value={option.value} role="option"
        aria-selected={option.value === value} className={`gb-select-option${index === active ? ' is-active' : ''}`}
        onPointerMove={() => setActive(index)} onClick={() => pick(index)}>
        <span><Breakable text={option.label} /></span>
        {option.value === value && <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      </li>)}
    </ul>}
  </div>;
}
