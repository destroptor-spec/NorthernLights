import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import { REVIEW_ANALYSIS_LOOKUP_UNAVAILABLE, type ReviewAnalysis } from '../../../shared/reviewAnalysis';

/**
 * "Analyze with AI" on a review question (Settings → Library entities): the AI
 * set up in Settings → GenAI suggests one of the outcomes. Answers stay for
 * this visit, per question and signature, so reopening a question shows the
 * answer again without asking; "Analyze again" asks the AI afresh.
 */

const remembered = new Map<string, ReviewAnalysis>();

/** Whether an AI is set up (the server says): the button shows only then. */
export function useAiConfigured(): boolean {
  return usePlayerStore(state => state.aiConfigured);
}

export function useReviewAnalysis(
  entry: { key: string; signature: string },
  scope: string,
  /** `fresh`: an answer is shown already, so the server's remembered one won't do. */
  analyze: (signal: AbortSignal, fresh: boolean) => Promise<ReviewAnalysis>,
) {
  const cacheKey = `${scope}\u0000${entry.key}\u0000${entry.signature}`;
  const [analysis, setAnalysis] = useState<ReviewAnalysis | null>(() => remembered.get(cacheKey) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Counts answers that arrived on this visit to the question (0: none yet, or remembered): they animate in. */
  const [arrival, setArrival] = useState(0);
  /** Asked again: the old answer has gone while the new one is on its way. */
  const [replacing, setReplacing] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const addToast = usePlayerStore(state => state.addToast);

  useEffect(() => {
    setAnalysis(remembered.get(cacheKey) ?? null);
    setError(null);
    setLoading(false);
    setArrival(0);
    setReplacing(false);
    // Another question, or the panel closed: the request is no longer wanted.
    return () => { controller.current?.abort(); controller.current = null; };
  }, [cacheKey]);

  const run = useCallback(async () => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const previous = remembered.get(cacheKey) ?? null;
    setLoading(true);
    setError(null);
    // The old answer leaves while the AI is asked again.
    setAnalysis(null);
    setReplacing(previous !== null);
    try {
      const result = await analyze(current.signal, previous !== null);
      if (current.signal.aborted) return;
      remembered.set(cacheKey, result);
      setAnalysis(result);
      setArrival(count => count + 1);
    } catch (e) {
      if (current.signal.aborted) return;
      // MusicBrainz busy or down: no new suggestion, rather than one made without the lookups it
      // needed; the one from before (if any) comes back.
      if ((e as { code?: string }).code === REVIEW_ANALYSIS_LOOKUP_UNAVAILABLE) {
        addToast((e as Error).message || 'MusicBrainz is busy. Try again later.', 'error');
        if (previous) {
          setAnalysis(previous);
          setArrival(count => count + 1);
        }
        return;
      }
      setError((e as Error).message || 'The AI did not answer. Try again.');
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setLoading(false);
        setReplacing(false);
      }
    }
  }, [analyze, cacheKey, addToast]);

  /** Whether the button asks again: there is an answer, or it is being replaced. */
  const again = analysis !== null || replacing;
  return { analysis, loading, error, arrival, again, run };
}

/**
 * The AI's suggestion is chosen when nothing is yet, or when the owner kept
 * the previous suggestion and asked again; Apply stays the owner's.
 */
export function useChooseSuggestion(
  suggested: string | null,
  outcomes: ReadonlyArray<{ id: string }>,
  setChosen: React.Dispatch<React.SetStateAction<string | null>>,
) {
  const previousSuggestion = useRef<string | null>(null);
  useEffect(() => {
    // No suggestion while the AI is asked again: the one before still counts as the last one.
    if (!suggested) return;
    const before = previousSuggestion.current;
    previousSuggestion.current = suggested;
    if (outcomes.some(outcome => outcome.id === suggested)) {
      setChosen(current => (current === null || current === before ? suggested : current));
    }
  }, [suggested, outcomes, setChosen]);
}

export const AnalyzeButton: React.FC<{ loading: boolean; again?: boolean; disabled?: boolean; onClick: () => void }> = ({ loading, again, disabled, onClick }) => (
  <button type="button" className="btn btn-ghost btn-sm entity-review-analyze" onClick={onClick} disabled={disabled || loading}>
    {loading
      ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
      : <Sparkles size={13} aria-hidden="true" />}
    {again ? 'Analyze again' : 'Analyze with AI'}
  </button>
);

const CONFIDENCE_LABEL: Record<ReviewAnalysis['confidence'], string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
};

/** How long the old answer takes to leave (the CSS's fold-out). */
const LEAVE_MS = 240;

/**
 * The AI's answer above the outcomes, or why there is none. An answer that
 * just arrived folds open and rises in, and a remembered answer is simply
 * there. "Analyze again" folds the old answer away while the AI is asked.
 */
export const AnalysisCard: React.FC<{
  analysis: ReviewAnalysis | null;
  error: string | null;
  /** `useReviewAnalysis`'s `arrival`: above 0, the answer just arrived. */
  arrival?: number;
  /** The suggested outcome's label. */
  outcomeLabel: (outcomeId: string) => string;
}> = ({ analysis, error, arrival = 0, outcomeLabel }) => {
  // The last answer shown, kept while it folds away.
  const [last, setLast] = useState<ReviewAnalysis | null>(analysis);
  if (analysis && analysis !== last) setLast(analysis);
  const leaving = !analysis && last !== null;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLast(null), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  if (error) return <p className="entity-review-error" role="alert">{error}</p>;
  const shown = analysis ?? last;
  if (!shown) return null;
  return (
    <div
      className="entity-review-analysis-fold"
      data-arrived={(!leaving && arrival > 0) || undefined}
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
    >
      <div className="entity-review-analysis-fold__inner">
        <section key={arrival} className="entity-review-analysis" aria-label={leaving ? undefined : 'AI suggestion'}>
          <p className="entity-review-analysis__head">
            <Sparkles size={13} aria-hidden="true" />
            <span className="entity-review-analysis__title">
              {shown.outcomeId ? `Suggestion: ${outcomeLabel(shown.outcomeId)}` : 'Not enough to go on'}
            </span>
            {shown.outcomeId && <span className="entity-review-tag">{CONFIDENCE_LABEL[shown.confidence]}</span>}
          </p>
          {shown.reasons.length > 0 && (
            <ul className="entity-review-analysis__reasons">
              {shown.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
            </ul>
          )}
          <p className="entity-review-analysis__note">
            {shown.withoutLookups
              ? 'Answered without lookups: this AI server takes no tools. AI can be wrong. Check before applying.'
              : 'AI can be wrong. Check before applying.'}
          </p>
        </section>
      </div>
    </div>
  );
};
