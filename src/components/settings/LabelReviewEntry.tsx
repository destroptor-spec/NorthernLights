import React, { useCallback, useEffect, useState } from 'react';
import { Building2 } from 'lucide-react';
import { ReviewPanel } from './ReviewPanel';
import { AnalysisCard, AnalyzeButton, useChooseSuggestion, useReviewAnalysis } from './ReviewAnalysis';
import type { ReviewAnalysis } from '../../../shared/reviewAnalysis';
import type { LabelPagePreview, LabelReviewEntry as Entry, LabelReviewKind, LabelReviewPreview } from '../../../shared/labelReview';

export const LABEL_REVIEW_QUESTION: Record<LabelReviewKind, string> = {
  split: 'One label, or several?',
  merge: 'One label under two names?',
  'musicbrainz-name': 'The label MusicBrainz names?',
  publisher: 'A label or a publisher?',
  label: 'A publisher or a label?',
};

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const STATUS_TEXT: Record<LabelPagePreview['status'], string> = {
  new: 'New page',
  removed: 'Page removed',
  changed: 'Changes',
  unchanged: 'Unchanged',
};

const ReleaseNames: React.FC<{ label: string; names: string[]; change: 'added' | 'removed' }> = ({ label, names, change }) => {
  if (!names.length) return null;
  return (
    <div className="entity-review-releases">
      <span className="entity-review-releases__label">{label}</span>
      <ul>
        {names.map(name => (
          <li key={name} data-change={change}>
            <span className="entity-review-releases__title">{name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

const PagePreview: React.FC<{ page: LabelPagePreview }> = ({ page }) => (
  <li className="entity-review-page" data-status={page.status}>
    <div className="entity-review-page__head">
      <span className="entity-review-avatar" aria-hidden="true"><Building2 size={13} /></span>
      <span className="entity-review-page__name">{page.name}</span>
      <span className="entity-review-tag">{STATUS_TEXT[page.status]}</span>
    </div>
    {page.status !== 'removed' && (
      <div className="entity-review-page__body">
        <p className="entity-review-page__tracks">
          Releases <span className="tabular-nums">{page.status === 'new' ? page.releases : `${page.releasesBefore} → ${page.releases}`}</span>
        </p>
        <ReleaseNames label="Joins" names={page.added} change="added" />
        <ReleaseNames label="Leaves" names={page.removed} change="removed" />
      </div>
    )}
  </li>
);

/** One label review question: what the files and MusicBrainz say, and the label pages each answer makes. */
export const LabelReviewEntry: React.FC<{
  entry: Entry;
  loadPreview: (entry: Entry) => Promise<LabelReviewPreview>;
  busy: boolean;
  onApply: (outcomeId: string) => void;
  onSkip: () => void;
  canSkip: boolean;
  autoFocus?: boolean;
  /** Asks the AI about this question; absent when no AI is set up. */
  analyze?: (entry: Entry, signal: AbortSignal, fresh: boolean) => Promise<ReviewAnalysis>;
}> = ({ entry, loadPreview, busy, onApply, onSkip, canSkip, autoFocus, analyze }) => {
  const [preview, setPreview] = useState<LabelReviewPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const ask = useCallback((signal: AbortSignal, fresh: boolean) => analyze!(entry, signal, fresh), [analyze, entry]);
  const ai = useReviewAnalysis(entry, 'label', ask);
  const suggested = ai.analysis?.outcomeId ?? null;

  useEffect(() => {
    let live = true;
    setPreview(null);
    setPreviewError(null);
    setChosen(null);
    loadPreview(entry)
      .then(result => { if (live) setPreview(result); })
      .catch((e: Error) => { if (live) setPreviewError(e.message); });
    return () => { live = false; };
  }, [entry, loadPreview]);

  useChooseSuggestion(suggested, entry.outcomes, setChosen);
  const outcomeLabel = (id: string) => entry.outcomes.find(outcome => outcome.id === id)?.label || id;
  const pagesFor = (outcomeId: string) => preview?.outcomes.find(o => o.id === outcomeId)?.pages || [];

  return (
    <ReviewPanel
      evidence={(
        <div className="entity-review-evidence">
          {entry.labels.map(label => (
            <span key={label.id ?? label.name} className="entity-review-evidence__artist">
              <span className="entity-review-avatar" aria-hidden="true"><Building2 size={13} /></span>
              <span className="entity-review-evidence__name">{label.name}</span>
              <span className="entity-review-evidence__meta">
                {count(label.releases, 'release')}
                {label.mbid && <code>MusicBrainz {label.mbid.slice(0, 8)}</code>}
                {label.mbType && <code>{label.mbType}</code>}
              </span>
            </span>
          ))}
          {entry.musicBrainz && (
            <span className="entity-review-evidence__artist">
              <span className="entity-review-evidence__meta">
                MusicBrainz lists a release under <strong className="entity-review-evidence__name">{entry.musicBrainz.name}</strong>
              </span>
            </span>
          )}
          {entry.reason && (
            <span className="entity-review-evidence__artist">
              <span className="entity-review-evidence__meta">{entry.reason}</span>
            </span>
          )}
        </div>
      )}
      analysis={analyze ? <AnalysisCard analysis={ai.analysis} error={ai.error} arrival={ai.arrival} outcomeLabel={outcomeLabel} /> : undefined}
      analyzing={ai.loading}
      extraActions={analyze ? <AnalyzeButton loading={ai.loading} again={ai.again} disabled={busy} onClick={() => void ai.run()} /> : undefined}
      outcomes={entry.outcomes.map(outcome => {
        const pages = pagesFor(outcome.id);
        return {
          id: outcome.id,
          label: suggested === outcome.id
            ? <>{outcome.label} <span className="entity-review-tag entity-review-tag--added">Suggested</span></>
            : outcome.label,
          body: pages.length
            ? <ul className="entity-review-pages">{pages.map(page => <PagePreview key={page.labelId ?? `new:${page.name}`} page={page} />)}</ul>
            : <p className="entity-review-page__tracks">The label pages stay as they are.</p>,
        };
      })}
      ready={preview !== null}
      error={previewError}
      chosen={chosen}
      onChoose={setChosen}
      busy={busy}
      onApply={() => chosen && onApply(chosen)}
      onSkip={onSkip}
      canSkip={canSkip}
      autoFocus={autoFocus}
    />
  );
};
