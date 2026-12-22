import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Trash2, X } from 'lucide-react';
import {
  ARTIST_QUERY_METADATA_TYPES,
  ALBUM_QUERY_METADATA_TYPES,
  type QueryGroup,
  type QueryMetadataType,
  type QueryCondition,
  createGroupId,
  formatTagList,
  isCompleteCondition,
  isListOperator,
  parseTagList,
  operatorLabel,
  queryDecades,
} from '../../utils/filterState';
import { usePlayerStore } from '../../store/index';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { ComboboxInput, Dropdown } from '../Dropdown';

interface QueryBuilderModalProps {
  view: 'artists' | 'albums';
  isOpen: boolean;
  onClose: () => void;
  onApply: (groups: QueryGroup[]) => void;
  initialGroups: QueryGroup[] | null;
}

const EMPTY_CONDITION: QueryCondition = { metadataType: '', operator: '', value: '' };
const newGroup = (): QueryGroup => ({ id: createGroupId(), conditions: [{ ...EMPTY_CONDITION }] });

/** The library's values for a field, read once per visit (GET /api/filter/values/:view/:field). */
const libraryValues = new Map<string, Promise<string[]>>();

function useLibraryValues(view: 'artists' | 'albums', meta: QueryMetadataType | undefined): { values: string[]; loading: boolean } {
  const key = meta?.libraryValues ? `${view}/${meta.key}` : null;
  const [state, setState] = useState<{ key: string | null; values: string[] }>({ key: null, values: [] });
  useEffect(() => {
    if (!key) return;
    let current = true;
    let request = libraryValues.get(key);
    if (!request) {
      request = fetch(`/api/filter/values/${key}`, { headers: usePlayerStore.getState().getAuthHeader() })
        .then(res => (res.ok ? res.json() : { values: [] }))
        .then((body: { values?: { value: string }[] }) => (body.values ?? []).map(entry => entry.value))
        .catch(() => []);
      libraryValues.set(key, request);
      // A failed read is asked again next time the field is chosen.
      void request.then(values => { if (values.length === 0) libraryValues.delete(key); });
    }
    void request.then(values => { if (current) setState({ key, values }); });
    return () => { current = false; };
  }, [key]);
  return { values: state.key === key ? state.values : [], loading: key !== null && state.key !== key };
}

/**
 * The Artists and Albums advanced query: groups of conditions. Within a group
 * any condition is enough; every group must match. The server runs it
 * (server/routes/filter.routes.ts).
 */
export const QueryBuilderModal: React.FC<QueryBuilderModalProps> = ({ isOpen, ...props }) => {
  if (!isOpen) return null;
  return <QueryBuilderDialog {...props} />;
};

const QueryBuilderDialog: React.FC<Omit<QueryBuilderModalProps, 'isOpen'>> = ({ view, onClose, onApply, initialGroups }) => {
  const [groups, setGroups] = useState<QueryGroup[]>(() =>
    initialGroups && initialGroups.length > 0 ? initialGroups : [newGroup()]);
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLDivElement>(null);
  const focusTarget = useRef<HTMLElement | null>(null);
  // One close for the dialog's life: the focus hook restores focus whenever it changes.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = useCallback(() => closeRef.current(), []);
  useDialogFocus(dialogRef, focusTarget, close);

  const metadataTypes = view === 'artists' ? ARTIST_QUERY_METADATA_TYPES : ALBUM_QUERY_METADATA_TYPES;
  const noun = view === 'artists' ? 'Artists' : 'Albums';

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  // First focus: the first field (its dropdown button).
  useEffect(() => {
    firstFieldRef.current?.querySelector<HTMLElement>('button, input')?.focus();
  }, []);

  const updateCondition = useCallback((groupId: string, index: number, updates: Partial<QueryCondition>) => {
    setGroups(prev => prev.map(group => {
      if (group.id !== groupId) return group;
      return {
        ...group,
        conditions: group.conditions.map((condition, i) => {
          if (i !== index) return condition;
          const next = { ...condition, ...updates };
          if (updates.metadataType !== undefined && updates.metadataType !== condition.metadataType) {
            // A new field starts at its first operator, with no value.
            const meta = metadataTypes.find(m => m.key === updates.metadataType);
            next.operator = meta?.operators[0] ?? '';
            next.value = '';
          } else if (updates.operator !== undefined && isListOperator(updates.operator) !== isListOperator(condition.operator)) {
            // Tags: "contains" text becomes the list's first name, and back.
            next.value = isListOperator(updates.operator)
              ? formatTagList(parseTagList(condition.value))
              : parseTagList(condition.value)[0] ?? '';
          }
          return next;
        }),
      };
    }));
  }, [metadataTypes]);

  const addCondition = (groupId: string) => setGroups(prev => prev.map(group =>
    group.id === groupId ? { ...group, conditions: [...group.conditions, { ...EMPTY_CONDITION }] } : group));

  const removeCondition = (groupId: string, index: number) => setGroups(prev => {
    const next = prev.map(group => group.id === groupId ? { ...group, conditions: group.conditions.filter((_, i) => i !== index) } : group)
      .filter(group => group.conditions.length > 0);
    return next.length > 0 ? next : [newGroup()];
  });

  const removeGroup = (groupId: string) => setGroups(prev => {
    const next = prev.filter(group => group.id !== groupId);
    return next.length > 0 ? next : [newGroup()];
  });

  const complete = useMemo(() => groups
    .map(group => ({ ...group, conditions: group.conditions.filter(c => isCompleteCondition(c, metadataTypes)) }))
    .filter(group => group.conditions.length > 0), [groups, metadataTypes]);
  const startedOver = !(initialGroups && initialGroups.length > 0);

  const apply = () => {
    onApply(complete);
    close();
  };

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-stretch justify-center md:items-center md:p-4" onClick={close}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="query-builder dialog-panel animate-slide-up"
        onClick={e => e.stopPropagation()}
      >
        <div className="query-builder__head">
          <div>
            <h2 id={titleId} className="text-lg font-bold text-[var(--color-text-primary)]">Advanced query</h2>
            <p id={descriptionId} className="text-sm text-[var(--color-text-secondary)] mt-1">
              {noun} that match every group. In a group, one condition is enough.
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="settings-row-more">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="query-builder__body">
          {groups.map((group, groupIndex) => (
            <React.Fragment key={group.id}>
              {groupIndex > 0 && <p className="query-builder__and" aria-hidden="true">and</p>}
              <section className="query-builder__group" aria-label={`Group ${groupIndex + 1}`}>
                {group.conditions.map((condition, index) => (
                  <React.Fragment key={index}>
                    {index > 0 && <p className="query-builder__or" aria-hidden="true">or</p>}
                    <ConditionRow
                      view={view}
                      condition={condition}
                      metadataTypes={metadataTypes}
                      fieldRef={groupIndex === 0 && index === 0 ? firstFieldRef : undefined}
                      onChange={updates => updateCondition(group.id, index, updates)}
                      onRemove={() => removeCondition(group.id, index)}
                      canRemove={group.conditions.length > 1 || groups.length > 1 || condition.metadataType !== ''}
                    />
                  </React.Fragment>
                ))}
                <div className="query-builder__group-actions">
                  <button type="button" onClick={() => addCondition(group.id)} className="query-builder__action">
                    <Plus size={14} aria-hidden="true" />
                    Or another condition
                  </button>
                  {groups.length > 1 && (
                    <button type="button" onClick={() => removeGroup(group.id)} className="query-builder__action" aria-label={`Remove group ${groupIndex + 1}`}>
                      <Trash2 size={14} aria-hidden="true" />
                      Remove group
                    </button>
                  )}
                </div>
              </section>
            </React.Fragment>
          ))}
          <button type="button" onClick={() => setGroups(prev => [...prev, newGroup()])} className="query-builder__action query-builder__add-group">
            <Plus size={14} aria-hidden="true" />
            And another group
          </button>
        </div>

        <div className="query-builder__foot">
          <button type="button" onClick={apply} className="btn btn-primary flex-1 disabled:opacity-50 disabled:cursor-not-allowed" disabled={startedOver && complete.length === 0}>
            {complete.length === 0 && !startedOver ? 'Clear query' : 'Apply'}
          </button>
          <button type="button" onClick={close} className="btn btn-ghost flex-1">Cancel</button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

const ConditionRow: React.FC<{
  view: 'artists' | 'albums';
  condition: QueryCondition;
  metadataTypes: QueryMetadataType[];
  fieldRef?: React.RefObject<HTMLDivElement | null>;
  onChange: (updates: Partial<QueryCondition>) => void;
  onRemove: () => void;
  canRemove: boolean;
}> = ({ view, condition, metadataTypes, fieldRef, onChange, onRemove, canRemove }) => {
  const meta = metadataTypes.find(m => m.key === condition.metadataType);
  const { values, loading } = useLibraryValues(view, meta);

  const fieldOptions = useMemo(() => metadataTypes.map(m => ({ value: m.key, label: m.label })), [metadataTypes]);
  const operatorOptions = useMemo(
    () => (meta?.operators ?? []).map(operator => ({ value: operator, label: operatorLabel(meta, operator) })),
    [meta],
  );
  const choices = useMemo(() => {
    if (!meta) return [];
    if (meta.value === 'decade') return queryDecades();
    if (meta.options) return meta.options;
    const fromLibrary = values.map(value => ({ value, label: meta.formatValue ? meta.formatValue(value) : value }));
    // A value saved in an earlier query stays choosable, even when the library no longer has it.
    if (condition.value && !values.includes(condition.value)) {
      fromLibrary.unshift({ value: condition.value, label: meta.formatValue ? meta.formatValue(condition.value) : condition.value });
    }
    return fromLibrary.sort((a, b) => (meta.key === 'release_country' ? a.label.localeCompare(b.label) : 0));
  }, [meta, values, condition.value]);
  // A decade typed into an older query ("1995") shows as its decade.
  const decadeValue = meta?.value === 'decade' && condition.value ? String(Math.floor(Number(condition.value) / 10) * 10) : condition.value;

  return (
    <div className="query-builder__row" data-valueless={meta?.value === 'none' || undefined}>
      <div ref={fieldRef} className="query-builder__field">
        <Dropdown
          value={condition.metadataType}
          options={fieldOptions}
          onChange={metadataType => onChange({ metadataType })}
          placeholder="Choose a field"
          aria-label="Field"
        />
      </div>
      <Dropdown
        className="query-builder__operator"
        value={condition.operator}
        options={operatorOptions}
        onChange={operator => onChange({ operator })}
        placeholder="…"
        aria-label="Operator"
        disabled={!meta}
      />
      {meta?.value !== 'none' && (
        <div className="query-builder__value">
          {!meta || meta.value === 'text' || meta.value === 'number' ? (
            <input
              type="text"
              inputMode={meta?.value === 'number' ? 'numeric' : undefined}
              value={condition.value}
              onChange={e => onChange({ value: meta?.value === 'number' ? e.target.value.replace(/[^0-9]/g, '') : e.target.value })}
              disabled={!meta}
              placeholder={meta?.value === 'number' ? 'Number' : 'Value'}
              className="dropdown-input"
              aria-label="Value"
            />
          ) : meta.value === 'tags' && isListOperator(condition.operator) ? (
            <TagListValue value={condition.value} onChange={value => onChange({ value })} suggestions={values} busy={loading} />
          ) : meta.value === 'suggest' || meta.value === 'tags' ? (
            <ComboboxInput
              value={condition.value}
              onChange={value => onChange({ value })}
              suggestions={values}
              maxShown={50}
              busy={loading}
              placeholder={`Any ${meta.label.toLowerCase()}`}
              aria-label="Value"
            />
          ) : (
            <Dropdown
              value={decadeValue}
              options={choices}
              onChange={value => onChange({ value })}
              placeholder="Choose"
              busy={loading && choices.length === 0}
              aria-label="Value"
            />
          )}
        </div>
      )}
      {canRemove && (
        <button type="button" onClick={onRemove} className="settings-row-more query-builder__remove" aria-label="Remove condition">
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

/** Tags for "any of" / "not any of": chips, and a field to pick or type more (Enter adds, Backspace on an empty field takes the last back). */
const TagListValue: React.FC<{
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
  busy: boolean;
}> = ({ value, onChange, suggestions, busy }) => {
  const tags = parseTagList(value);
  const [draft, setDraft] = useState('');
  const chosen = new Set(tags.map(tag => tag.toLowerCase()));
  const offered = suggestions.filter(tag => !chosen.has(tag.toLowerCase()));

  const add = (name: string) => {
    const tag = name.trim();
    setDraft('');
    if (!tag || chosen.has(tag.toLowerCase())) return;
    onChange(formatTagList([...tags, tag]));
  };
  const remove = (index: number) => onChange(formatTagList(tags.filter((_, i) => i !== index)));

  return (
    <div className="query-builder__tags">
      <ComboboxInput
        value={draft}
        onChange={setDraft}
        onPick={add}
        suggestions={offered}
        maxShown={50}
        busy={busy}
        placeholder={tags.length ? 'Another tag' : 'Pick or type tags'}
        aria-label="Add a tag"
        onKeyDown={event => {
          if (event.key === 'Enter' && draft.trim()) { event.preventDefault(); add(draft); }
          else if (event.key === 'Backspace' && draft === '' && tags.length) remove(tags.length - 1);
        }}
      />
      {tags.length > 0 && (
        <ul className="query-builder__chips" aria-label="Tags">
          {tags.map((tag, index) => (
            <li key={tag} className="query-builder__chip">
              <span>{tag}</span>
              <button type="button" onClick={() => remove(index)} aria-label={`Remove ${tag}`}>
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
