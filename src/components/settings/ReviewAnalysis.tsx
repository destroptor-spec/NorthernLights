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
  const controller = useRef<AbortController | null>(null);
  const addToast = usePlayerStore(state => state.addToast);

  useEffect(() => {
    setAnalysis(remembered.get(cacheKey) ?? null);
    setError(null);
    setLoading(false);
    setArrival(0);
    // Another question, or the panel closed: the request is no longer wanted.
    return () => { controller.current?.abort(); controller.current = null; };
  }, [cacheKey]);

  const run = useCallback(async () => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setError(null);
    try {
      const result = await analyze(current.signal, remembered.has(cacheKey));
      if (current.signal.aborted) return;
      remembered.set(cacheKey, result);
      setAnalysis(result);
      setArrival(count => count + 1);
    } catch (e) {
      if (current.signal.aborted) return;
      // MusicBrainz busy or down: no suggestion at all, rather than one made without the lookups it needed.
      if ((e as { code?: string }).code === REVIEW_ANALYSIS_LOOKUP_UNAVAILABLE) {
        addToast((e as Error).message || 'MusicBrainz is busy. Try again later.', 'error');
        return;
      }
      setError((e as Error).message || 'The AI did not answer. Try again.');
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setLoading(false);
      }
    }
  }, [analyze, cacheKey, addToast]);

  return { analysis, loading, error, arrival, run };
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
    const before = previousSuggestion.current;
    previousSuggestion.current = suggested;
    if (suggested && outcomes.some(outcome => outcome.id === suggested)) {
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

/**
 * The AI's answer above the outcomes, or why there is none. An answer that
 * just arrived folds open and rises in; "Analyze again" replays only the rise,
 * and a remembered answer is simply there.
 */
export const AnalysisCard: React.FC<{
  analysis: ReviewAnalysis | null;
  error: string | null;
  /** `useReviewAnalysis`'s `arrival`: above 0, the answer just arrived. */
  arrival?: number;
  /** The suggested outcome's label. */
  outcomeLabel: (outcomeId: string) => string;
}> = ({ analysis, error, arrival = 0, outcomeLabel }) => {
  if (error) return <p className="entity-review-error" role="alert">{error}</p>;
  if (!analysis) return null;
  return (
    <div className="entity-review-analysis-fold" data-arrived={arrival > 0 || undefined}>
      <div className="entity-review-analysis-fold__inner">
        <section key={arrival} className="entity-review-analysis" aria-label="AI suggestion">
          <p className="entity-review-analysis__head">
            <Sparkles size={13} aria-hidden="true" />
            <span className="entity-review-analysis__title">
              {analysis.outcomeId ? `Suggestion: ${outcomeLabel(analysis.outcomeId)}` : 'Not enough to go on'}
            </span>
            {analysis.outcomeId && <span className="entity-review-tag">{CONFIDENCE_LABEL[analysis.confidence]}</span>}
          </p>
          {analysis.reasons.length > 0 && (
            <ul className="entity-review-analysis__reasons">
              {analysis.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
            </ul>
          )}
          <p className="entity-review-analysis__note">
            {analysis.withoutLookups
              ? 'Answered without lookups: this AI server takes no tools. AI can be wrong. Check before applying.'
              : 'AI can be wrong. Check before applying.'}
          </p>
        </section>
      </div>
    </div>
  );
};
