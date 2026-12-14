// The label review queue (Settings → Library entities → Labels;
// docs/record-labels.md, step 6). The questions the files and the rules
// can't settle on their own, each with a preview of the label pages before
// and after, undoable for 30 days and kept across rescans (answers are keyed
// by the names' match keys, not by label ids).

export type LabelReviewKind =
  /** A name that may hold several labels ("Columbia,Legacy", "BMGRCA"). */
  | 'split'
  /** Two spellings that may be one label, which MusicBrainz doesn't settle. */
  | 'merge'
  /** MusicBrainz lists the label's release under another name ("Atlantic Records UK" → Atlantic). */
  | 'musicbrainz-name'
  /** A label that may be a publisher (MusicBrainz says so, or its releases all carry a publisher credit). */
  | 'publisher'
  /** A publisher credit that may be a label: the release has no label without it. */
  | 'label';

export const LABEL_REVIEW_KINDS: LabelReviewKind[] = ['split', 'musicbrainz-name', 'merge', 'publisher', 'label'];

export interface LabelReviewSubject {
  /** Null for a name that is no label page now (a publisher credit). */
  id: string | null;
  name: string;
  releases: number;
  tracks: number;
  mbid: string | null;
  /** MusicBrainz's type ("Original Production", "Publisher" …) when known. */
  mbType: string | null;
}

export interface LabelReviewOutcome {
  id: string;
  label: string;
}

export interface LabelReviewEntry {
  key: string;
  signature: string;
  kind: LabelReviewKind;
  /** The name the question is about. */
  subject: string;
  labels: LabelReviewSubject[];
  /** The labels a split makes. */
  splitInto?: string[];
  /** MusicBrainz's label, for 'musicbrainz-name'. */
  musicBrainz?: { mbid: string; name: string };
  /** Why it is asked, in a line ("Every release also credits a publisher"). */
  reason?: string;
  totalTracks: number;
  outcomes: LabelReviewOutcome[];
}

export interface LabelPagePreview {
  /** The page's label id now; null for a page the outcome makes. */
  labelId: string | null;
  name: string;
  status: 'new' | 'changed' | 'removed' | 'unchanged';
  releasesBefore: number;
  releases: number;
  /** Releases that join or leave the page, first few. */
  added: string[];
  removed: string[];
}

export interface LabelReviewPreview {
  key: string;
  signature: string;
  outcomes: Array<{ id: string; pages: LabelPagePreview[] }>;
}

export type LabelReviewDecisionKind = 'split' | 'kept' | 'merged' | 'dismissed' | 'publisher' | 'label';

export interface LabelReviewDecision {
  id: string;
  key: string;
  kind: LabelReviewKind;
  decision: LabelReviewDecisionKind;
  /** Names for the list: the label first, then the others (split parts, the label merged into). */
  names: string[];
  decidedAt: string;
  undoableUntil: string;
}

export const LABEL_REVIEW_UNDO_DAYS = 30;
