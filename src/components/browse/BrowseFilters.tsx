import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Calendar, FunnelX, Globe, Loader2, Mic, Play, Smile, X } from 'lucide-react';
import { ContextMenuPortal } from '../ContextMenu';
import { FacetMenuContent, FilterTip } from '../library/FilterBar';
import type { BrowseNarrowing } from '../../api/browse';
import type { BrowseCountry, BrowseDecade, BrowseDescriptorCount } from '../../../shared/api/v1';
import { descriptorLabel } from '../../../shared/descriptors';
import { countryName } from '../../../shared/places';

type NarrowKey = keyof BrowseNarrowing;
const KEYS: NarrowKey[] = ['decade', 'country', 'vocals', 'mood'];

/**
 * What a genre or style page is narrowed to, kept in the address (?decade=1990&country=GB), so
 * Back from an album returns to the same view and a link can carry it. Changing it replaces the
 * history entry and keeps the page's state (its Back label).
 */
export function useBrowseNarrowing(): [BrowseNarrowing, (next: BrowseNarrowing) => void] {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const decade = params.get('decade');
  const country = params.get('country');
  const vocals = params.get('vocals');
  const mood = params.get('mood');
  const narrowing = useMemo<BrowseNarrowing>(() => {
    const year = decade !== null && /^\d{4}$/.test(decade) ? Number(decade) : undefined;
    return {
      ...(year !== undefined ? { decade: year - (year % 10) } : {}),
      ...(country && /^[A-Za-z]{2}$/.test(country) ? { country: country.toUpperCase() } : {}),
      ...(vocals ? { vocals } : {}),
      ...(mood ? { mood } : {}),
    };
  }, [decade, country, vocals, mood]);
  const setNarrowing = useCallback((next: BrowseNarrowing) => {
    setParams(current => {
      const out = new URLSearchParams(current);
      for (const key of KEYS) {
        const value = next[key];
        if (value === undefined || value === '') out.delete(key);
        else out.set(key, String(value));
      }
      return out;
    }, { replace: true, state: location.state });
  }, [setParams, location.state]);
  return [narrowing, setNarrowing];
}

export const isNarrowed = (narrowing: BrowseNarrowing) => KEYS.some(key => narrowing[key] !== undefined);

const vocalsLabel = (value: string) => (value === 'female' ? 'Female' : value === 'male' ? 'Male' : value);

interface Facet {
  key: NarrowKey;
  label: string;
  icon: React.FC<{ size?: number; strokeWidth?: number }>;
  values: { value: string; count: number }[];
  format: (value: string) => string;
}

/**
 * The genre or style page's filter row: Decade, Country, Vocals and Mood as the library's filter
 * buttons, one choice each (choosing it again clears it). The choices in use show below as chips;
 * Clear all ends the row. A filter with too few choices to narrow is left out, as before: decades
 * and countries need two, vocals and moods one.
 */
export const BrowseFilters: React.FC<{
  name: string;
  decades: BrowseDecade[];
  countries: BrowseCountry[];
  vocals?: BrowseDescriptorCount[];
  moods?: BrowseDescriptorCount[];
  narrowing: BrowseNarrowing;
  onChange: (next: BrowseNarrowing) => void;
}> = ({ name, decades, countries, vocals = [], moods = [], narrowing, onChange }) => {
  const [open, setOpen] = useState<NarrowKey | null>(null);
  const [tip, setTip] = useState<{ key: string; label: string; sub?: string; rect: DOMRect } | null>(null);
  const refs = useRef<Partial<Record<NarrowKey, HTMLButtonElement | null>>>({});

  const facets = useMemo<Facet[]>(() => [
    { key: 'decade' as const, label: 'Decade', icon: Calendar, min: 2, format: (v: string) => `${v}s`,
      values: decades.filter(d => d.trackCount > 0).map(d => ({ value: String(d.decade), count: d.trackCount })) },
    { key: 'country' as const, label: 'Country', icon: Globe, min: 2, format: (v: string) => countryName(v),
      values: countries.map(c => ({ value: c.country, count: c.trackCount })) },
    { key: 'vocals' as const, label: 'Vocals', icon: Mic, min: 1, format: vocalsLabel,
      values: vocals.map(v => ({ value: v.value, count: v.trackCount })) },
    { key: 'mood' as const, label: 'Mood', icon: Smile, min: 1, format: (v: string) => descriptorLabel('mood', v),
      values: moods.map(m => ({ value: m.value, count: m.trackCount })) },
  // A choice in use stays offered even when the genre's counts no longer list it.
  ].filter(f => f.values.length >= f.min || narrowing[f.key] !== undefined), [decades, countries, vocals, moods, narrowing]);

  const chosen = facets.filter(f => narrowing[f.key] !== undefined);
  const pick = (key: NarrowKey, value: string) => {
    const current = narrowing[key] === undefined ? undefined : String(narrowing[key]);
    const next = current === value ? undefined : key === 'decade' ? Number(value) : value;
    onChange({ ...narrowing, [key]: next });
    setOpen(null);
  };

  if (facets.length === 0) return null;

  const showTip = (key: string, label: string, sub: string | undefined, el: HTMLElement) =>
    setTip({ key, label, sub, rect: el.getBoundingClientRect() });
  const hideTip = (key: string) => setTip(t => (t?.key === key ? null : t));

  return (
    <div className="filter-zone browse-filter-zone">
      <div className="filter-rack" role="toolbar" aria-label={`Filter ${name}`}>
        {facets.map(facet => {
          const value = narrowing[facet.key] === undefined ? undefined : String(narrowing[facet.key]);
          const active = value !== undefined;
          const isOpen = open === facet.key;
          const sub = active ? facet.format(value) : undefined;
          return (
            <div key={facet.key} className="relative">
              <button
                ref={el => { refs.current[facet.key] = el; }}
                type="button"
                onClick={() => { setOpen(isOpen ? null : facet.key); setTip(null); }}
                onMouseEnter={e => showTip(facet.key, facet.label, sub, e.currentTarget)}
                onMouseLeave={() => hideTip(facet.key)}
                onFocus={e => showTip(facet.key, facet.label, sub, e.currentTarget)}
                onBlur={() => hideTip(facet.key)}
                className={`filter-icon-btn ${active ? 'filter-icon-btn--active' : ''}`}
                aria-expanded={isOpen}
                aria-haspopup="listbox"
                aria-label={`${facet.label}${sub ? `, ${sub}` : ''}`}
              >
                <facet.icon size={16} strokeWidth={1.75} />
                <span className="filter-icon-btn__label">{facet.label}</span>
                {active && <span key={value} className="filter-icon-btn__pulse" aria-hidden />}
              </button>
              <ContextMenuPortal
                open={isOpen}
                onClose={() => setOpen(null)}
                anchorRef={{ current: refs.current[facet.key] || null }}
                desktopWidth={288}
                desktopHeight={360}
                menuAlign="left"
              >
                {({ isMobile }) => (
                  <FacetMenuContent
                    isMobile={isMobile}
                    facetLabel={facet.label}
                    values={facet.values}
                    selected={value === undefined ? [] : [value]}
                    onToggle={v => pick(facet.key, v)}
                    formatValue={facet.format}
                  />
                )}
              </ContextMenuPortal>
            </div>
          );
        })}

        {chosen.length > 0 && (
          <button type="button" className="filter-clear-btn" onClick={() => onChange({})}>
            <FunnelX size={15} strokeWidth={1.75} aria-hidden />
            <span>Clear all</span>
          </button>
        )}
      </div>

      {chosen.length > 0 && (
        <div className="filter-strip" role="region" aria-label="Active filters">
          <span className="filter-strip__lede">listening with</span>
          {chosen.map((facet, i) => {
            const label = facet.format(String(narrowing[facet.key]));
            return (
              <span key={`${facet.key}-${narrowing[facet.key]}`} className="filter-strip__item" style={{ ['--stagger' as string]: i } as React.CSSProperties}>
                <span>{label}</span>
                <button
                  type="button"
                  onClick={() => onChange({ ...narrowing, [facet.key]: undefined })}
                  className="filter-strip__remove"
                  aria-label={`Remove ${label} filter`}
                >
                  <X size={11} strokeWidth={2.25} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {tip && <FilterTip key={tip.key} label={tip.label} sub={tip.sub} rect={tip.rect} />}
    </div>
  );
};

/**
 * The page's Play button (as an artist page's): "Play Electronic", and "Play current selection"
 * while a filter is in use. The words change in place: the old ones lift away as the new ones rise
 * in, the pill eases to the new width, and a ring blooms once. Without motion, they just change.
 */
export const PlaySelectionButton: React.FC<{ label: string; busy: boolean; onClick: () => void }> = ({ label, busy, onClick }) => {
  const [words, setWords] = useState<{ text: string; id: number; leaving: boolean }[]>([{ text: label, id: 0, leaving: false }]);
  const nextId = useRef(1);
  const measure = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [bloom, setBloom] = useState(0);

  useEffect(() => {
    setWords(current => {
      if (current.some(w => !w.leaving && w.text === label)) return current;
      return [...current.filter(w => !w.leaving).map(w => ({ ...w, leaving: true })), { text: label, id: nextId.current++, leaving: false }];
    });
  }, [label]);
  useEffect(() => {
    if (!words.some(w => w.leaving)) return;
    const timer = window.setTimeout(() => setWords(current => current.filter(w => !w.leaving)), 360);
    return () => window.clearTimeout(timer);
  }, [words]);
  // The bloom marks a change, not the first paint.
  const shownLabel = useRef(label);
  useEffect(() => {
    if (shownLabel.current === label) return;
    shownLabel.current = label;
    setBloom(b => b + 1);
  }, [label]);
  // The pill takes the new words' width (and follows it when the font arrives).
  useLayoutEffect(() => {
    const el = measure.current;
    if (!el) return;
    setWidth(el.offsetWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(el.offsetWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [label]);

  return (
    <button type="button" className="btn btn-play browse-play" onClick={onClick} disabled={busy} aria-label={label}>
      {bloom > 0 && <span key={bloom} className="browse-play__bloom" aria-hidden />}
      {busy
        ? <Loader2 size={16} className="animate-spin shrink-0" aria-hidden="true" />
        : <Play className="h-4 w-4 shrink-0" fill="currentColor" aria-hidden="true" />}
      <span className="browse-play__words" style={width === null ? undefined : { width }} aria-hidden="true">
        <span ref={measure} className="browse-play__measure">{label}</span>
        {words.map(w => (
          <span key={w.id} className="browse-play__word" data-state={w.leaving ? 'leaving' : w.id === 0 ? 'still' : 'entering'}>
            {w.text}
          </span>
        ))}
      </span>
    </button>
  );
};
