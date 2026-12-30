// Tools the AI may ask Norsona to run (#324): the shape every tool has, the
// features that use them, and what a tool touches, shown to the admin.
import type { AiToolSpec } from './types';

import type { AiToolFeature, AiToolTouches } from '../../../shared/aiTools';
export { AI_TOOL_FEATURES, type AiToolFeature, type AiToolTouches } from '../../../shared/aiTools';

/** Who and what a tool runs for: the signed-in user (my_listening), the playlist length (check_recipe). */
export interface AiToolContext {
  userId?: string | null;
  playlistLength?: number;
}

export interface AiToolFailure {
  /** Goes back to the AI as the tool's result. */
  message: string;
  /**
   * The outside service can't be asked now (busy, down): the conversation
   * ends with ToolUnavailableError carrying this line for the person, so the
   * AI never answers as if it had looked something up.
   */
  unavailable?: string;
}

export interface AiTool extends AiToolSpec {
  /** For Settings → GenAI. */
  label: string;
  /** One line for the admin: what the AI can find out with it. */
  summary: string;
  touches: AiToolTouches;
  features: readonly AiToolFeature[];
  /** Offered unless the admin unchecks it. */
  defaultOn: boolean;
  /** Runs the lookup; the result goes back to the AI as JSON. */
  run: (args: Record<string, unknown>, signal?: AbortSignal, context?: AiToolContext) => Promise<unknown>;
  /** What the AI is told when the lookup fails; a generic line otherwise. */
  describeFailure?: (error: unknown) => AiToolFailure;
}
