// The AI features that can be given tools, and what Settings → GenAI shows
// about each tool (#324). The tools themselves live in server/services/ai.

export const AI_TOOL_FEATURES = ['reviewAnalysis', 'customPlaylist'] as const;
export type AiToolFeature = typeof AI_TOOL_FEATURES[number];

/** What a tool reaches: the library only, an outside service (asked by Norsona, at its pace), or a user's listening. */
export type AiToolTouches = 'library' | 'musicbrainz' | 'listening';

export interface AiToolInfo {
  name: string;
  label: string;
  /** One line for the admin: what the AI can find out with it. */
  summary: string;
  touches: AiToolTouches;
  defaultOn: boolean;
}

export type AiToolCatalog = Record<AiToolFeature, AiToolInfo[]>;
/** Tool names on, per feature. */
export type AiToolSelection = Record<AiToolFeature, string[]>;

export const AI_TOOL_FEATURE_LABELS: Record<AiToolFeature, string> = {
  reviewAnalysis: 'Analyze with AI',
  customPlaylist: 'Generate a Playlist',
};
