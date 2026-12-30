import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { ComboboxInput } from '../Dropdown';
import { targetKey, targetLabel, type GenreTarget } from '../../../shared/genreReview';

export interface GenreTaxonomy {
  genres: string[];
  styles: Array<{ id: number; genre: string; name: string }>;
}

// What the list shows: a genre alone, or "Disco · Electronic" (16 style names
// exist under two genres, so every style names its genre).
const optionText = (target: GenreTarget) => target.style ? `${target.style} · ${target.genre}` : target.genre;

/**
 * Picks one or more of Norsona's genres and styles. Type to filter the list
 * (the same input + datalist as Manual merge); an exact pick becomes a chip.
 */
export const StylePicker: React.FC<{
  taxonomy: GenreTaxonomy | null;
  value: GenreTarget[];
  onChange: (targets: GenreTarget[]) => void;
  onFocus?: () => void;
  disabled?: boolean;
  label: string;
}> = ({ taxonomy, value, onChange, onFocus, disabled, label }) => {
  const [text, setText] = useState('');

  const options = useMemo(() => {
    if (!taxonomy) return [];
    const targets: GenreTarget[] = [
      ...taxonomy.genres.map(genre => ({ genre, styleId: null, style: null })),
      ...taxonomy.styles.map(s => ({ genre: s.genre, styleId: s.id, style: s.name })),
    ];
    return targets.map(target => ({ target, text: optionText(target) }));
  }, [taxonomy]);
  const optionTexts = useMemo(() => options.map(o => o.text), [options]);
  const byText = useMemo(() => new Map(options.map(o => [o.text.toLowerCase(), o.target])), [options]);

  const add = (raw: string) => {
    const target = byText.get(raw.trim().toLowerCase());
    if (!target) return false;
    if (!value.some(t => targetKey(t) === targetKey(target))) onChange([...value, target]);
    setText('');
    return true;
  };

  const invalid = text.trim() !== '' && !byText.has(text.trim().toLowerCase())
    && !options.some(o => o.text.toLowerCase().includes(text.trim().toLowerCase()));

  return (
    <div className="genre-picker" onClick={event => event.stopPropagation()}>
      {value.length > 0 && (
        <ul className="genre-picker__chips" aria-label="Chosen">
          {value.map(target => (
            <li key={targetKey(target)} className="entity-review-tag genre-picker__chip">
              {targetLabel(target)}
              <button
                type="button"
                className="genre-picker__remove"
                onClick={() => onChange(value.filter(t => targetKey(t) !== targetKey(target)))}
                disabled={disabled}
                aria-label={`Remove ${targetLabel(target)}`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ComboboxInput
        inputClassName="entity-review-input"
        value={text}
        // Typed text waits for Enter, so "Pop" doesn't stop "Pop Rock"; a pick from the list adds at once.
        onChange={setText}
        onPick={picked => { if (!add(picked)) setText(picked); }}
        suggestions={optionTexts}
        onKeyDown={event => {
          if (event.key === 'Enter' && text.trim()) {
            // Enter picks the only match, or an exact one.
            const q = text.trim().toLowerCase();
            const matches = options.filter(o => o.text.toLowerCase().includes(q));
            if (add(text) || (matches.length === 1 && add(matches[0].text))) event.preventDefault();
            event.stopPropagation();
          }
        }}
        onFocus={onFocus}
        placeholder={taxonomy ? (value.length ? 'Add another…' : 'Search genres and styles…') : 'Loading genres…'}
        aria-label={label}
        aria-invalid={invalid}
        disabled={disabled || !taxonomy}
      />
      {invalid && <span className="genre-picker__hint">No genre or style by that name</span>}
    </div>
  );
};
