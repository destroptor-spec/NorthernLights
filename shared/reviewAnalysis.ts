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
}

/** The answer when no AI is set up (Settings → GenAI). */
export const REVIEW_ANALYSIS_NOT_CONFIGURED = 'AI_NOT_CONFIGURED';
