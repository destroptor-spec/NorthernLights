import type { Pool } from 'pg';
import { initDB } from '../database';
import {
  LABEL_PARSER_VERSION, labelDictionary, labelMatchKey, parseLabelCredits,
  type LabelCreditOutcome, type LabelCreditRule,
} from '../../shared/labelCredits';

/**
 * Record labels from the files (docs/record-labels.md, section 1): every
 * label value a track carries becomes credits in track_label_credits, and
 * every label credit a row in labels, one per match key. Files only: no
 * provider is asked, so labels work with none connected.
 *
 * A track is rebuilt when its label values differ from the ones its credits
 * were built from (a rescan, the background re-read) or the rules changed
 * (LABEL_PARSER_VERSION). Batches lock their tracks, so a scan writing the
 * same track waits rather than racing.
 */

const BATCH = 1000;
/** A run may wait at most this long behind a stream of requests (the re-read asks after every batch). */
const MAX_WAIT_MS = 60_000;

/** The values a track's credits come from: every label value once the file was read again (version 6), else the first label. */
export const SOURCE_SQL = `COALESCE(t.labels, CASE WHEN t.label IS NULL THEN '{}'::text[] ELSE ARRAY[t.label] END)`;
const STALE_SQL = `(t.label_credits_version IS DISTINCT FROM $1::smallint OR t.label_credits_from IS DISTINCT FROM ${SOURCE_SQL})`;

const log = (message: string) => console.log(`[Labels] ${message}`);

export interface NameDecision {
  outcome: LabelCreditOutcome;
  labelId: string | null;
  source?: 'review' | 'musicbrainz';
  /** A name review split into these labels. */
  parts?: string[] | null;
}

interface PlannedCredit {
  raw: string;
  part: string;
  outcome: LabelCreditOutcome;
  rule: LabelCreditRule | 'review' | 'musicbrainz';
  key: string;
  /** A label a review merged this name into. */
  labelId: string | null;
}

/** The credits for one track's values, with the review's calls on names applied; one credit per label. */
export function planTrackCredits(
  values: readonly string[],
  knownKeys: ReadonlySet<string>,
  decisions: ReadonlyMap<string, NameDecision>,
): PlannedCredit[] {
  const planned: PlannedCredit[] = [];
  const seen = new Set<string>();
  // A name review answer on a whole tag value stands before the parser: a split gives the parts
  // named, and "a label" ("One label" on a split question) keeps it whole, even once the library
  // knows its parts as labels of their own. An answer on a piece the parser made stands for that piece.
  const credits = values.flatMap((value) => {
    const parsed = parseLabelCredits([value], { knownKeys });
    const whole = typeof value === 'string' ? decisions.get(labelMatchKey(value)) : undefined;
    const raw = typeof value === 'string' ? value.replace(/\u0000/g, ';').trim() : '';
    if (whole?.parts?.length) {
      return whole.parts.map((part) => ({ raw, part, outcome: 'label' as const, rule: 'tag' as LabelCreditRule, split: true }));
    }
    const keptWhole = whole && whole.outcome === 'label' && whole.source === 'review' && !whole.labelId;
    if (keptWhole && !(parsed.length === 1 && labelMatchKey(parsed[0].part) === labelMatchKey(value))) {
      return [{ raw, part: raw, outcome: 'label' as const, rule: 'tag' as LabelCreditRule, split: true }];
    }
    return parsed.flatMap((credit) => {
      const parts = credit.outcome === 'label' ? decisions.get(labelMatchKey(credit.part))?.parts : null;
      return parts?.length ? parts.map((part) => ({ ...credit, part, split: true })) : [{ ...credit, split: false }];
    });
  });
  for (const credit of credits) {
    const key = labelMatchKey(credit.part);
    const decision = decisions.get(key);
    const outcome = decision?.outcome ?? credit.outcome;
    const entry: PlannedCredit = {
      raw: credit.raw,
      part: credit.part,
      outcome,
      rule: credit.split ? 'review'
        : decision && (decision.outcome !== credit.outcome || decision.labelId)
          ? (decision.source === 'musicbrainz' ? 'musicbrainz' : 'review')
          : credit.rule,
      key,
      labelId: outcome === 'label' ? decision?.labelId ?? null : null,
    };
    const identity = `${outcome}:${entry.labelId ?? key}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    planned.push(entry);
  }
  return planned;
}

export interface LabelPlanContext {
  /** The library's own labels, for telling names run together apart. */
  knownKeys: Set<string>;
  decisions: Map<string, NameDecision>;
}

/** What planTrackCredits needs from the library: its label names and the calls on them. */
export async function loadLabelPlanContext(db: Pool): Promise<LabelPlanContext> {
  const values = (await db.query<{ v: string }>(`SELECT DISTINCT v FROM tracks t, unnest(${SOURCE_SQL}) AS v`)).rows.map((row) => row.v);
  const decisions = new Map<string, NameDecision>(
    (await db.query<{ match_key: string; outcome: LabelCreditOutcome; label_id: string | null; source: 'review' | 'musicbrainz'; parts: string[] | null }>(
      'SELECT match_key, outcome, label_id, source, parts FROM label_name_decisions')).rows
      .map((row) => [row.match_key, { outcome: row.outcome, labelId: row.label_id, source: row.source, parts: row.parts }]));
  return { knownKeys: labelDictionary(values), decisions };
}

export interface LabelSyncResult { tracks: number; labels: number; removed: number }

/** Rebuilds the label credits of every track whose values or rules changed, then names and tidies the labels. */
export async function syncLabelCredits(db: Pool): Promise<LabelSyncResult> {
  const started = Date.now();
  let tracks = 0;
  const touched = new Set<string>();
  const stale = await db.query(`SELECT 1 FROM tracks t WHERE ${STALE_SQL} LIMIT 1`, [LABEL_PARSER_VERSION]);
  if (stale.rowCount) {
    const { knownKeys, decisions } = await loadLabelPlanContext(db);

    let after = '';
    for (;;) {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ id: string; source: string[]; catalog_number: string | null }>(
          `SELECT t.id, ${SOURCE_SQL} AS source, t.catalog_number FROM tracks t
            WHERE t.id > $2 AND ${STALE_SQL}
            ORDER BY t.id LIMIT $3
            FOR UPDATE OF t`,
          [LABEL_PARSER_VERSION, after, BATCH]);
        if (!rows.length) {
          await client.query('COMMIT');
          break;
        }
        after = rows[rows.length - 1].id;

        const plans = rows.map((row) => ({ row, credits: planTrackCredits(row.source ?? [], knownKeys, decisions) }));
        // New labels, named by their first spelling here (renamed below to the most common one).
        const newNames = new Map<string, string>();
        for (const { credits } of plans) {
          for (const credit of credits) {
            if (credit.outcome === 'label' && !credit.labelId && !newNames.has(credit.key)) newNames.set(credit.key, credit.part);
          }
        }
        const keys = [...newNames.keys()];
        const labelIds = new Map<string, string>();
        if (keys.length) {
          await client.query(
            `INSERT INTO labels (name, match_key) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (match_key) DO NOTHING`,
            [keys.map((key) => newNames.get(key)!), keys]);
          // Locked so a purge can't remove one before its credits land.
          const found = await client.query<{ id: string; match_key: string }>(
            'SELECT id, match_key FROM labels WHERE match_key = ANY($1::text[]) FOR KEY SHARE', [keys]);
          for (const label of found.rows) labelIds.set(label.match_key, label.id);
        }

        const columns = { track: [] as string[], position: [] as number[], raw: [] as string[], part: [] as string[],
          outcome: [] as string[], rule: [] as string[], label: [] as Array<string | null>, catalog: [] as Array<string | null> };
        for (const { row, credits } of plans) {
          const labelCount = credits.filter((credit) => credit.outcome === 'label').length;
          credits.forEach((credit, position) => {
            const labelId = credit.outcome === 'label' ? credit.labelId ?? labelIds.get(credit.key) ?? null : null;
            if (labelId) touched.add(labelId);
            columns.track.push(row.id);
            columns.position.push(position);
            columns.raw.push(credit.raw);
            columns.part.push(credit.part);
            columns.outcome.push(credit.outcome);
            columns.rule.push(credit.rule);
            columns.label.push(labelId);
            // A catalogue number belongs to a label only when the file has one.
            columns.catalog.push(credit.outcome === 'label' && labelCount === 1 ? row.catalog_number : null);
          });
        }
        const trackIds = rows.map((row) => row.id);
        await client.query('DELETE FROM track_label_credits WHERE track_id = ANY($1::text[])', [trackIds]);
        if (columns.track.length) {
          await client.query(
            `INSERT INTO track_label_credits (track_id, position, raw, part, outcome, rule, label_id, catalog_number)
             SELECT * FROM unnest($1::text[], $2::smallint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::uuid[], $8::text[])`,
            [columns.track, columns.position, columns.raw, columns.part, columns.outcome, columns.rule, columns.label, columns.catalog]);
        }
        await client.query(
          `UPDATE tracks t SET label_credits_version = $2, label_credits_from = ${SOURCE_SQL} WHERE t.id = ANY($1::text[])`,
          [trackIds, LABEL_PARSER_VERSION]);
        await client.query('COMMIT');
        tracks += rows.length;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
  }

  if (touched.size) await nameLabels(db, [...touched]);
  const removed = await purgeOrphanedLabels(db);
  if (tracks) log(`Label credits for ${tracks} tracks (${touched.size} labels) in ${Math.round((Date.now() - started) / 100) / 10} s`);
  return { tracks, labels: touched.size, removed };
}

/**
 * Calls each label by the spelling on most of its releases, its own spellings
 * first (its match key): names merged into it, by review or MusicBrainz,
 * don't rename it.
 */
export async function nameLabels(db: Pool, labelIds: string[]): Promise<void> {
  const { rows } = await db.query<{ label_id: string; match_key: string; name: string; part: string; releases: number; tracks: number }>(`
    SELECT c.label_id, l.match_key, l.name, c.part, count(DISTINCT t.album_id)::int AS releases, count(*)::int AS tracks
    FROM track_label_credits c JOIN tracks t ON t.id = c.track_id JOIN labels l ON l.id = c.label_id
    WHERE c.label_id = ANY($1::uuid[])
    GROUP BY c.label_id, l.match_key, l.name, c.part`, [labelIds]);
  type Candidate = typeof rows[number] & { own: boolean };
  // Own spelling, then most releases, then most tracks, then the first alphabetically.
  const rank = (a: Candidate, b: Candidate) =>
    Number(b.own) - Number(a.own) || b.releases - a.releases || b.tracks - a.tracks || (a.part < b.part ? -1 : a.part > b.part ? 1 : 0);
  const best = new Map<string, Candidate>();
  for (const row of rows) {
    const candidate = { ...row, own: labelMatchKey(row.part) === row.match_key };
    const current = best.get(row.label_id);
    if (!current || rank(candidate, current) < 0) best.set(row.label_id, candidate);
  }
  const renamed = [...best.values()].filter((row) => row.part !== row.name);
  if (!renamed.length) return;
  await db.query(`UPDATE labels l SET name = r.name FROM unnest($1::uuid[], $2::text[]) AS r(id, name) WHERE l.id = r.id`,
    [renamed.map((row) => row.label_id), renamed.map((row) => row.part)]);
}

/** Labels no track credits any more (and no review decision points at). */
export async function purgeOrphanedLabels(db: Pool): Promise<number> {
  const result = await db.query(`
    DELETE FROM labels l
    WHERE NOT EXISTS (SELECT 1 FROM track_label_credits c WHERE c.label_id = l.id)
      AND NOT EXISTS (SELECT 1 FROM label_name_decisions d WHERE d.label_id = l.id)`);
  return result.rowCount ?? 0;
}

let timer: NodeJS.Timeout | null = null;
let firstRequest = 0;
let running: Promise<void> | null = null;
let rerun = false;

/**
 * Brings label credits up to date shortly (debounced): after a scan, after
 * each batch of the background re-read, after tracks were removed, at start.
 */
export function scheduleLabelSync(delayMs = 5000) {
  // Tests run the sync directly; a timer firing mid-suite would race them.
  if (process.env.NODE_ENV === 'test') return;
  const now = Date.now();
  if (!timer) firstRequest = now;
  else clearTimeout(timer);
  const wait = Math.max(0, Math.min(delayMs, firstRequest + MAX_WAIT_MS - now));
  timer = setTimeout(() => {
    timer = null;
    if (running) { rerun = true; return; }
    running = initDB()
      .then((db) => syncLabelCredits(db))
      // Then the MusicBrainz ids of labels on two or more releases, slowly.
      .then(() => import('./labelEnrichment.service').then((m) => m.scheduleLabelIdentityBackfill()))
      .then(() => undefined)
      .catch((error) => console.error('[Labels] Sync failed:', error?.message || error))
      .finally(() => {
        running = null;
        if (rerun) { rerun = false; scheduleLabelSync(); }
      });
  }, wait);
  timer.unref?.();
}
