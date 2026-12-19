/**
 * What an AI playlist recipe can carry beyond the sound and styles (#325):
 * seed songs and artists (their measured sound becomes the target), excluded
 * artists, and required tags ("christmas music": the song's own file tag, or
 * its title or album naming it; an artist's tag says nothing about a song:
 * Sinatra is tagged christmas, "The Brooklyn Bridge" isn't Christmas music).
 * The AI finds the ids and tag keys with the playlist tools; the engine
 * still picks and orders the songs.
 */
import type { Pool, PoolClient } from 'pg';
import { tagKey } from './genreTaxonomy/data';
import { christmasExclusionCondition } from '../utils/seasonalFilter';

type Db = Pool | PoolClient;

export interface RecipeGrounding {
  seedTrackIds: string[];
  seedArtistIds: string[];
  excludeArtistIds: string[];
  /** Tag keys (tagKey), at least one of which a track must carry. */
  requiredTags: string[];
}

export const MAX_SEED_TRACKS = 10;
export const MAX_SEED_ARTISTS = 5;
export const MAX_EXCLUDED_ARTISTS = 20;
export const MAX_REQUIRED_TAGS = 5;
/** search_tags lists artists' tags from this weight on (Last.fm's top tags are 1, a passing mention 0.01). */
export const ARTIST_TAG_MIN_WEIGHT = 0.2;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const listOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value == null ? [] : [value])
    .map(item => (typeof item === 'object' && item && 'id' in item ? (item as { id: unknown }).id : item))
    .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
    .map(item => String(item).trim())
    .filter(Boolean);

/** The grounding a concept asks for, cleaned up (shape only: ids are checked by resolveGrounding); null when none. */
export function groundingOf(concept: {
  seed_tracks?: unknown; seed_artists?: unknown; exclude_artists?: unknown; required_tags?: unknown;
}): RecipeGrounding | null {
  const unique = (items: string[], max: number) => [...new Set(items)].slice(0, max);
  const grounding: RecipeGrounding = {
    seedTrackIds: unique(listOf(concept.seed_tracks).filter(id => id.length <= 1000), MAX_SEED_TRACKS),
    seedArtistIds: unique(listOf(concept.seed_artists).filter(id => UUID.test(id)), MAX_SEED_ARTISTS),
    excludeArtistIds: unique(listOf(concept.exclude_artists).filter(id => UUID.test(id)), MAX_EXCLUDED_ARTISTS),
    requiredTags: unique(listOf(concept.required_tags).map(tag => tagKey(tag.slice(0, 100))).filter(Boolean), MAX_REQUIRED_TAGS),
  };
  return hasGrounding(grounding) ? grounding : null;
}

export function hasGrounding(grounding: RecipeGrounding | null | undefined): grounding is RecipeGrounding {
  return !!grounding && (grounding.seedTrackIds.length + grounding.seedArtistIds.length
    + grounding.excludeArtistIds.length + grounding.requiredTags.length) > 0;
}

/** Keeps only the ids the library has (an AI may invent one); null when nothing is left. */
export async function resolveGrounding(db: Db, grounding: RecipeGrounding | null): Promise<RecipeGrounding | null> {
  if (!grounding) return null;
  const [tracks, artists] = await Promise.all([
    grounding.seedTrackIds.length
      ? db.query('SELECT id FROM tracks WHERE id = ANY($1::text[])', [grounding.seedTrackIds])
      : Promise.resolve({ rows: [] as Array<{ id: string }> }),
    grounding.seedArtistIds.length + grounding.excludeArtistIds.length
      ? db.query('SELECT id::text AS id FROM artists WHERE id = ANY($1::uuid[])', [[...grounding.seedArtistIds, ...grounding.excludeArtistIds]])
      : Promise.resolve({ rows: [] as Array<{ id: string }> }),
  ]);
  const knownTracks = new Set(tracks.rows.map(r => String(r.id)));
  const knownArtists = new Set(artists.rows.map(r => String(r.id)));
  const excluded = grounding.excludeArtistIds.filter(id => knownArtists.has(id));
  const resolved: RecipeGrounding = {
    seedTrackIds: grounding.seedTrackIds.filter(id => knownTracks.has(id)),
    // An artist both seeded and excluded is excluded.
    seedArtistIds: grounding.seedArtistIds.filter(id => knownArtists.has(id) && !excluded.includes(id)),
    excludeArtistIds: excluded,
    requiredTags: grounding.requiredTags,
  };
  return hasGrounding(resolved) ? resolved : null;
}

/** "christmas music" → a case-insensitive whole-word pattern for titles: `\mchristmas music\M`. */
export function tagTitlePattern(tags: string[]): string | null {
  const words = tags
    .map(tag => tag.replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(word => word.length >= 3);
  if (!words.length) return null;
  return `\\m(${words.map(word => word.replace(/ /g, '\\s+')).join('|')})\\M`;
}

/**
 * SQL that a track (alias `t`) carries one of the tags: the file's own tag,
 * or a title or album naming it. `tagsParam` binds the tag keys (text[]),
 * `patternParam` the title pattern (text, or null for none).
 */
export function requiredTagsSql(tagsParam: string, patternParam: string): string {
  return `(EXISTS (SELECT 1 FROM track_tags rt WHERE rt.track_id = t.id AND rt.tag_key = ANY(${tagsParam}::text[]))
    OR (${patternParam}::text IS NOT NULL AND (t.title ~* ${patternParam}::text OR COALESCE(t.album, '') ~* ${patternParam}::text)))`;
}

/** SQL that a track (alias `t`) is not by one of the artists, nor by a collaboration with one of them. */
export function excludedArtistsSql(artistsParam: string): string {
  return `NOT (t.artist_id IS NOT NULL AND (t.artist_id = ANY(${artistsParam}::uuid[])
    OR EXISTS (SELECT 1 FROM artist_collab_members xc WHERE xc.collab_id = t.artist_id AND xc.member_id = ANY(${artistsParam}::uuid[]))))`;
}

/**
 * Appends the grounding's hard filters (excluded artists, required tags) to
 * `where`, binding values through `bind` (returns "$n"). Seeds are not
 * filters: they set the sound and join the candidates.
 */
export function groundingFilters(grounding: RecipeGrounding | null | undefined, bind: (value: unknown) => string): string[] {
  if (!grounding) return [];
  const where: string[] = [];
  if (grounding.excludeArtistIds.length) where.push(excludedArtistsSql(bind(grounding.excludeArtistIds)));
  if (grounding.requiredTags.length) {
    where.push(requiredTagsSql(bind(grounding.requiredTags), bind(tagTitlePattern(grounding.requiredTags))));
  }
  return where;
}

/** The seeds' measured sound: their 8 numbers and embedding, averaged, plus the tracks that make it. */
export interface SeedSound {
  vectorStr: string;
  embeddingStr: string | null;
  /** The seed songs and up to SEED_ARTIST_TRACKS of each seed artist's analysed tracks. */
  trackIds: string[];
}

const SEED_ARTIST_TRACKS = 40;

export async function seedSound(db: Db, grounding: RecipeGrounding | null): Promise<SeedSound | null> {
  if (!grounding || grounding.seedTrackIds.length + grounding.seedArtistIds.length === 0) return null;
  const rows = (await db.query(`
    WITH seeds AS (
      SELECT t.id FROM tracks t WHERE t.id = ANY($1::text[])
      UNION
      SELECT x.id FROM unnest($2::uuid[]) AS a(id)
      CROSS JOIN LATERAL (
        SELECT t.id FROM tracks t JOIN track_features tf ON tf.track_id = t.id
        WHERE t.artist_id = a.id AND tf.is_simulated = FALSE AND tf.acoustic_vector_8d IS NOT NULL
        ORDER BY COALESCE(t.play_count, 0) DESC, t.id
        LIMIT ${SEED_ARTIST_TRACKS}
      ) x
    )
    SELECT s.id, tf.acoustic_vector_8d::text AS v8, tf.embedding_vector::text AS emb
    FROM seeds s JOIN track_features tf ON tf.track_id = s.id
    WHERE tf.is_simulated = FALSE AND tf.acoustic_vector_8d IS NOT NULL`,
  [grounding.seedTrackIds, grounding.seedArtistIds])).rows as Array<{ id: string; v8: string; emb: string | null }>;
  if (!rows.length) return null;
  const mean = (vectors: number[][]) => {
    const sum = new Array(vectors[0].length).fill(0);
    for (const v of vectors) v.forEach((x, i) => { sum[i] += x; });
    return sum.map(x => x / vectors.length);
  };
  const v8 = rows.map(r => JSON.parse(r.v8) as number[]).filter(v => v.length === 8 && v.every(Number.isFinite));
  if (!v8.length) return null;
  const embeddings = rows.map(r => (r.emb ? JSON.parse(r.emb) as number[] : null)).filter((v): v is number[] => !!v && v.length > 0);
  let embeddingStr: string | null = null;
  if (embeddings.length) {
    const sameLength = embeddings.filter(v => v.length === embeddings[0].length);
    const m = mean(sameLength);
    const n = Math.sqrt(m.reduce((a, x) => a + x * x, 0));
    if (n > 0) embeddingStr = `[${m.map(x => x / n).join(',')}]`;
  }
  return { vectorStr: `[${mean(v8).join(',')}]`, embeddingStr, trackIds: rows.map(r => String(r.id)) };
}

/** For the log and the thin-request answer: "tagged christmas or xmas". */
export function describeTags(tags: string[]): string | null {
  if (!tags.length) return null;
  const quoted = tags.slice(0, 3);
  return `tagged ${quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`}`;
}

/**
 * A required tag that asks for Christmas music itself: christmas, xmas or
 * noel as a whole word ("christmas", "christmas music", "xmas songs").
 * "holiday" alone doesn't count ("billie holiday", Madonna's "Holiday").
 */
export function isChristmasTag(tag: string): boolean {
  return /(^|[^\p{L}])(christmas|xmas|noel)([^\p{L}]|$)/iu.test(tag);
}

/**
 * The out-of-season Christmas filter for a recipe's candidates (null: no
 * filter). Lifted only when a required tag asks for Christmas music: every
 * track must then carry that tag, so nothing unrelated gets in. Other tags
 * and seed artists keep it; a seed song that is Christmas music may still
 * appear, but only that song.
 */
export function seasonalFilterFor(
  grounding: RecipeGrounding | null | undefined,
  bind: (value: unknown) => string,
  now: Date = new Date(),
): string | null {
  const condition = christmasExclusionCondition('t', now);
  if (!condition) return null;
  if (grounding?.requiredTags.some(isChristmasTag)) return null;
  if (grounding?.seedTrackIds.length) return `(t.id = ANY(${bind(grounding.seedTrackIds)}::text[]) OR ${condition})`;
  return condition;
}
