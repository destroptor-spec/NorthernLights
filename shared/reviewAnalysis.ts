// "Analyze with AI" on a question in Settings → Library entities: the AI
// connected in Settings suggests one of the question's outcomes, with reasons.
// It never applies anything; the owner still chooses and presses Apply.

export type ReviewAnalysisConfidence = 'high' | 'medium' | 'low';

export interface ReviewAnalysis {
  /** One of the question's outcome ids, or null when the AI can't tell. */
  outcomeId: string | null;
  confidence: ReviewAnalysisConfidence;
  /** One to three short reasons, in the AI's words. */
  reasons: string[];
  /** Lookups were on, but the AI server took no tools: it answered from what it was told. */
  withoutLookups?: boolean;
}

/** The answer when no AI is set up (Settings → GenAI). */
export const REVIEW_ANALYSIS_NOT_CONFIGURED = 'AI_NOT_CONFIGURED';

/** The answer when a lookup the AI asked for couldn't be made (MusicBrainz busy or down): shown as a toast, nothing suggested. */
export const REVIEW_ANALYSIS_LOOKUP_UNAVAILABLE = 'LOOKUP_UNAVAILABLE';
