import { createHash } from 'crypto';
import type { Pool, PoolClient } from 'pg';
import { labelMatchKey, type LabelCreditOutcome } from '../../shared/labelCredits';
import {
  LABEL_REVIEW_UNDO_DAYS,
  type LabelPagePreview, type LabelReviewDecision, type LabelReviewDecisionKind, type LabelReviewEntry,
  type LabelReviewKind, type LabelReviewOutcome, type LabelReviewPreview, type LabelReviewSubject,
} from '../../shared/labelReview';
import { SOURCE_SQL, loadLabelPlanContext, planTrackCredits, syncLabelCredits, type NameDecision } from './labelCatalogue.service';

/**
 * The label review queue (docs/record-labels.md, step 6): the calls the files
 * and the rules leave open, as questions with a preview of the label pages
 * each answer makes.
 *
 * - split: a name that splits into labels the library already has at a comma,
 *   " - " or a case change ("Columbia,Legacy", "BMGRCA", "AtlanticGrand
 *   Hustle"), or one the parser kept whole as unsure ("GoodGroove").
 * - merge: two spellings that may be one label ("YoYo Records" /
 *   "Yo-Yo Records", "Elektra" / "Elektra Entertainment") that MusicBrainz
 *   doesn't settle: not both identified.
 * - musicbrainz-name: MusicBrainz lists the label's release under another
 *   name (labels.mb_suggestion).
 * - publisher: MusicBrainz calls the label a publisher, or each of its tracks
 *   also carries a publisher credit.
 * - label: a publisher credit by name on a release with no label besides.
 *
 * Answers are name decisions (label_name_decisions, by match key, source
 * 'review'), which the label sync applies, so they hold across rescans; a
 * MusicBrainz id given by review is stored on the label. Every answer is
 * logged with what it changed (label_review_decisions): undo puts that back
 * for 30 days, and an answered question isn't asked again.
 */

export class LabelReviewError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'LabelReviewError';
  }
}

// ─── Candidates ─────────────────────────────────────────────────────────────

interface LabelRow {
  id: string;
  name: string;
  match_key: string;
  mbid: string | null;
  mb_type: string | null;
  mb_suggestion: { mbid: string; name: string; releaseMbid: string } | null;
  tracks: number;
  releases: number;
  unsure: boolean;
  publisher_tracks: number;
}

/** Words that name no label on their own: a piece of a split must be more. */
const GENERIC = new Set(['music', 'musik', 'records', 'recordings', 'entertainment', 'group', 'label', 'labels', 'the', 'international',
  'uk', 'us', 'usa', 'inc', 'ltd', 'llc', 'productions', 'production', 'media', 'company', 'co', 'corp', 'corporation']);
const LOOSE_WORDS = /\b(?:the|music|musik|entertainment|group|productions?|label|labels|records?|recordings|rec|company|co|corp|corporation|gmbh|ab|as|bv|uk|us|usa)\b/g;
const PUBLISHER_TYPES = new Set(['Publisher', 'Rights Society']);

/** Two spellings of one label, as far as their words go ("Yo-Yo Records" / "YoYo", "Elektra Entertainment" / "Elektra"). */
export function looseLabelKey(matchKey: string): string {
  return matchKey.replace(LOOSE_WORDS, ' ').replace(/[\s&+]+/g, '');
}

// Where a name may hold two: not between two lowercase letters (mid-word),
// not at a capital followed by lowercase within a word, and not a plain space
// ("RCA Victor", "Universal Motown" are names of their own).
function canCut(name: string, start: number, end: number): boolean {
  const between = name.slice(start, end);
  if (between.length) return /[,;!&+]|\s[-–—]\s/.test(between) || (/^[^\s]+$/.test(between) && /[^\p{L}\p{N}]/u.test(between));
  const before = name[start - 1] ?? '';
  const after = name[end] ?? '';
  // Nothing between: only a case or letter/digit change ("BMGRCA", "RCA19"), never at a hyphen ("EMI‐Medley").
  if (!/[\p{L}\p{N}]/u.test(before) || !/[\p{L}\p{N}]/u.test(after)) return false;
  if (/\p{Ll}/u.test(before) && /\p{Ll}/u.test(after)) return false;
  if (/\p{Lu}/u.test(before) && /\p{Ll}/u.test(after)) return false;
  return true;
}

const SEPARATOR = /^[\s,;!&+\-–—]+|[\s,;!&+\-–—]+$/g;

/**
 * The labels a name may hold, every one already a label of the library (by
 * match key, never the name itself): the most pieces, at commas, " - " and case
 * changes, never at a plain space. Null when no such split exists.
 */
export function proposeLabelSplit(name: string, knownKeys: ReadonlySet<string>): string[] | null {
  // Long values are credits lines, not names run together.
  if (name.length > 80) return null;
  const own = labelMatchKey(name);
  const n = name.length;
  const piece = (from: number, to: number) => name.slice(from, to).replace(SEPARATOR, '').trim();
  const known = (text: string) => {
    const key = labelMatchKey(text);
    return text.length >= 2 && key !== own && !GENERIC.has(key) && knownKeys.has(key);
  };
  // best[i]: the most pieces covering name[i..], or null.
  const best: Array<string[] | null> = new Array(n + 1).fill(null);
  best[n] = [];
  for (let i = n - 1; i >= 0; i--) {
    if (i > 0 && !/[\p{L}\p{N}]/u.test(name[i])) continue;
    for (let j = i + 1; j <= n; j++) {
      const text = piece(i, j);
      if (!known(text)) continue;
      if (j === n) {
        if (!best[i] || best[i]!.length < 1) best[i] = [text];
        continue;
      }
      // The next piece starts after the separators.
      let k = j;
      while (k < n && /[\s,;!&+\-–—]/.test(name[k])) k++;
      if (k >= n || !best[k] || !canCut(name, j, k)) continue;
      const pieces = [text, ...best[k]!];
      if (!best[i] || pieces.length > best[i]!.length) best[i] = pieces;
    }
  }
  const result = best[0];
  return result && result.length >= 2 ? result : null;
}

/** Where a name the parser kept whole as unsure runs together: at each lowercase run into a capitalised word ("GoodGroove"). */
export function unsureSplit(name: string): string[] | null {
  const pieces = name.split(/(?<=\p{Ll}{3})(?=\p{Lu}\p{Ll}{3})/u).map((part) => part.trim()).filter(Boolean);
  return pieces.length >= 2 ? pieces : null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function subjectOf(row: LabelRow): LabelReviewSubject {
  return { id: row.id, name: row.name, releases: row.releases, tracks: row.tracks, mbid: row.mbid, mbType: row.mb_type };
}

function signatureOf(entry: Omit<LabelReviewEntry, 'signature'>): string {
  return createHash('sha1').update(JSON.stringify([entry.kind, entry.subject, entry.labels, entry.splitInto, entry.musicBrainz, entry.totalTracks]))
    .digest('hex').slice(0, 16);
}

function finish(entry: Omit<LabelReviewEntry, 'signature'>): LabelReviewEntry {
  return { ...entry, signature: signatureOf(entry) };
}

async function labelRows(db: Pool | PoolClient): Promise<LabelRow[]> {
  const { rows } = await db.query<LabelRow>(`
    SELECT l.id, l.name, l.match_key, l.mbid::text AS mbid, l.mb_type, l.mb_suggestion,
           count(DISTINCT c.track_id)::int AS tracks,
           count(DISTINCT COALESCE(t.album_id::text, t.id))::int AS releases,
           bool_or(c.rule = 'unsure-split') AS unsure,
           count(DISTINCT c.track_id) FILTER (WHERE EXISTS (
             SELECT 1 FROM track_label_credits p WHERE p.track_id = c.track_id AND p.outcome = 'publisher'))::int AS publisher_tracks
    FROM labels l
    JOIN track_label_credits c ON c.label_id = l.id
    JOIN tracks t ON t.id = c.track_id
    GROUP BY l.id`);
  return rows;
}

/** Keys answered already: a question once answered stays answered, until undone. */
async function answeredKeys(db: Pool | PoolClient): Promise<{ entries: Set<string>; names: Set<string> }> {
  const entries = new Set((await db.query<{ entry_key: string }>('SELECT DISTINCT entry_key FROM label_review_decisions')).rows.map((r) => r.entry_key));
  const names = new Set((await db.query<{ match_key: string }>(
    `SELECT match_key FROM label_name_decisions WHERE source = 'review'`)).rows.map((r) => r.match_key));
  return { entries, names };
}

interface PublisherName { key: string; part: string; tracks: number; releases: number }

/** Publisher credits by name ("Kobalt Music Services Ltd.") on tracks with no label besides. */
async function lonePublisherNames(db: Pool | PoolClient): Promise<PublisherName[]> {
  const { rows } = await db.query<{ part: string; track_id: string; release: string }>(`
    SELECT c.part, c.track_id, COALESCE(t.album_id::text, t.id) AS release
    FROM track_label_credits c JOIN tracks t ON t.id = c.track_id
    WHERE c.outcome = 'publisher' AND c.rule = 'publisher-name'
      AND NOT EXISTS (SELECT 1 FROM track_label_credits o WHERE o.track_id = c.track_id AND o.outcome = 'label')`);
  const byKey = new Map<string, { parts: Map<string, number>; tracks: Set<string>; releases: Set<string> }>();
  for (const row of rows) {
    const key = labelMatchKey(row.part);
    const entry = byKey.get(key) ?? { parts: new Map(), tracks: new Set(), releases: new Set() };
    entry.parts.set(row.part, (entry.parts.get(row.part) ?? 0) + 1);
    entry.tracks.add(row.track_id);
    entry.releases.add(row.release);
    byKey.set(key, entry);
  }
  return [...byKey].map(([key, entry]) => ({
    key,
    part: [...entry.parts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
    tracks: entry.tracks.size,
    releases: entry.releases.size,
  }));
}

const KIND_RANK: Record<LabelReviewKind, number> = { split: 0, 'musicbrainz-name': 1, merge: 2, publisher: 3, label: 4 };

/** The open questions, biggest first within each kind. */
export async function getLabelReviewEntries(db: Pool): Promise<LabelReviewEntry[]> {
  const rows = await labelRows(db);
  const answered = await answeredKeys(db);
  const byKey = new Map(rows.map((row) => [row.match_key, row]));
  const byMbid = new Map(rows.filter((row) => row.mbid).map((row) => [row.mbid!, row]));
  const knownKeys = new Set(byKey.keys());
  const entries: LabelReviewEntry[] = [];
  const open = (key: string, ...names: string[]) => !answered.entries.has(key) && !names.some((name) => answered.names.has(name));
  const pairs = new Set<string>();

  for (const row of rows) {
    // Split: never for a label MusicBrainz knows by this name.
    if (!row.mbid) {
      const known = proposeLabelSplit(row.name, knownKeys);
      const parts = known ?? (row.unsure ? unsureSplit(row.name) : null);
      const key = `split:${row.match_key}`;
      if (parts && open(key, row.match_key)) {
        entries.push(finish({
          key, kind: 'split', subject: row.name, labels: [subjectOf(row)], splitInto: parts,
          reason: known ? undefined : 'The name looks like two run together',
          totalTracks: row.tracks,
          outcomes: [{ id: 'split', label: `${parts.length} labels` }, { id: 'keep', label: 'One label' }],
        }));
      }
    }

    // MusicBrainz's name for it.
    const suggestion = row.mb_suggestion;
    if (!row.mbid && suggestion && labelMatchKey(suggestion.name) !== row.match_key) {
      const key = `musicbrainz-name:${row.match_key}:${suggestion.mbid}`;
      const other = byMbid.get(suggestion.mbid);
      if (open(key, row.match_key) && other?.id !== row.id) {
        const outcomes: LabelReviewOutcome[] = other
          ? [{ id: 'merge', label: 'One label' }, { id: 'keep', label: 'Two labels' }]
          : [{ id: 'identify', label: `Same as ${suggestion.name}` }, { id: 'keep', label: 'Another label' }];
        entries.push(finish({
          key, kind: 'musicbrainz-name', subject: row.name,
          labels: other ? [subjectOf(row), subjectOf(other)] : [subjectOf(row)],
          musicBrainz: { mbid: suggestion.mbid, name: suggestion.name },
          totalTracks: row.tracks,
          outcomes,
        }));
        if (other) pairs.add([row.id, other.id].sort().join(':'));
      }
    }

    // A publisher after all?
    const typed = row.mb_type && PUBLISHER_TYPES.has(row.mb_type);
    const credited = row.publisher_tracks > 0 && row.publisher_tracks === row.tracks;
    if (typed || credited) {
      const key = `publisher:${row.match_key}`;
      if (open(key, row.match_key)) {
        entries.push(finish({
          key, kind: 'publisher', subject: row.name, labels: [subjectOf(row)],
          reason: typed ? `MusicBrainz calls it a ${row.mb_type!.toLowerCase()}` : 'Every track also credits a publisher',
          totalTracks: row.tracks,
          outcomes: [{ id: 'publisher', label: 'A publisher' }, { id: 'keep', label: 'A label' }],
        }));
      }
    }
  }

  // Spellings: each smaller label against the group's biggest, unless MusicBrainz knows both.
  const groups = new Map<string, LabelRow[]>();
  for (const row of rows) {
    const loose = looseLabelKey(row.match_key);
    if (loose.length < 3) continue;
    groups.set(loose, [...(groups.get(loose) ?? []), row]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Into the one MusicBrainz knows, else the plainest name ("Asylum Records" over "Asylum Records UK"), else the bigger.
    const [lead, ...rest] = [...group].sort((a, b) => Number(!!b.mbid) - Number(!!a.mbid)
      || a.match_key.length - b.match_key.length || b.releases - a.releases || a.name.localeCompare(b.name));
    for (const row of rest) {
      if (row.mbid && lead.mbid) continue;
      if (pairs.has([row.id, lead.id].sort().join(':'))) continue;
      const key = `merge:${row.match_key}>${lead.match_key}`;
      if (!open(key, row.match_key)) continue;
      entries.push(finish({
        key, kind: 'merge', subject: row.name, labels: [subjectOf(row), subjectOf(lead)],
        // The tracks that would move.
        totalTracks: row.tracks,
        outcomes: [{ id: 'merge', label: 'One label' }, { id: 'keep', label: 'Two labels' }],
      }));
    }
  }

  // A publisher credit that leaves its release with no label.
  for (const publisher of await lonePublisherNames(db)) {
    const key = `label:${publisher.key}`;
    if (!open(key, publisher.key) || byKey.has(publisher.key)) continue;
    entries.push(finish({
      key, kind: 'label', subject: publisher.part,
      labels: [{ id: null, name: publisher.part, releases: publisher.releases, tracks: publisher.tracks, mbid: null, mbType: null }],
      reason: `${plural(publisher.releases, 'release')} with no label besides`,
      totalTracks: publisher.tracks,
      outcomes: [{ id: 'label', label: 'A label' }, { id: 'keep', label: 'A publisher' }],
    }));
  }

  return entries.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.totalTracks - a.totalTracks || a.subject.localeCompare(b.subject));
}

// ─── What an answer changes ─────────────────────────────────────────────────

interface DecisionRow {
  outcome: LabelCreditOutcome;
  label_id: string | null;
  source: 'review' | 'musicbrainz';
  parts: string[] | null;
}

interface Plan {
  decision: LabelReviewDecisionKind;
  names: string[];
  /** Name decisions to write: null removes one. */
  names_to_set: Map<string, DecisionRow | null>;
  /** A MusicBrainz id review gives a label. */
  mbid?: { labelId: string; mbid: string };
  trackIds: string[];
}

/** The match keys that lead to a label: its own and the names merged into it. */
async function keysOf(db: Pool | PoolClient, labelId: string, matchKey: string): Promise<string[]> {
  const { rows } = await db.query<{ match_key: string }>('SELECT match_key FROM label_name_decisions WHERE label_id = $1::uuid', [labelId]);
  return [...new Set([matchKey, ...rows.map((row) => row.match_key)])];
}

async function labelTrackIds(db: Pool | PoolClient, labelIds: string[]): Promise<string[]> {
  const { rows } = await db.query<{ track_id: string }>(
    'SELECT DISTINCT track_id FROM track_label_credits WHERE label_id = ANY($1::uuid[])', [labelIds]);
  return rows.map((row) => row.track_id);
}

async function publisherTrackIds(db: Pool | PoolClient, key: string): Promise<string[]> {
  const { rows } = await db.query<{ track_id: string; part: string }>(
    `SELECT track_id, part FROM track_label_credits WHERE outcome = 'publisher'`);
  return [...new Set(rows.filter((row) => labelMatchKey(row.part) === key).map((row) => row.track_id))];
}

const review = (outcome: LabelCreditOutcome, labelId: string | null = null, parts: string[] | null = null): DecisionRow =>
  ({ outcome, label_id: labelId, source: 'review', parts });

/** What an outcome of an entry would change; null for an answer that changes nothing (it is only logged). */
async function planFor(db: Pool | PoolClient, entry: LabelReviewEntry, outcomeId: string): Promise<Plan> {
  if (!entry.outcomes.some((outcome) => outcome.id === outcomeId)) {
    throw new LabelReviewError('That is not an answer to this question', 'UNKNOWN_OUTCOME');
  }
  const [first, second] = entry.labels;
  const keyOf = (subject: LabelReviewSubject) => labelMatchKey(subject.name);
  const names_to_set = new Map<string, DecisionRow | null>();
  const tracksOf = async () => first.id ? labelTrackIds(db, entry.labels.flatMap((label) => label.id ? [label.id] : [])) : publisherTrackIds(db, labelMatchKey(entry.subject));
  const storedKey = async (labelId: string) =>
    (await db.query<{ match_key: string }>('SELECT match_key FROM labels WHERE id = $1::uuid', [labelId])).rows[0]?.match_key ?? null;

  if (outcomeId === 'keep') {
    if (entry.kind === 'split') {
      // One label: "a label" on the whole name keeps it whole, even once the library knows its parts as labels.
      const key = (await storedKey(first.id!)) ?? keyOf(first);
      names_to_set.set(key, review('label'));
      return { decision: 'kept', names: [first.name], names_to_set, trackIds: await tracksOf() };
    }
    const decision: LabelReviewDecisionKind = entry.kind === 'publisher' ? 'label' : entry.kind === 'label' ? 'publisher' : 'dismissed';
    return { decision, names: entry.labels.map((label) => label.name), names_to_set, trackIds: [] };
  }
  switch (entry.kind) {
    case 'split': {
      const key = (await storedKey(first.id!)) ?? keyOf(first);
      names_to_set.set(key, review('label', null, entry.splitInto!));
      return { decision: 'split', names: [first.name, ...entry.splitInto!], names_to_set, trackIds: await tracksOf() };
    }
    case 'merge':
    case 'musicbrainz-name': {
      if (outcomeId === 'identify') {
        return {
          decision: 'merged', names: [first.name, entry.musicBrainz!.name], names_to_set,
          mbid: { labelId: first.id!, mbid: entry.musicBrainz!.mbid }, trackIds: [],
        };
      }
      // Into the label MusicBrainz knows, else the bigger.
      const into = second;
      const fromKey = (await storedKey(first.id!)) ?? keyOf(first);
      for (const key of await keysOf(db, first.id!, fromKey)) names_to_set.set(key, review('label', into.id));
      return { decision: 'merged', names: [first.name, into.name], names_to_set, trackIds: await labelTrackIds(db, [first.id!]) };
    }
    case 'publisher': {
      const key = (await storedKey(first.id!)) ?? keyOf(first);
      for (const name of await keysOf(db, first.id!, key)) names_to_set.set(name, review('publisher'));
      return { decision: 'publisher', names: [first.name], names_to_set, trackIds: await tracksOf() };
    }
    case 'label': {
      names_to_set.set(labelMatchKey(entry.subject), review('label'));
      return { decision: 'label', names: [entry.subject], names_to_set, trackIds: await tracksOf() };
    }
  }
}

// ─── Preview ────────────────────────────────────────────────────────────────

const RELEASES_NAMED = 5;

/** The label pages an answer changes, before and after, from the same plan the sync runs. */
async function previewPlan(db: Pool, plan: Plan): Promise<LabelPagePreview[]> {
  if (!plan.trackIds.length && !plan.mbid) return [];
  const context = await loadLabelPlanContext(db);
  const after = new Map<string, NameDecision>(context.decisions);
  for (const [key, row] of plan.names_to_set) {
    if (row) after.set(key, { outcome: row.outcome, labelId: row.label_id, source: row.source, parts: row.parts });
    else after.delete(key);
  }
  const { rows: tracks } = await db.query<{ id: string; source: string[]; release: string; title: string }>(`
    SELECT t.id, ${SOURCE_SQL} AS source, COALESCE(t.album_id::text, t.id) AS release, COALESCE(a.title, t.album, t.title, '') AS title
    FROM tracks t LEFT JOIN albums a ON a.id = t.album_id
    WHERE t.id = ANY($1::text[])`, [plan.trackIds]);
  const labels = (await db.query<{ id: string; name: string; match_key: string }>('SELECT id, name, match_key FROM labels')).rows;
  const idByKey = new Map(labels.map((label) => [label.match_key, label.id]));
  const nameById = new Map(labels.map((label) => [label.id, label.name]));

  // Pages: a label id, or "new:<key>" for one the answer makes.
  const pageNames = new Map<string, string>();
  const releasesFor = (decisions: Map<string, NameDecision>) => {
    const pages = new Map<string, Map<string, string>>();
    for (const track of tracks) {
      for (const credit of planTrackCredits(track.source ?? [], context.knownKeys, decisions)) {
        if (credit.outcome !== 'label') continue;
        const id = credit.labelId ?? idByKey.get(credit.key) ?? `new:${credit.key}`;
        if (!pageNames.has(id)) pageNames.set(id, nameById.get(id) ?? credit.part);
        const releases = pages.get(id) ?? new Map<string, string>();
        releases.set(track.release, track.title);
        pages.set(id, releases);
      }
    }
    return pages;
  };
  // Before: what the pages show now (the stored credits). The parser may already read some of
  // these tracks differently (it learned a label's name since), and the answer's sync rebuilds
  // them with today's rules, so the after side is what the pages will show.
  const releaseOf = new Map(tracks.map((track) => [track.id, track]));
  const before = new Map<string, Map<string, string>>();
  const { rows: stored } = await db.query<{ track_id: string; label_id: string }>(`
    SELECT DISTINCT track_id, label_id::text AS label_id FROM track_label_credits
    WHERE track_id = ANY($1::text[]) AND outcome = 'label' AND label_id IS NOT NULL`, [plan.trackIds]);
  for (const row of stored) {
    const track = releaseOf.get(row.track_id);
    if (!track) continue;
    if (!pageNames.has(row.label_id)) pageNames.set(row.label_id, nameById.get(row.label_id) ?? '');
    const releases = before.get(row.label_id) ?? new Map<string, string>();
    releases.set(track.release, track.title);
    before.set(row.label_id, releases);
  }
  const afterPages = releasesFor(after);
  const ids = [...new Set([...before.keys(), ...afterPages.keys()])];
  const existing = ids.filter((id) => !id.startsWith('new:'));
  // Their releases the answer doesn't touch.
  const untouched = new Map<string, Set<string>>();
  if (existing.length) {
    const { rows } = await db.query<{ label_id: string; release: string }>(`
      SELECT DISTINCT c.label_id, COALESCE(t.album_id::text, t.id) AS release
      FROM track_label_credits c JOIN tracks t ON t.id = c.track_id
      WHERE c.label_id = ANY($1::uuid[]) AND NOT (c.track_id = ANY($2::text[]))`, [existing, plan.trackIds]);
    for (const row of rows) untouched.set(row.label_id, (untouched.get(row.label_id) ?? new Set()).add(row.release));
  }

  const pages: LabelPagePreview[] = ids.map((id) => {
    const kept = untouched.get(id) ?? new Set<string>();
    const was = before.get(id) ?? new Map<string, string>();
    const now = afterPages.get(id) ?? new Map<string, string>();
    const beforeSet = new Set([...kept, ...was.keys()]);
    const afterSet = new Set([...kept, ...now.keys()]);
    const added = [...now].filter(([release]) => !beforeSet.has(release)).map(([, title]) => title);
    const removed = [...was].filter(([release]) => !afterSet.has(release)).map(([, title]) => title);
    const isNew = id.startsWith('new:');
    const status: LabelPagePreview['status'] = isNew && afterSet.size ? 'new'
      : beforeSet.size && !afterSet.size ? 'removed'
        : added.length || removed.length ? 'changed' : 'unchanged';
    return {
      labelId: isNew ? null : id,
      name: pageNames.get(id) ?? '',
      status,
      releasesBefore: beforeSet.size,
      releases: afterSet.size,
      added: [...new Set(added)].slice(0, RELEASES_NAMED),
      removed: [...new Set(removed)].slice(0, RELEASES_NAMED),
    };
  });
  if (plan.mbid && !pages.some((page) => page.labelId === plan.mbid!.labelId)) {
    const releases = (await db.query<{ n: number }>(`
      SELECT count(DISTINCT COALESCE(t.album_id::text, t.id))::int AS n
      FROM track_label_credits c JOIN tracks t ON t.id = c.track_id WHERE c.label_id = $1::uuid`, [plan.mbid.labelId])).rows[0]?.n ?? 0;
    pages.push({ labelId: plan.mbid.labelId, name: nameById.get(plan.mbid.labelId) ?? '', status: 'changed', releasesBefore: releases, releases, added: [], removed: [] });
  }
  const order = { removed: 0, new: 1, changed: 2, unchanged: 3 };
  // Co-labels on the same releases stay as they are: not worth a line.
  return pages.filter((page) => page.status !== 'unchanged').sort((a, b) => order[a.status] - order[b.status] || b.releases - a.releases);
}

async function findEntry(db: Pool, key: string): Promise<LabelReviewEntry | null> {
  return (await getLabelReviewEntries(db)).find((entry) => entry.key === key) ?? null;
}

export async function getLabelReviewPreview(db: Pool, key: string): Promise<LabelReviewPreview | null> {
  const entry = await findEntry(db, key);
  if (!entry) return null;
  const outcomes = [];
  for (const outcome of entry.outcomes) {
    outcomes.push({ id: outcome.id, pages: await previewPlan(db, await planFor(db, entry, outcome.id)) });
  }
  return { key: entry.key, signature: entry.signature, outcomes };
}

// ─── Decide and undo ────────────────────────────────────────────────────────

interface Changes {
  /** The name decisions before the answer, by match key (null: none). */
  before: Record<string, DecisionRow | null>;
  after: Record<string, DecisionRow | null>;
  mbid?: { labelId: string; mbid: string; before: { mbid: string | null; source: string | null } };
  trackIds: string[];
}

async function writeNameDecisions(client: PoolClient, rows: Record<string, DecisionRow | null>) {
  for (const [key, row] of Object.entries(rows)) {
    if (!row) {
      await client.query('DELETE FROM label_name_decisions WHERE match_key = $1', [key]);
      continue;
    }
    // A label merged into may be gone since (undo after its own merge): then the name stands alone.
    const labelId = row.label_id && (await client.query('SELECT 1 FROM labels WHERE id = $1::uuid', [row.label_id])).rowCount ? row.label_id : null;
    await client.query(`
      INSERT INTO label_name_decisions (match_key, outcome, label_id, source, parts) VALUES ($1, $2, $3::uuid, $4, $5::text[])
      ON CONFLICT (match_key) DO UPDATE SET outcome = EXCLUDED.outcome, label_id = EXCLUDED.label_id, source = EXCLUDED.source,
        parts = EXCLUDED.parts, decided_at = NOW()`,
    [key, row.outcome, labelId, row.source, row.parts]);
  }
}

async function markStale(client: PoolClient, trackIds: string[]) {
  if (trackIds.length) await client.query('UPDATE tracks SET label_credits_version = NULL WHERE id = ANY($1::text[])', [trackIds]);
}

export async function decideLabelReview(db: Pool, input: { key: string; signature: string; outcomeId: string; userId: string | null }): Promise<{ decisionId: string }> {
  const entry = await findEntry(db, input.key);
  if (!entry) throw new LabelReviewError('This question is no longer in the queue', 'GONE');
  if (entry.signature !== input.signature) throw new LabelReviewError('The library changed since this question was shown; look again', 'STALE');
  const plan = await planFor(db, entry, input.outcomeId);
  const client = await db.connect();
  let decisionId: string;
  try {
    await client.query('BEGIN');
    const keys = [...plan.names_to_set.keys()];
    const current = new Map((await client.query<DecisionRow & { match_key: string }>(
      'SELECT match_key, outcome, label_id::text AS label_id, source, parts FROM label_name_decisions WHERE match_key = ANY($1::text[]) FOR UPDATE',
      [keys])).rows.map((row) => [row.match_key, { outcome: row.outcome, label_id: row.label_id, source: row.source, parts: row.parts }]));
    const changes: Changes = {
      before: Object.fromEntries(keys.map((key) => [key, current.get(key) ?? null])),
      after: Object.fromEntries(plan.names_to_set),
      trackIds: plan.trackIds,
    };
    await writeNameDecisions(client, changes.after);
    if (plan.mbid) {
      const label = (await client.query<{ mbid: string | null; mbid_source: string | null }>(
        'SELECT mbid::text AS mbid, mbid_source FROM labels WHERE id = $1::uuid FOR UPDATE', [plan.mbid.labelId])).rows[0];
      if (!label) throw new LabelReviewError('That label is gone', 'GONE');
      changes.mbid = { ...plan.mbid, before: { mbid: label.mbid, source: label.mbid_source } };
      await client.query(`UPDATE labels SET mbid = $2::uuid, mbid_source = 'review', mbid_checked_at = NOW(), mb_suggestion = NULL,
        info_read_at = NULL WHERE id = $1::uuid`, [plan.mbid.labelId, plan.mbid.mbid]);
    }
    await markStale(client, plan.trackIds);
    decisionId = (await client.query<{ id: string }>(`
      INSERT INTO label_review_decisions (entry_key, kind, decision, signature, names, changes, decided_by)
      VALUES ($1, $2, $3, $4, $5::text[], $6::jsonb, $7::uuid) RETURNING id`,
    [entry.key, entry.kind, plan.decision, entry.signature, plan.names, JSON.stringify(changes), input.userId])).rows[0].id;
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (plan.trackIds.length) await syncLabelCredits(db);
  return { decisionId };
}

export async function getRecentLabelReviewDecisions(db: Pool): Promise<LabelReviewDecision[]> {
  const { rows } = await db.query<{ id: string; entry_key: string; kind: LabelReviewKind; decision: LabelReviewDecisionKind; names: string[]; created_at: Date }>(`
    SELECT id, entry_key, kind, decision, names, created_at FROM label_review_decisions
    WHERE created_at > NOW() - make_interval(days => $1) ORDER BY created_at DESC LIMIT 100`, [LABEL_REVIEW_UNDO_DAYS]);
  return rows.map((row) => ({
    id: row.id, key: row.entry_key, kind: row.kind, decision: row.decision, names: row.names,
    decidedAt: new Date(row.created_at).toISOString(),
    undoableUntil: new Date(new Date(row.created_at).getTime() + LABEL_REVIEW_UNDO_DAYS * 86_400_000).toISOString(),
  }));
}

/** Puts back what an answer changed, and asks the question again. */
export async function undoLabelReviewDecision(db: Pool, id: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new LabelReviewError('No such decision', 'GONE');
  const client = await db.connect();
  let trackIds: string[] = [];
  try {
    await client.query('BEGIN');
    const row = (await client.query<{ changes: Changes; created_at: Date }>(
      `SELECT changes, created_at FROM label_review_decisions WHERE id = $1::uuid FOR UPDATE`, [id])).rows[0];
    if (!row) throw new LabelReviewError('No such decision', 'GONE');
    if (Date.now() - new Date(row.created_at).getTime() > LABEL_REVIEW_UNDO_DAYS * 86_400_000) {
      throw new LabelReviewError(`Decisions can be undone for ${LABEL_REVIEW_UNDO_DAYS} days`, 'TOO_OLD');
    }
    const changes = row.changes;
    const keys = Object.keys(changes.before);
    // A later answer about the same names would be undone with it: that one first.
    const later = keys.length ? (await client.query(`
      SELECT 1 FROM label_review_decisions
      WHERE created_at > $1 AND id <> $2::uuid AND changes->'before' ?| $3::text[] LIMIT 1`, [row.created_at, id, keys])).rowCount : 0;
    if (later) throw new LabelReviewError('A later decision changed the same labels; undo that one first', 'LATER_DECISION');
    await writeNameDecisions(client, changes.before);
    if (changes.mbid) {
      await client.query(`UPDATE labels SET mbid = $2::uuid, mbid_source = $3, info_read_at = NULL
        WHERE id = $1::uuid AND mbid = $4::uuid AND mbid_source = 'review'`,
      [changes.mbid.labelId, changes.mbid.before.mbid, changes.mbid.before.source, changes.mbid.mbid]);
    }
    trackIds = changes.trackIds ?? [];
    await markStale(client, trackIds);
    await client.query('DELETE FROM label_review_decisions WHERE id = $1::uuid', [id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (trackIds.length) await syncLabelCredits(db);
}
