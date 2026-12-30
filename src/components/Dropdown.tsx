import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { useCloseOnBack } from '../utils/backLayers';

/**
 * The one dropdown (Settings and anywhere a choice is made from a list): a
 * filled field that opens a list in the menus' glass. Replaces the native
 * <select>, whose open list the system draws and no stylesheet reaches.
 * ARIA's select-only combobox: focus stays on the field, arrows move through
 * the list, Enter or Space chooses, Escape closes, letters jump.
 * `ComboboxInput` is the same list under a text field (type, or pick).
 */

export interface DropdownOption<T extends string = string> {
  value: T;
  label: string;
  /** A second, smaller line. */
  description?: string;
  disabled?: boolean;
}

const POPUP_GAP = 6;
const POPUP_MAX_HEIGHT = 320;
const EDGE = 12;

/** Where the open list goes: under the field, or over it when there's no room below. */
function useAnchoredPopup(anchor: React.RefObject<HTMLElement | null>, open: boolean) {
  const [style, setStyle] = useState<React.CSSProperties>({});
  const place = useCallback(() => {
    const el = anchor.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - POPUP_GAP - EDGE;
    const above = rect.top - POPUP_GAP - EDGE;
    const up = below < Math.min(POPUP_MAX_HEIGHT, 200) && above > below;
    const width = Math.max(rect.width, 160);
    const left = Math.min(Math.max(EDGE, rect.left), Math.max(EDGE, window.innerWidth - width - EDGE));
    setStyle({
      left,
      width,
      maxHeight: Math.max(120, Math.min(POPUP_MAX_HEIGHT, up ? above : below)),
      ...(up ? { bottom: window.innerHeight - rect.top + POPUP_GAP } : { top: rect.bottom + POPUP_GAP }),
    });
  }, [anchor]);
  useLayoutEffect(() => {
    if (!open) return;
    place();
    // The field moves with whatever scrolls around it (the settings pane), and with the window.
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);
  return style;
}

/** Closes when a press lands outside the field and the list. */
function useOutsidePress(open: boolean, refs: Array<React.RefObject<HTMLElement | null>>, onOutside: () => void) {
  useEffect(() => {
    if (!open) return;
    const handle = (event: PointerEvent) => {
      const target = event.target as Node;
      if (refs.some(ref => ref.current?.contains(target))) return;
      onOutside();
    };
    document.addEventListener('pointerdown', handle, true);
    return () => document.removeEventListener('pointerdown', handle, true);
  }, [open, refs, onOutside]);
}

const nextEnabled = <T extends string>(options: DropdownOption<T>[], from: number, step: 1 | -1): number => {
  for (let i = from + step; i >= 0 && i < options.length; i += step) if (!options[i].disabled) return i;
  return from;
};

interface PopupProps<T extends string> {
  id: string;
  options: DropdownOption<T>[];
  selected: string;
  active: number;
  style: React.CSSProperties;
  popupRef: React.RefObject<HTMLUListElement | null>;
  onHover: (index: number) => void;
  onChoose: (index: number) => void;
}

function DropdownPopup<T extends string>({ id, options, selected, active, style, popupRef, onHover, onChoose }: PopupProps<T>) {
  useEffect(() => {
    const el = popupRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active, popupRef]);
  return createPortal(
    <ul ref={popupRef} id={id} role="listbox" className="dropdown-popup" style={style}>
      {options.map((option, index) => {
        const isSelected = option.value === selected;
        return (
          <li
            key={option.value}
            id={`${id}-option-${index}`}
            data-index={index}
            role="option"
            aria-selected={isSelected}
            aria-disabled={option.disabled || undefined}
            className={`dropdown-option${index === active ? ' is-active' : ''}${isSelected ? ' is-selected' : ''}`}
            onPointerMove={() => { if (!option.disabled && index !== active) onHover(index); }}
            // Keep focus on the field while the pointer chooses.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => { if (!option.disabled) onChoose(index); }}
          >
            <span className="dropdown-option__text">
              {option.label}
              {option.description && <span className="dropdown-option__description">{option.description}</span>}
            </span>
            {isSelected && <Check size={16} className="dropdown-option__check" aria-hidden />}
          </li>
        );
      })}
    </ul>,
    document.body,
  );
}

export interface DropdownProps<T extends string> {
  value: T | '';
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  /** Shown while nothing is chosen ('' value), e.g. "Add provider…". */
  placeholder?: string;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  disabled?: boolean;
  /** A save is under way: the field waits. */
  busy?: boolean;
  /** On the wrapper: its width ('w-full' by default) and placement. */
  className?: string;
}

export function Dropdown<T extends string>({
  value, options, onChange, placeholder, id, disabled = false, busy = false, className = 'w-full', ...aria
}: DropdownProps<T>) {
  const fallbackId = useId();
  const triggerId = id ?? `dropdown-${fallbackId}`;
  const listId = `${triggerId}-list`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  useCloseOnBack(open, () => setOpen(false));
  const selectedIndex = options.findIndex(option => option.value === value);
  const [active, setActive] = useState(selectedIndex);
  const typed = useRef({ text: '', at: 0 });
  const style = useAnchoredPopup(triggerRef, open);
  const close = useCallback(() => setOpen(false), []);
  useOutsidePress(open, [triggerRef, popupRef], close);

  const show = (at = selectedIndex >= 0 ? selectedIndex : nextEnabled(options, -1, 1)) => {
    if (disabled || busy || options.length === 0) return;
    setActive(at);
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    setOpen(false);
    triggerRef.current?.focus();
    if (option && !option.disabled && option.value !== value) onChange(option.value);
  };

  /** Letters jump to the next option starting with what was typed in the last half second. */
  const typeAhead = (key: string) => {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at < 500 ? typed.current.text : '') + key.toLowerCase(), at: now };
    const start = open ? active : selectedIndex;
    const order = options.map((_, i) => (start + 1 + i) % options.length);
    const match = order.find(i => !options[i].disabled && options[i].label.toLowerCase().startsWith(typed.current.text));
    if (match === undefined) return;
    if (open) setActive(match);
    else if (options[match].value !== value) onChange(options[match].value);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (disabled || busy) return;
    const key = event.key;
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault();
        show();
      } else if (key.length === 1 && /\S/.test(key)) {
        typeAhead(key);
      }
      return;
    }
    switch (key) {
      case 'ArrowDown': event.preventDefault(); setActive(i => nextEnabled(options, i, 1)); break;
      case 'ArrowUp': event.preventDefault(); setActive(i => nextEnabled(options, i, -1)); break;
      case 'Home': event.preventDefault(); setActive(nextEnabled(options, -1, 1)); break;
      case 'End': event.preventDefault(); setActive(nextEnabled(options, options.length, -1)); break;
      case 'PageDown': event.preventDefault(); setActive(i => Math.min(options.length - 1, i + 8)); break;
      case 'PageUp': event.preventDefault(); setActive(i => Math.max(0, i - 8)); break;
      case 'Enter': case ' ': event.preventDefault(); choose(active); break;
      case 'Escape': event.preventDefault(); event.stopPropagation(); setOpen(false); break;
      case 'Tab': setOpen(false); break;
      default: if (key.length === 1 && /\S/.test(key)) typeAhead(key);
    }
  };

  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;
  return (
    <div className={`dropdown ${className}`}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-option-${active}` : undefined}
        aria-busy={busy || undefined}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        aria-describedby={aria['aria-describedby']}
        disabled={disabled}
        className="dropdown-trigger"
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <span className={`dropdown-trigger__value${selected ? '' : ' dropdown-trigger__placeholder'}`}>{selected?.label ?? placeholder ?? ''}</span>
        <ChevronDown size={16} className="dropdown-trigger__chevron" aria-hidden />
      </button>
      {open && (
        <DropdownPopup id={listId} options={options} selected={value} active={active} style={style} popupRef={popupRef} onHover={setActive} onChoose={choose} />
      )}
    </div>
  );
}

export interface ComboboxInputProps {
  value: string;
  /** Every change: typed, or picked from the list (unless onPick takes picks). */
  onChange: (value: string) => void;
  /** A pick from the list, when it means more than typing it (a chip, a merge). */
  onPick?: (value: string) => void;
  /** What the list offers; typing narrows it. */
  suggestions: string[];
  /** The most it lists at once (a library's artists run to thousands); typing narrows. */
  maxShown?: number;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  /** Called for keys the list didn't use (Enter with nothing highlighted, …). */
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onFocus?: () => void;
  /** The suggestions are on their way: a spinner in the field. */
  busy?: boolean;
  /** On the wrapper: width and placement. */
  className?: string;
  /** The field's own look, where a page keeps its own; the list is always the dropdown's. */
  inputClassName?: string;
}

/** A text field with the dropdown's list under it: type anything, or pick from the list. */
export function ComboboxInput({
  value, onChange, onPick, suggestions, maxShown = 50, id, placeholder, disabled, onKeyDown: onOtherKey, onFocus, busy = false,
  className = 'w-full', inputClassName = 'dropdown-input', ...aria
}: ComboboxInputProps) {
  const fallbackId = useId();
  const inputId = id ?? `combobox-${fallbackId}`;
  const listId = `${inputId}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  useCloseOnBack(open, () => setOpen(false));
  // Typing since the list opened narrows it; opening shows everything.
  const [filter, setFilter] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const style = useAnchoredPopup(inputRef, open);
  const close = useCallback(() => setOpen(false), []);
  useOutsidePress(open, [inputRef, popupRef], close);

  const needle = filter?.trim().toLowerCase() ?? '';
  const shown = useMemo(() => {
    const matches = needle ? suggestions.filter(s => s.toLowerCase().includes(needle)) : suggestions;
    return [...new Set(matches)].slice(0, maxShown).map(s => ({ value: s, label: s }));
  }, [suggestions, needle, maxShown]);
  const visible = open && shown.length > 0;

  const choose = (index: number) => {
    const option = shown[index];
    setOpen(false);
    setFilter(null);
    if (!option) return;
    if (onPick) onPick(option.value);
    else if (option.value !== value) onChange(option.value);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!visible) {
      if (event.key === 'ArrowDown' && suggestions.length) { event.preventDefault(); setOpen(true); setActive(0); return; }
      onOtherKey?.(event);
      return;
    }
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); setActive(i => Math.min(shown.length - 1, i + 1)); return;
      case 'ArrowUp': event.preventDefault(); setActive(i => Math.max(0, i - 1)); return;
      case 'Enter': if (active >= 0) { event.preventDefault(); event.stopPropagation(); choose(active); return; } break;
      case 'Escape': event.preventDefault(); event.stopPropagation(); setOpen(false); return;
      case 'Tab': setOpen(false); break;
    }
    onOtherKey?.(event);
  };

  return (
    <div className={`dropdown ${className}`}>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={visible ? listId : undefined}
        aria-activedescendant={visible && active >= 0 ? `${listId}-option-${active}` : undefined}
        aria-label={aria['aria-label']}
        aria-describedby={aria['aria-describedby']}
        aria-invalid={aria['aria-invalid'] || undefined}
        aria-busy={busy || undefined}
        className={busy ? `${inputClassName} dropdown-input--busy` : inputClassName}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => { onChange(event.target.value); setFilter(event.target.value); setOpen(true); setActive(-1); }}
        onFocus={() => { setFilter(null); setOpen(true); setActive(-1); onFocus?.(); }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {busy && <Loader2 size={16} className="dropdown-input-spinner animate-spin" aria-hidden="true" />}
      {visible && (
        <DropdownPopup id={listId} options={shown} selected={value} active={active} style={style} popupRef={popupRef} onHover={setActive} onChoose={choose} />
      )}
    </div>
  );
}
