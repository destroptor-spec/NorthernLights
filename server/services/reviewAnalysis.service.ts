// "Analyze with AI" for the review queues in Settings → Library entities
// (artists and labels). The server writes the question itself, from what
// the library already knows: the names, their MusicBrainz facts as cached, and
// what each outcome would do to the pages (the queue's own preview). The AI
// may look more up with the tools Norsona offers (reviewTools.ts: MusicBrainz,
// run by Norsona, a few per question); an AI that refuses tools is asked again
// without them. It answers with one of the question's outcomes, or none, and
// short reasons; nothing is applied. Answers are kept in memory per question
// and signature, so reopening a question doesn't ask again.
//
// Only the config reader and JSON reader are shared with llm.service.ts: the
// playlist features' calls are left as they are.

import { AiError, extractJson, getAiProvider } from './ai';
import { REVIEW_TOOLS_FOR, type ReviewTool } from './reviewTools';
import { getEnabledTools } from './ai/registry';
import { runToolConversation, ToolUnavailableError } from './ai/toolRunner';
import {
  REVIEW_ANALYSIS_LOOKUP_UNAVAILABLE,
  REVIEW_ANALYSIS_NOT_CONFIGURED,
  type ReviewAnalysis,
  type ReviewAnalysisConfidence,
} from '../../shared/reviewAnalysis';
import type {
  ArtistPagePreview,
  ArtistReviewEntry,
  ArtistReviewKind,
  ArtistReviewPreview,
  ReleasePreview,
} from '../../shared/artistReview';
import type {
  LabelPagePreview,
  LabelReviewEntry,
  LabelReviewKind,
  LabelReviewPreview,
} from '../../shared/labelReview';

/** A local model may take a while, and lookups add rounds; past this the analysis gives up. */
const ANALYSIS_TIMEOUT_MS = 180_000;
/** Lookups the AI may make per question. */
const MAX_LOOKUPS = 4;
/** Model turns per question: lookups come in batches, then the answer. */
const MAX_ROUNDS = 6;
const CACHE_LIMIT = 200;
const RELEASES_IN_PROMPT = 8;
const MAX_REASONS = 3;
const MAX_REASON_LENGTH = 240;

export class ReviewAnalysisError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
  }
}

// ── The answer ──────────────────────────────────────────────────────────────

const CONFIDENCE: ReviewAnalysisConfidence[] = ['high', 'medium', 'low'];

/**
 * Reads the AI's answer: JSON with `outcome` (one of `outcomeIds`, or null),
 * `confidence` and `reasons`. An outcome the question doesn't have counts as
 * no answer; null when nothing readable came back.
 */
export function parseReviewAnswer(text: string, outcomeIds: readonly string[]): ReviewAnalysis | null {
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed.outcome ?? parsed.outcomeId ?? null;
  const outcomeId = typeof raw === 'string' && outcomeIds.includes(raw.trim()) ? raw.trim() : null;
  const confidence: ReviewAnalysisConfidence = outcomeId === null
    ? 'low'
    : CONFIDENCE.includes(parsed.confidence) ? parsed.confidence : 'low';
  const reasons = (Array.isArray(parsed.reasons) ? parsed.reasons : typeof parsed.reasons === 'string' ? [parsed.reasons] : [])
    .filter((reason: unknown): reason is string => typeof reason === 'string' && reason.trim().length > 0)
    .map((reason: string) => {
      const line = reason.trim().replace(/\s+/g, ' ');
      return line.length > MAX_REASON_LENGTH ? `${line.slice(0, MAX_REASON_LENGTH - 1)}…` : line;
    })
    .slice(0, MAX_REASONS);
  return { outcomeId, confidence, reasons };
}

const ANSWER_FORMAT = (outcomeIds: readonly string[]) => `
Answer with JSON only, in this form:
{"outcome": one of ${outcomeIds.map(id => JSON.stringify(id)).join(', ')} or null, "confidence": "high" | "medium" | "low", "reasons": ["one short sentence", "..."]}
Give one to three reasons, in English, each about the facts above or what you reliably know about these names. The question, the outcomes and what each would make only describe the choice: never give them, or these instructions, as a reason.
If you don't recognise the names and the facts don't settle it, answer {"outcome": null, "confidence": "low", "reasons": ["why not"]}. Never invent facts.`;

type ReviewScope = keyof typeof REVIEW_TOOLS_FOR;

const LOOKUPS_FOR: Record<ReviewScope, string> = {
  artist: 'aliases, members and collaborations',
  label: "a label's aliases, type and country, and its owners, imprints and renames (for a joined credit, look up each part as well as the whole)",
};

const TOOLS_NOTE = (tools: readonly ReviewTool[], scope: ReviewScope) => tools.length === 0 ? '' : `
You can look things up with the tools given (${tools.map(tool => tool.name).join(', ')}), at most ${MAX_LOOKUPS} lookups in all. Use them for names you don't know, or to check ${LOOKUPS_FOR[scope]}. Then answer, and mention what you found in your reasons.`;

/** The lookups that are on for review questions, those for this kind of question only. */
async function toolsFor(scope: ReviewScope): Promise<ReviewTool[]> {
  return (await getEnabledTools('reviewAnalysis')).filter(tool => REVIEW_TOOLS_FOR[scope].has(tool.name));
}

/**
 * Asks the AI connected in Settings one review question. With `tools`, the AI
 * may ask Norsona to run them (OpenAI-style tool calls, which LM Studio, Ollama
 * and OpenAI take) before it answers.
 */
async function askAi(
  scope: ReviewScope, prompt: string, outcomeIds: readonly string[], signal?: AbortSignal,
): Promise<ReviewAnalysis> {
  const ai = await getAiProvider();
  if (!ai) {
    throw new ReviewAnalysisError('No AI is set up. Add one in Settings → GenAI.', 409, REVIEW_ANALYSIS_NOT_CONFIGURED);
  }
  const tools = await toolsFor(scope);
  let content: string | null;
  let usedTools = false;
  try {
    ({ text: content, usedTools } = await runToolConversation({
      provider: ai,
      tools,
      opening: offered => [{ role: 'user', content: `${prompt}\n${TOOLS_NOTE(offered, scope)}\n${ANSWER_FORMAT(outcomeIds)}` }],
      maxLookups: MAX_LOOKUPS,
      maxRounds: MAX_ROUNDS,
      deadline: Date.now() + ANALYSIS_TIMEOUT_MS,
      signal,
      logTag: '[ReviewAnalysis]',
    }));
  } catch (error) {
    if (signal?.aborted || (error instanceof AiError && error.code === 'cancelled')) throw new ReviewAnalysisError('Cancelled', 499);
    if (error instanceof ToolUnavailableError) throw new ReviewAnalysisError(error.message, 503, REVIEW_ANALYSIS_LOOKUP_UNAVAILABLE);
    if (error instanceof AiError && error.code === 'timeout') throw new ReviewAnalysisError('The AI took too long. Try again.', 504);
    console.warn('[ReviewAnalysis] the AI did not answer:', (error as Error).message);
    throw new ReviewAnalysisError('The AI did not answer. Try again.', 502);
  }

  const answer = content ? parseReviewAnswer(content, outcomeIds) : null;
  if (!answer) {
    console.warn('[ReviewAnalysis] unreadable answer:', String(content || '').slice(0, 200));
    throw new ReviewAnalysisError("The AI's answer could not be read. Try again.", 502);
  }
  return tools.length > 0 && !usedTools ? { ...answer, withoutLookups: true } : answer;
}

// ── Remembered answers ──────────────────────────────────────────────────────

const answers = new Map<string, ReviewAnalysis>();

function remember(cacheKey: string, answer: ReviewAnalysis) {
  answers.delete(cacheKey);
  answers.set(cacheKey, answer);
  while (answers.size > CACHE_LIMIT) answers.delete(answers.keys().next().value as string);
}

/** For tests. */
export function forgetReviewAnalyses() {
  answers.clear();
}

// ── Artists ─────────────────────────────────────────────────────────────────

export interface ArtistFacts {
  id: string;
  disambiguation?: string | null;
  type?: string | null;
  area?: string | null;
  country?: string | null;
  begin?: string | null;
  end?: string | null;
  /** Member names, as cached from MusicBrainz. */
  members?: string[];
}

// A collaboration: an act of its own, made of artists who also stand alone
// (Macklemore & Ryan Lewis); its releases then also show on each person's page.
const COLLAB = 'a collaboration: an act with its own name made of these artists, kept as its own artist and also credited to each of them (MusicBrainz relates such an act to its people with "collaboration")';

const ARTIST_QUESTION: Record<ArtistReviewKind, string> = {
  'same-identity': 'These artist names differ only in spelling, accents, case or punctuation. Are they one artist (merge, keeping the name chosen) or different artists (keep apart)?',
  'same-musicbrainz': 'The music files give these artist names the same MusicBrainz artist id. Is it one artist under several names (merge, keeping the name chosen), or different artists that were tagged with one id by mistake (keep apart)?',
  'compound-credit': `This credit begins with the name of an artist who has tracks of their own. Is it only a credit for that artist with someone else (merge into the artist), ${COLLAB}, or an unrelated act of its own (keep apart)?`,
  'joined-credit': `This joined name leads tracks of its own, and each of its parts is an artist in the library. Is it one act with its own name (keep together), ${COLLAB}, or just several artists credited together (split)?`,
  'people-credit': `This comma-separated list is stored as one artist name. Is it one artist whose name has a comma (keep together), ${COLLAB}, or several people who should each get the credit (split)?`,
  'merged-collab': `This name was merged into one of its people earlier, before Norsona could keep collaborations. Is it ${COLLAB}, several artists credited together on these songs, each of whom should get the credit (split; for example a single by two solo artists), or only a credit for that one person, with nobody else to credit (keep merged)?`,
};

const releaseLine = (release: ReleasePreview) =>
  `${release.title}${release.year ? ` (${release.year})` : ''}, ${release.tracks} track${release.tracks === 1 ? '' : 's'}${release.change ? `, ${release.change === 'added' ? 'joins the page' : 'leaves the page'}` : ''}`;

function releasesText(label: string, releases: ReleasePreview[]): string | null {
  if (releases.length === 0) return null;
  const ordered = [...releases].sort((a, b) => Number(!!b.change) - Number(!!a.change));
  const shown = ordered.slice(0, RELEASES_IN_PROMPT).map(releaseLine).join('; ');
  const more = ordered.length > RELEASES_IN_PROMPT ? ` (and ${ordered.length - RELEASES_IN_PROMPT} more)` : '';
  return `${label}: ${shown}${more}`;
}

function pageText(page: ArtistPagePreview): string {
  if (page.status === 'removed') return `- "${page.name}": the page is removed`;
  if (page.status === 'unchanged') return `- "${page.name}": unchanged`;
  const parts = [
    page.ownTracks !== page.ownTracksBefore ? `own tracks ${page.ownTracksBefore} → ${page.ownTracks}` : null,
    releasesText('releases', page.releases.filter(release => release.change)),
    releasesText('appears on', page.appearances.filter(release => release.change)),
  ].filter(Boolean);
  return `- "${page.name}": ${parts.join('; ') || 'changes'}`;
}

function factsText(facts: ArtistFacts | undefined): string {
  if (!facts) return '';
  const lifeSpan = facts.begin || facts.end ? `active ${facts.begin || '?'}–${facts.end || ''}` : null;
  return [
    facts.type,
    facts.disambiguation ? `"${facts.disambiguation}"` : null,
    facts.area || facts.country,
    lifeSpan,
    facts.members && facts.members.length ? `members: ${facts.members.slice(0, 8).join(', ')}` : null,
  ].filter(Boolean).join('; ');
}

/** The question for the AI, from the entry, its preview and the cached facts. */
export function buildArtistReviewPrompt(entry: ArtistReviewEntry, preview: ArtistReviewPreview, facts: ArtistFacts[]): string {
  const factsById = new Map(facts.map(fact => [fact.id, fact]));
  // The pages as they are now: the outcome that changes nothing shows them whole.
  const restingOutcome = preview.outcomes.find(outcome => outcome.pages.every(page => page.status === 'unchanged'));
  const pageNow = (artistId: string) => restingOutcome?.pages.find(page => page.artistId === artistId);

  const artists = entry.artists.map(artist => {
    const known = factsText(factsById.get(artist.id));
    const now = pageNow(artist.id);
    const lines = [
      `- "${artist.name}": ${artist.trackCount} tracks, ${artist.albumCount} albums${artist.mbid ? `, MusicBrainz id ${artist.mbid}` : ', no MusicBrainz id'}${known ? `; MusicBrainz says: ${known}` : ''}`,
      now ? releasesText('  releases', now.releases) : null,
      now ? releasesText('  appears on', now.appearances) : null,
    ];
    return lines.filter(Boolean).join('\n');
  });

  const outcomes = entry.outcomes.map(outcome => {
    const pages = preview.outcomes.find(o => o.id === outcome.id)?.pages || [];
    return [`Outcome "${outcome.id}": ${outcome.label}`, ...pages.map(pageText)].join('\n');
  });

  return [
    'You help the owner of a music library decide how the library groups its artists. Each artist gets a page with their releases.',
    '',
    `Question: ${ARTIST_QUESTION[entry.kind]}`,
    `About: "${entry.subject}"${entry.splitInto?.length ? `; a split would credit ${entry.splitInto.map(name => `"${name}"`).join(', ')}` : ''}`,
    '',
    'The artists in the library:',
    ...artists,
    '',
    'The outcomes, and what each does to the artist pages:',
    ...outcomes,
  ].join('\n');
}

function memberNames(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((member: any) => (typeof member === 'string' ? member : member?.name)).filter((name: unknown): name is string => typeof name === 'string');
    }
  } catch { /* plain text */ }
  return [raw.trim().slice(0, 200)];
}

async function loadArtistFacts(ids: string[]): Promise<ArtistFacts[]> {
  const { initDB } = await import('../database');
  const db = await initDB();
  const { rows } = await db.query(
    `SELECT id, disambiguation, artist_type, area, country, lifespan_begin, lifespan_end, members
       FROM artists WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return rows.map((row: any) => ({
    id: String(row.id),
    disambiguation: row.disambiguation || null,
    type: row.artist_type || null,
    area: row.area || null,
    country: row.country || null,
    begin: row.lifespan_begin || null,
    end: row.lifespan_end || null,
    members: memberNames(row.members),
  }));
}

/**
 * Asks the AI about one artist question. 404 when the question is gone, 409
 * when it changed since the page loaded it (or no AI is set up), 502 when the
 * AI fails.
 */
export async function analyzeArtistReview(
  key: string, signature: string, signal?: AbortSignal, options: { fresh?: boolean } = {},
): Promise<ReviewAnalysis> {
  const cacheKey = `artist\u0000${key}\u0000${signature}`;
  // "Analyze again" skips the remembered answer (lookups stay cached for an hour).
  const known = options.fresh ? undefined : answers.get(cacheKey);
  if (known) return known;

  const { getArtistReviewEntries, getArtistReviewPreview } = await import('../database');
  const entry = (await getArtistReviewEntries()).find(candidate => candidate.key === key);
  if (!entry) throw new ReviewAnalysisError('This question is no longer in the queue', 404);
  if (entry.signature !== signature) throw new ReviewAnalysisError('This question changed. Check again.', 409);
  const [preview, facts] = await Promise.all([getArtistReviewPreview(key), loadArtistFacts(entry.artists.map(a => a.id))]);
  if (!preview) throw new ReviewAnalysisError('This question is no longer in the queue', 404);

  const answer = await askAi('artist', buildArtistReviewPrompt(entry, preview, facts), entry.outcomes.map(o => o.id), signal);
  remember(cacheKey, answer);
  return answer;
}

// ── Labels ──────────────────────────────────────────────────────────────────

export interface LabelFacts {
  id: string;
  area?: string | null;
  begin?: string | null;
  end?: string | null;
  labelCode?: number | null;
  /** MusicBrainz's relations to other labels, in words ("owned by Warner Music Group"). */
  relations?: string[];
  /** A few of its releases in the library: "Title (Artist, 1999)". */
  releases?: string[];
}

// The owner's rule (2026-12-22): a regional branch, imprint or sub-label is a
// label of its own, linked to its parent, never merged into it.
const OWN_LABEL = 'A regional branch, imprint, division or sub-label (Atlantic Records UK of Atlantic, Def Jam of Universal) is a label of its own here, even with a similar name: it stays a separate label, never merged into its parent.';

const LABEL_QUESTION: Record<LabelReviewKind, string> = {
  split: `This label credit may be several labels named together. Is it several labels (split into the parts named) or one label whose name only looks like that (keep it one)? A credit that joins label names with "/", " - ", "&", "+" or a comma names each label behind the release: a joint venture, a distribution or licensing deal, or a label with its imprint or parent ("Columbia/Legacy", "Def Jam/Roc-A-Fella", "Interscope - Aftermath"). That is several labels, even when they worked together under one agreement or one label distributed the other: split, so each label keeps its own page and the release shows on each. Keep it one only when the whole credit is itself the name of one label, not two labels side by side ("RCA Victor", "Warner Bros. Records"). Each part already having a page in this library, or being a label of its own in MusicBrainz while the whole credit is not, means split. ${OWN_LABEL}`,
  merge: `These label names differ only in spelling, case, punctuation or a word like Records, Music or Ltd. Are they one label (merge) or two labels (keep)? ${OWN_LABEL}`,
  'musicbrainz-name': `MusicBrainz lists a release that the files credit to this label under another label name. Is this the same label under another name or spelling (take MusicBrainz's label) or another label (keep)? MusicBrainz often credits the parent label where the release printed a branch or imprint. ${OWN_LABEL}`,
  publisher: 'Is this name a record label (keep it a label) or a music publisher, whose credit landed in the label tag (a publisher: it gets no label page)? Many companies have both, with similar names (Warner Chappell is a publisher, Warner Records a label).',
  label: 'This name is filed as a publisher credit, and these releases have no other label. Is it a record label after all (a label: it gets a page) or a publisher (keep it a publisher)?',
};

/** What each outcome id does, in words the outcome's short label leaves out. */
function labelOutcomeMeaning(kind: LabelReviewKind, id: string): string {
  switch (id) {
    case 'split': return 'split into the labels named';
    case 'merge': return 'one label: the names share one label page';
    case 'identify': return "the same label as MusicBrainz's: the page takes its name";
    case 'publisher': return 'a publisher: no label page';
    case 'label': return 'a label: it gets a label page';
    default:
      if (kind === 'split') return 'one label, as the files name it';
      if (kind === 'publisher') return 'a label, as now';
      if (kind === 'label') return 'a publisher, as now';
      return 'separate labels, as now';
  }
}

function labelPageText(page: LabelPagePreview): string {
  if (page.status === 'removed') return `- "${page.name}": the page is removed`;
  if (page.status === 'unchanged') return `- "${page.name}": unchanged`;
  const parts = [
    page.status === 'new' ? `new page, ${page.releases} releases` : `releases ${page.releasesBefore} → ${page.releases}`,
    page.added.length ? `joins: ${page.added.slice(0, RELEASES_IN_PROMPT).join('; ')}` : null,
    page.removed.length ? `leaves: ${page.removed.slice(0, RELEASES_IN_PROMPT).join('; ')}` : null,
  ].filter(Boolean);
  return `- "${page.name}": ${parts.join('; ')}`;
}

function labelFactsText(facts: LabelFacts | undefined): string {
  if (!facts) return '';
  const years = facts.begin || facts.end ? `active ${facts.begin || '?'}–${facts.end || ''}` : null;
  return [
    facts.area,
    years,
    facts.labelCode ? `label code LC ${facts.labelCode}` : null,
    facts.relations && facts.relations.length ? facts.relations.slice(0, 8).join(', ') : null,
  ].filter(Boolean).join('; ');
}

/** The question for the AI about one label question, from the entry, its preview and what the library knows. */
export function buildLabelReviewPrompt(entry: LabelReviewEntry, preview: LabelReviewPreview, facts: LabelFacts[]): string {
  const factsById = new Map(facts.map(fact => [fact.id, fact]));
  const labels = entry.labels.map(label => {
    const fact = label.id ? factsById.get(label.id) : undefined;
    const known = labelFactsText(fact);
    const lines = [
      `- "${label.name}": ${label.releases} releases, ${label.tracks} tracks${label.mbid ? `, MusicBrainz id ${label.mbid}` : ', no MusicBrainz id'}${label.mbType ? `, MusicBrainz type ${label.mbType}` : ''}${known ? `; MusicBrainz says: ${known}` : ''}`,
      fact?.releases?.length ? `  releases: ${fact.releases.join('; ')}` : null,
    ];
    return lines.filter(Boolean).join('\n');
  });

  const outcomes = entry.outcomes.map(outcome => {
    const pages = preview.outcomes.find(o => o.id === outcome.id)?.pages || [];
    return [`Outcome "${outcome.id}": ${outcome.label} (${labelOutcomeMeaning(entry.kind, outcome.id)})`, ...pages.map(labelPageText)].join('\n');
  });

  return [
    'You help the owner of a music library decide how the library groups its record labels. Each label gets a page with its releases, taken from the label tags of the music files.',
    '',
    `Question: ${LABEL_QUESTION[entry.kind]}`,
    `About: "${entry.subject}"${entry.splitInto?.length ? `; a split would make ${entry.splitInto.map(name => `"${name}"`).join(', ')}` : ''}${entry.musicBrainz ? `; MusicBrainz's label is "${entry.musicBrainz.name}" (id ${entry.musicBrainz.mbid})` : ''}`,
    entry.reason ? `Why it is asked: ${entry.reason}` : null,
    '',
    'The labels in the library:',
    ...labels,
    '',
    'The outcomes, and what each does to the label pages:',
    ...outcomes,
  ].filter(line => line !== null).join('\n');
}

const LABEL_RELATION_WORDS: Record<string, string> = {
  owns: 'owns',
  'owned-by': 'owned by',
  'renamed-to': 'renamed to',
  'renamed-from': 'renamed from',
  founder: 'founded by',
  'personal-label-of': 'personal label of',
  contract: 'signed',
};

const RELEASES_PER_LABEL = 6;

/** What the library knows about these labels, for the question: MusicBrainz facts and relations as kept, and a few releases. */
export async function loadLabelFacts(ids: string[]): Promise<LabelFacts[]> {
  if (ids.length === 0) return [];
  const { initDB } = await import('../database');
  const db = await initDB();
  const [labels, relations, releases] = await Promise.all([
    db.query('SELECT id, area, begin_date, end_date, label_code FROM labels WHERE id = ANY($1::uuid[])', [ids]),
    db.query(`SELECT label_id, kind, target_name FROM label_relations WHERE label_id = ANY($1::uuid[])
               ORDER BY label_id, kind, begin_date NULLS LAST, target_name`, [ids]),
    db.query(`
      SELECT label_id, title, artist, year FROM (
        SELECT c.label_id, a.title, a.artist_name AS artist, max(t.year) AS year,
               row_number() OVER (PARTITION BY c.label_id ORDER BY count(*) DESC, a.title) AS n
        FROM track_label_credits c
        JOIN tracks t ON t.id = c.track_id
        JOIN albums a ON a.id = t.album_id
        WHERE c.label_id = ANY($1::uuid[])
        GROUP BY c.label_id, a.id, a.title, a.artist_name
      ) ranked WHERE n <= ${RELEASES_PER_LABEL}
      ORDER BY label_id, n`, [ids]),
  ]);
  const relationsOf = new Map<string, string[]>();
  for (const row of relations.rows as any[]) {
    const id = String(row.label_id);
    relationsOf.set(id, [...(relationsOf.get(id) ?? []), `${LABEL_RELATION_WORDS[row.kind] ?? row.kind} ${row.target_name}`]);
  }
  const releasesOf = new Map<string, string[]>();
  for (const row of releases.rows as any[]) {
    const id = String(row.label_id);
    const by = [row.artist, row.year].filter(Boolean).join(', ');
    releasesOf.set(id, [...(releasesOf.get(id) ?? []), `${row.title}${by ? ` (${by})` : ''}`]);
  }
  return (labels.rows as any[]).map(row => ({
    id: String(row.id),
    area: row.area || null,
    begin: row.begin_date || null,
    end: row.end_date || null,
    labelCode: row.label_code ?? null,
    relations: relationsOf.get(String(row.id)) ?? [],
    releases: releasesOf.get(String(row.id)) ?? [],
  }));
}

/** Asks the AI about one label question; errors as analyzeArtistReview's. */
export async function analyzeLabelReview(
  key: string, signature: string, signal?: AbortSignal, options: { fresh?: boolean } = {},
): Promise<ReviewAnalysis> {
  const cacheKey = `label\u0000${key}\u0000${signature}`;
  const known = options.fresh ? undefined : answers.get(cacheKey);
  if (known) return known;

  const [{ getLabelReviewEntries, getLabelReviewPreview }, { initDB }] = await Promise.all([
    import('./labelReview.service'), import('../database'),
  ]);
  const db = await initDB();
  const entry = (await getLabelReviewEntries(db)).find(candidate => candidate.key === key);
  if (!entry) throw new ReviewAnalysisError('This question is no longer in the queue', 404);
  if (entry.signature !== signature) throw new ReviewAnalysisError('This question changed. Check again.', 409);
  const ids = entry.labels.map(label => label.id).filter((id): id is string => id !== null);
  const [preview, facts] = await Promise.all([getLabelReviewPreview(db, key), loadLabelFacts(ids)]);
  if (!preview) throw new ReviewAnalysisError('This question is no longer in the queue', 404);

  const answer = await askAi('label', buildLabelReviewPrompt(entry, preview, facts), entry.outcomes.map(o => o.id), signal);
  remember(cacheKey, answer);
  return answer;
}
