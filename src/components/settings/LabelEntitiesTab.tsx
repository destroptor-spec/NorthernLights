import React, { useCallback } from 'react';
import { useReviewQueue } from '../../hooks/useReviewQueue';
import { LABEL_REVIEW_QUESTION, LabelReviewEntry } from './LabelReviewEntry';
import { ReviewQueue } from './ReviewQueue';
import { useAiConfigured } from './ReviewAnalysis';
import type { ReviewAnalysis } from '../../../shared/reviewAnalysis';
import type { LabelReviewDecision, LabelReviewEntry as Entry, LabelReviewKind, LabelReviewPreview } from '../../../shared/labelReview';

const KIND_LABEL: Record<LabelReviewKind, string> = {
  split: 'Joined names',
  'musicbrainz-name': 'MusicBrainz names',
  merge: 'Spellings',
  publisher: 'Publishers',
  label: 'Labels',
};
const KIND_ORDER: LabelReviewKind[] = ['split', 'musicbrainz-name', 'merge', 'publisher', 'label'];

const list = (names: string[]) => names.length <= 1 ? names.join('')
  : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** What a decision did, in a sentence for the Decided list and the toast. */
export function describeLabelDecision(decision: Pick<LabelReviewDecision, 'decision' | 'names'>): string {
  const [first, ...rest] = decision.names;
  switch (decision.decision) {
    case 'split': return `Split ${first} into ${list(rest)}`;
    case 'kept': return `Kept ${first} as one label`;
    case 'merged': return `${first} is ${rest[0] ?? first}`;
    case 'dismissed': return `Kept ${list(decision.names)} apart`;
    case 'publisher': return `${first} is a publisher`;
    case 'label': return `${first} is a label`;
  }
}

// The decision an outcome records, for the toast after applying it.
function decisionFor(entry: Entry, outcomeId: string): Pick<LabelReviewDecision, 'decision' | 'names'> {
  const names = entry.labels.map(label => label.name);
  if (outcomeId === 'split') return { decision: 'split', names: [entry.subject, ...(entry.splitInto || [])] };
  if (outcomeId === 'merge') return { decision: 'merged', names };
  if (outcomeId === 'identify') return { decision: 'merged', names: [entry.subject, entry.musicBrainz?.name || ''] };
  if (outcomeId === 'publisher') return { decision: 'publisher', names: [entry.subject] };
  if (outcomeId === 'label') return { decision: 'label', names: [entry.subject] };
  // Keep: as the files have it.
  if (entry.kind === 'split') return { decision: 'kept', names: [entry.subject] };
  if (entry.kind === 'publisher') return { decision: 'label', names: [entry.subject] };
  if (entry.kind === 'label') return { decision: 'publisher', names: [entry.subject] };
  return { decision: 'dismissed', names: entry.musicBrainz && names.length === 1 ? [entry.subject, entry.musicBrainz.name] : names };
}

const kindOf = (entry: Entry) => entry.kind;
const question = (entry: Entry) => LABEL_REVIEW_QUESTION[entry.kind];
const subject = (entry: Entry) => entry.subject;
const totalTracks = (entry: Entry) => entry.totalTracks;

/** Settings → Library entities → Labels: the label review queue (docs/record-labels.md, step 6). */
export const LabelEntitiesTab: React.FC = () => {
  const queue = useReviewQueue<Entry, LabelReviewDecision, LabelReviewPreview>('/api/library/label-reviews');
  const { decide, loadPreview, refresh, post } = queue;
  const aiConfigured = useAiConfigured();
  const analyze = useCallback((entry: Entry, signal: AbortSignal, fresh: boolean) =>
    post<ReviewAnalysis>('/analyze', { key: entry.key, signature: entry.signature, ...(fresh ? { fresh: true } : {}) }, { signal }), [post]);

  const apply = useCallback(async (entry: Entry, outcomeId: string) => {
    const decisionId = await decide(entry, { outcomeId });
    return { decisionId, message: describeLabelDecision(decisionFor(entry, outcomeId)) };
  }, [decide]);

  return (
    <ReviewQueue<Entry, LabelReviewDecision, string>
      entries={queue.entries}
      decisions={queue.decisions}
      loading={queue.loading}
      error={queue.error}
      refresh={refresh}
      undo={queue.undo}
      apply={apply}
      kindOf={kindOf}
      kindLabels={KIND_LABEL}
      kindOrder={KIND_ORDER}
      question={question}
      subject={subject}
      totalTracks={totalTracks}
      describeDecision={describeLabelDecision}
      idPrefix="label-review"
      emptyText="Questions show up here when the files leave a label open, like two spellings of one name or a name that holds two labels."
      renderPanel={(entry, context) => (
        <LabelReviewEntry
          entry={entry}
          loadPreview={loadPreview}
          busy={context.busy}
          onApply={context.onApply}
          onSkip={context.onSkip}
          canSkip={context.canSkip}
          autoFocus={context.autoFocus}
          analyze={aiConfigured ? analyze : undefined}
        />
      )}
    />
  );
};
