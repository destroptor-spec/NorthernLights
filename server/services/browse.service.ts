/**
 * Browse: Genre → Style → music (phase 2 of docs/Norsona genre and style
 * redesign.md). Reads only the fused results (track_styles) and the album and
 * artist profiles built from them (album_styles, artist_styles); nothing here
 * loads the whole library.
 */
import type { Pool } from 'pg';
import type {
  AlbumStyleProfile,
  ArtistStyleProfile,
  LabelStyleProfile,
  BrowseCountry,
  BrowseLabel,
  BrowseDecade,
  BrowseDescriptorCount,
  BrowseGenreDetail,
  BrowseGenres,
  BrowseSearchResult,
  BrowseStyleDetail,
  BrowseStyleRef,
  BrowseUnsorted,
  StyleProfileEntry,
} from '../../shared/api/v1';
import { tagKey } from './genreTaxonomy/data';
import { stylesNearStyle } from './genreTaxonomy/centroids';
import { labelMembership, type LabelFilter } from '../database/labels';
import { allLimited } from '../utils/allLimited';

/** Albums and artists on a genre or style page before "more". */
export const BROWSE_PAGE_ENTITIES = 24;
/** A profile lists a genre or style held by at least this share, or among the 3 strongest. */
const PROFILE_MIN_SHARE = 0.2;
const PROFILE_TOP = 3;

/** What a list of tracks, albums or artists is filtered to. */
export interface BrowseFilter {
  genre?: string;
  styleId?: number;
  /** With genre: only tracks in the genre without a style in it. */
  noStyle?: boolean;
  decade?: number;
  /** ISO 3166-1 alpha-2: only tracks from this country (track_origin). */
  country?: string;
  /** By the artists' tags: female or male vocals, and a mood (shared/descriptors.ts). */
  vocals?: string;
  mood?: string;
  /** Tracks without a genre; with tag, only those carrying that genre tag. */
  unsorted?: boolean;
  tag?: string;
}

const styleRef = (row: any): BrowseStyleRef => ({
  id: Number(row.style_id ?? row.id), genre: String(row.genre), name: String(row.name), trackCount: Number(row.tracks),
});

export async function listBrowseGenres(db: Pool, { includeHidden = false } = {}): Promise<BrowseGenres> {
  const [genres, styles, covers, unsorted] = await Promise.all([
    db.query(`
      SELECT g.name, g.hidden, COUNT(*)::int AS tracks
      FROM track_styles ts JOIN taxonomy_genre g ON g.name = ts.genre
      WHERE ts.style_id IS NULL AND ($1 OR NOT g.hidden)
      GROUP BY g.name, g.hidden ORDER BY tracks DESC, g.name`, [includeHidden]),
    db.query(`
      SELECT ts.genre, ts.style_id, s.name, COUNT(*)::int AS tracks
      FROM track_styles ts JOIN style s ON s.id = ts.style_id
      GROUP BY ts.genre, ts.style_id, s.name ORDER BY tracks DESC, s.name`),
    // Covers: the 4 albums most in each genre (by strength, then size), with art.
    db.query(`
      SELECT genre, art_hash FROM (
        SELECT a.genre, art.art_hash,
               ROW_NUMBER() OVER (PARTITION BY a.genre ORDER BY a.strength DESC, a.tracks DESC, a.album_id) AS rank
        FROM album_styles a
        CROSS JOIN LATERAL (
          SELECT t.art_hash FROM tracks t WHERE t.album_id = a.album_id AND COALESCE(t.art_hash, '') <> ''
          ORDER BY t.track_number NULLS LAST LIMIT 1
        ) art
        WHERE a.style_id IS NULL AND a.tracks >= 3
      ) ranked WHERE rank <= 4 ORDER BY genre, rank`),
    getUnsortedCounts(db),
  ]);
  const topStyles = new Map<string, BrowseStyleRef[]>();
  for (const row of styles.rows) {
    const list = topStyles.get(row.genre) || [];
    if (list.length < 3) list.push(styleRef(row));
    topStyles.set(row.genre, list);
  }
  const artwork = new Map<string, string[]>();
  for (const row of covers.rows) artwork.set(row.genre, [...(artwork.get(row.genre) || []), String(row.art_hash)]);
  return {
    genres: genres.rows.map((row: any) => ({
      name: row.name,
      hidden: row.hidden,
      trackCount: row.tracks,
      styles: topStyles.get(row.name) || [],
      artworkIds: artwork.get(row.name) || [],
    })),
    unsorted,
  };
}

/**
 * How many of a genre or style page's queries run at once. For a big genre each may run as a
 * parallel plan with its own shared memory; all nine together ran Postgres out of /dev/shm.
 */
const DETAIL_QUERIES_AT_ONCE = 3;

/**
 * A query over a whole genre's or style's tracks, run without parallel hash joins. With them,
 * Postgres builds each query's hash table in shared memory (/dev/shm): Electronic on dev took
 * about 9 MB per process, three processes a query, so a couple of pages loading at once filled
 * a container's default 64 MB ("could not resize shared memory segment"), whatever
 * DETAIL_QUERIES_AT_ONCE allows. Workers still share the scan, each with its own hash in
 * work_mem (Electronic's countries: 85 ms against 55 ms).
 */
async function selectionQuery(db: Pool, text: string, params: unknown[]) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL enable_parallel_hash = off');
    const result = await client.query(text, params);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function getBrowseGenre(
  db: Pool, genre: string,
  load: { albums: (filter: BrowseFilter) => Promise<BrowseGenreDetail['albums']>; artists: (filter: BrowseFilter) => Promise<BrowseGenreDetail['artists']> },
  narrowing: BrowseNarrowing = {},
): Promise<BrowseGenreDetail | null> {
  const headParams: unknown[] = [genre];
  const headNarrowing = narrowingSql(narrowing, headParams, 'ts.track_id');
  const head = (await selectionQuery(db, `
    SELECT g.name, g.hidden,
           (SELECT COUNT(*) FROM track_styles ts WHERE ts.genre = g.name AND ts.style_id IS NULL)::int AS tracks
           ${headNarrowing ? `, (SELECT COUNT(*) FROM track_styles ts WHERE ts.genre = g.name AND ts.style_id IS NULL${headNarrowing})::int AS selected` : ''}
    FROM taxonomy_genre g WHERE g.name = $1`, headParams)).rows[0];
  if (!head) return null;
  // The narrowing (decade, country, vocals, mood) narrows the styles, albums, artists and labels;
  // the choices it offers (decades, countries, vocals, moods) stay the whole genre's.
  const narrowed = { genre, ...narrowing };
  const styleParams: unknown[] = [genre];
  const styleNarrowing = narrowingSql(narrowing, styleParams, 'ts.track_id');
  const noStyleParams: unknown[] = [genre];
  const noStyleNarrowing = narrowingSql(narrowing, noStyleParams, 'g.track_id');
  const [styles, noStyle, albums, artists, labels, decades, countries, vocals, moods] = await allLimited([
    () => selectionQuery(db, `
      SELECT ts.genre, ts.style_id, s.name, COUNT(*)::int AS tracks
      FROM track_styles ts JOIN style s ON s.id = ts.style_id
      WHERE ts.genre = $1${styleNarrowing} GROUP BY ts.genre, ts.style_id, s.name ORDER BY tracks DESC, s.name`, styleParams),
    () => selectionQuery(db, `
      SELECT COUNT(*)::int AS n FROM track_styles g
      WHERE g.genre = $1 AND g.style_id IS NULL${noStyleNarrowing}
        AND NOT EXISTS (SELECT 1 FROM track_styles s WHERE s.track_id = g.track_id AND s.genre = g.genre AND s.style_id IS NOT NULL)`, noStyleParams),
    () => load.albums(narrowed),
    () => load.artists(narrowed),
    () => browseLabels(db, narrowed),
    () => browseDecades(db, { genre }),
    () => browseCountries(db, { genre }),
    () => browseDescriptors(db, { genre }, 'vocals'),
    () => browseDescriptors(db, { genre }, 'moods'),
  ] as const, DETAIL_QUERIES_AT_ONCE);
  return {
    genre: { name: head.name, hidden: head.hidden, trackCount: head.tracks },
    ...(head.selected !== undefined ? { selectionTrackCount: head.selected } : {}),
    styles: styles.rows.map(styleRef),
    noStyleTrackCount: noStyle.rows[0].n,
    albums,
    artists,
    labels: labels.items,
    labelCount: labels.total,
    decades,
    countries,
    vocals,
    moods,
  };
}

export async function getBrowseStyle(
  db: Pool, styleId: number,
  load: { albums: (filter: BrowseFilter) => Promise<BrowseStyleDetail['albums']>; artists: (filter: BrowseFilter) => Promise<BrowseStyleDetail['artists']> },
  narrowing: BrowseNarrowing = {},
): Promise<BrowseStyleDetail | null> {
  const headParams: unknown[] = [styleId];
  const headNarrowing = narrowingSql(narrowing, headParams, 'ts.track_id');
  const style = (await selectionQuery(db, `
    SELECT s.id AS style_id, s.genre, s.name,
           (SELECT COUNT(*) FROM track_styles ts WHERE ts.style_id = s.id)::int AS tracks
           ${headNarrowing ? `, (SELECT COUNT(*) FROM track_styles ts WHERE ts.style_id = s.id${headNarrowing})::int AS selected` : ''}
    FROM style s WHERE s.id = $1`, headParams)).rows[0];
  if (!style) return null;
  const [albums, artists, labels, decades, countries, vocals, moods, soundsCloseTo] = await allLimited([
    () => load.albums({ styleId, ...narrowing }), () => load.artists({ styleId, ...narrowing }), () => browseLabels(db, { styleId, ...narrowing }),
    () => browseDecades(db, { styleId }), () => browseCountries(db, { styleId }),
    () => browseDescriptors(db, { styleId }, 'vocals'), () => browseDescriptors(db, { styleId }, 'moods'), () => stylesNearStyle(db, styleId),
  ] as const, DETAIL_QUERIES_AT_ONCE);
  return {
    style: styleRef(style),
    ...(style.selected !== undefined ? { selectionTrackCount: style.selected } : {}),
    albums, artists, labels: labels.items, labelCount: labels.total,
    decades, countries, vocals, moods, soundsCloseTo,
  };
}

// ── Lists ────────────────────────────────────────────────────────────────

/**
 * The track rows a filter selects, as SQL with $-parameters from `params`.
 * Rows carry track_id and a ranking strength.
 */
/** Narrowing by when, where and how: decade, country, vocals, mood. */
export type BrowseNarrowing = Pick<BrowseFilter, 'decade' | 'country' | 'vocals' | 'mood'>;

/** Whether a filter narrows by decade, country, vocals or mood. */
export const isNarrowed = (filter: BrowseNarrowing): boolean =>
  filter.decade !== undefined || filter.country !== undefined || filter.vocals !== undefined || filter.mood !== undefined;

/**
 * " AND EXISTS (…)" keeping the tracks (by `trackId`, an SQL column) that match the narrowing, from
 * track_origin: the decade is the effective one (original year, else year, else the artist's era
 * tag). Empty when nothing narrows.
 */
function narrowingSql(filter: BrowseNarrowing, params: unknown[], trackId: string): string {
  const p = (value: unknown) => { params.push(value); return `$${params.length}`; };
  const narrow: string[] = [];
  if (filter.decade !== undefined) narrow.push(`o.decade = ${p(filter.decade)}`);
  if (filter.country !== undefined) narrow.push(`o.country = ${p(filter.country)}`);
  if (filter.vocals !== undefined) narrow.push(`${p(filter.vocals)} = ANY(o.vocals)`);
  if (filter.mood !== undefined) narrow.push(`${p(filter.mood)} = ANY(o.moods)`);
  return narrow.length ? ` AND EXISTS (SELECT 1 FROM track_origin o WHERE o.track_id = ${trackId} AND ${narrow.join(' AND ')})` : '';
}

function trackSelection(filter: BrowseFilter, params: unknown[]): string {
  const p = (value: unknown) => { params.push(value); return `$${params.length}`; };
  if (filter.unsorted) {
    const narrowing = narrowingSql(filter, params, 't.id');
    const tag = filter.tag !== undefined
      ? ` AND EXISTS (SELECT 1 FROM track_tags tt WHERE tt.track_id = t.id AND tt.tag_key = ${p(tagKey(filter.tag))})` : '';
    return `SELECT t.id AS track_id, 0::real AS strength FROM tracks t
      WHERE NOT EXISTS (SELECT 1 FROM track_styles x WHERE x.track_id = t.id)${tag}${narrowing}`;
  }
  // No join to tracks: track_styles.track_id references it, so every row has
  // its track, and looking each one up was most of a large genre's time
  // (Rock on dev: labels 221 ms against 49 ms, decades 98 ms against 16 ms).
  const narrowing = narrowingSql(filter, params, 'ts.track_id');
  if (filter.styleId !== undefined) {
    return `SELECT ts.track_id, ts.strength FROM track_styles ts
      WHERE ts.style_id = ${p(filter.styleId)}${narrowing}`;
  }
  const genre = p(filter.genre ?? '');
  const noStyle = filter.noStyle
    ? ` AND NOT EXISTS (SELECT 1 FROM track_styles s WHERE s.track_id = ts.track_id AND s.genre = ts.genre AND s.style_id IS NOT NULL)` : '';
  return `SELECT ts.track_id, ts.strength FROM track_styles ts
    WHERE ts.genre = ${genre} AND ts.style_id IS NULL${noStyle}${narrowing}`;
}

/** Track ids for a filter, strongest first (Play, track lists). */
export async function listBrowseTrackIds(db: Pool, filter: BrowseFilter, offset: number, limit: number) {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  params.push(limit + 1, offset);
  const rows = (await selectionQuery(db,
    `SELECT track_id FROM (${sql}) sel ORDER BY strength DESC, track_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params)).rows;
  return { ids: rows.slice(0, limit).map((r: any) => String(r.track_id)), hasMore: rows.length > limit };
}

// ── Mix: what Shuffle plays ─────────────────────────────────────────────

/** The strongest members a mix is drawn from. */
const MIX_POOL = 300;
const MIX_MAX = 30;
const MIX_MIN = 15;
const MIX_PER_ARTIST = 2;

/**
 * How many tracks Shuffle starts with: a quarter of the genre or style,
 * 15 to 30; a small one plays whole. Infinity mode (when on) carries on.
 */
export function mixSize(total: number): number {
  if (total <= MIX_MIN) return total;
  return Math.min(MIX_MAX, Math.max(MIX_MIN, Math.round(total / 4)));
}

export interface MixCandidate { trackId: string; artist: string }

/**
 * A random handful of candidates: at most 2 per artist (relaxed only when
 * there are too few artists to fill it), ordered so the same artist doesn't
 * play twice in a row where that can be avoided.
 */
export function chooseMix(candidates: MixCandidate[], size: number, random: () => number = Math.random): string[] {
  const pool = [...candidates];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked: MixCandidate[] = [];
  const perArtist = new Map<string, number>();
  for (const candidate of pool) {
    if (picked.length >= size) break;
    const n = perArtist.get(candidate.artist) || 0;
    if (n >= MIX_PER_ARTIST) continue;
    perArtist.set(candidate.artist, n + 1);
    picked.push(candidate);
  }
  for (const candidate of pool) {
    if (picked.length >= size) break;
    if (!picked.includes(candidate)) picked.push(candidate);
  }
  // Spread artists out: next comes the artist with the most tracks left
  // (other than the one just played), so one artist's tracks don't pile up
  // at the end.
  const ordered: MixCandidate[] = [];
  const rest = [...picked];
  const left = new Map<string, number>();
  for (const c of rest) left.set(c.artist, (left.get(c.artist) || 0) + 1);
  while (rest.length) {
    const previous = ordered[ordered.length - 1]?.artist;
    let index = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].artist === previous) continue;
      if (index === -1 || left.get(rest[i].artist)! > left.get(rest[index].artist)!) index = i;
    }
    const next = rest.splice(index === -1 ? 0 : index, 1)[0];
    left.set(next.artist, left.get(next.artist)! - 1);
    ordered.push(next);
  }
  return ordered.map(c => c.trackId);
}

/** The tracks Shuffle plays for a filter, in play order. */
export async function pickBrowseMix(db: Pool, filter: BrowseFilter, random: () => number = Math.random): Promise<string[]> {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  params.push(MIX_POOL);
  const rows = (await selectionQuery(db, `
    SELECT sel.track_id, COALESCE(tr.artist_id::text, lower(tr.artist), '') AS artist, COUNT(*) OVER () AS total
    FROM (${sql}) sel JOIN tracks tr ON tr.id = sel.track_id
    ORDER BY sel.strength DESC, random() LIMIT $${params.length}`, params)).rows;
  // Ties (every track a tag puts in a genre has the same strength) are drawn
  // at random: by id they'd be a few artists' folders (ids encode the path).
  if (rows.length === 0) return [];
  const total = Number(rows[0].total);
  return chooseMix(rows.map((r: any) => ({ trackId: String(r.track_id), artist: String(r.artist) })), mixSize(total), random);
}

async function browseDecades(db: Pool, filter: BrowseFilter): Promise<BrowseDecade[]> {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  const rows = (await selectionQuery(db, `
    SELECT o.decade, COUNT(*)::int AS tracks
    FROM (${sql}) sel JOIN track_origin o ON o.track_id = sel.track_id
    WHERE o.decade IS NOT NULL GROUP BY 1 ORDER BY 1`, params)).rows;
  return rows.map((r: any) => ({ decade: Number(r.decade), trackCount: r.tracks }));
}

/** Where a genre's or style's tracks are from: countries with at least 3 tracks, most first. */
async function browseCountries(db: Pool, filter: BrowseFilter): Promise<BrowseCountry[]> {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  const rows = (await selectionQuery(db, `
    SELECT o.country, COUNT(*)::int AS tracks
    FROM (${sql}) sel JOIN track_origin o ON o.track_id = sel.track_id
    WHERE o.country IS NOT NULL GROUP BY 1 HAVING COUNT(*) >= 3 ORDER BY 2 DESC, 1 LIMIT 12`, params)).rows;
  return rows.map((r: any) => ({ country: String(r.country), trackCount: r.tracks }));
}

/** Vocals and moods by the artists' tags: values with at least 3 tracks, most first. */
async function browseDescriptors(db: Pool, filter: BrowseFilter, column: 'vocals' | 'moods'): Promise<BrowseDescriptorCount[]> {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  const rows = (await selectionQuery(db, `
    SELECT d.value, COUNT(*)::int AS tracks
    FROM (${sql}) sel JOIN track_origin o ON o.track_id = sel.track_id
    CROSS JOIN LATERAL unnest(o.${column}) AS d(value)
    GROUP BY 1 HAVING COUNT(*) >= 3 ORDER BY 2 DESC, 1`, params)).rows;
  return rows.map((r: any) => ({ value: String(r.value), trackCount: r.tracks }));
}

/**
 * Albums or artists for a narrowed genre or style ("Electronic from the 1990s"): those with tracks
 * in the selection, by the selected tracks' summed strength, then how many. `share` is still the
 * album's or artist's share of the genre or style itself (0 when its profile doesn't list it);
 * `tracks` counts the selected tracks.
 */
async function listNarrowedRows(db: Pool, filter: BrowseFilter, offset: number, limit: number, kind: 'album'): Promise<{ rows: { albumId: string; share: number; tracks: number }[]; hasMore: boolean }>;
async function listNarrowedRows(db: Pool, filter: BrowseFilter, offset: number, limit: number, kind: 'artist'): Promise<{ rows: { artistId: string; share: number; albums: number }[]; hasMore: boolean }>;
async function listNarrowedRows(db: Pool, filter: BrowseFilter, offset: number, limit: number, kind: 'album' | 'artist') {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  const profile = kind === 'album' ? 'album_styles' : 'artist_styles';
  params.push(filter.styleId ?? filter.genre ?? '');
  const scope = filter.styleId !== undefined ? `p.style_id = $${params.length}` : `p.genre = $${params.length} AND p.style_id IS NULL`;
  params.push(limit + 1, offset);
  const rows = (await selectionQuery(db, `
    SELECT x.id, x.tracks, x.albums, COALESCE(p.share, 0) AS share
    FROM (
      SELECT t.${kind}_id AS id, count(*)::int AS tracks, count(DISTINCT t.album_id)::int AS albums, sum(sel.strength) AS strength
      FROM (${sql}) sel JOIN tracks t ON t.id = sel.track_id
      WHERE t.${kind}_id IS NOT NULL
      GROUP BY t.${kind}_id
    ) x
    LEFT JOIN ${profile} p ON p.${kind}_id = x.id AND ${scope}
    ORDER BY x.strength DESC, x.tracks DESC, x.id
    LIMIT $${params.length - 1} OFFSET $${params.length}`, params)).rows;
  const page = rows.slice(0, limit);
  return {
    rows: kind === 'album'
      ? page.map((r: any) => ({ albumId: String(r.id), share: Number(r.share), tracks: r.tracks }))
      : page.map((r: any) => ({ artistId: String(r.id), share: Number(r.share), albums: r.albums })),
    hasMore: rows.length > limit,
  };
}

/** Albums most in a genre or style: by strength (share × how sure), then size. */
export async function listBrowseAlbumRows(db: Pool, filter: BrowseFilter, offset: number, limit: number) {
  if (isNarrowed(filter)) return listNarrowedRows(db, filter, offset, limit, 'album');
  const rows = (await db.query(`
    SELECT album_id, share, tracks FROM album_styles
    WHERE ${filter.styleId !== undefined ? 'style_id = $1' : 'genre = $1 AND style_id IS NULL'}
    ORDER BY strength DESC, tracks DESC, album_id LIMIT $2 OFFSET $3`,
  [filter.styleId ?? filter.genre, limit + 1, offset])).rows;
  return { rows: rows.slice(0, limit).map((r: any) => ({ albumId: String(r.album_id), share: Number(r.share), tracks: r.tracks })), hasMore: rows.length > limit };
}

/** Artists most in a genre or style: by album-weighted share, then albums. */
export async function listBrowseArtistRows(db: Pool, filter: BrowseFilter, offset: number, limit: number) {
  if (isNarrowed(filter)) return listNarrowedRows(db, filter, offset, limit, 'artist');
  const rows = (await db.query(`
    SELECT artist_id, share, albums FROM artist_styles
    WHERE ${filter.styleId !== undefined ? 'style_id = $1' : 'genre = $1 AND style_id IS NULL'}
    ORDER BY share DESC, albums DESC, artist_id LIMIT $2 OFFSET $3`,
  [filter.styleId ?? filter.genre, limit + 1, offset])).rows;
  return { rows: rows.slice(0, limit).map((r: any) => ({ artistId: String(r.artist_id), share: Number(r.share), albums: r.albums })), hasMore: rows.length > limit };
}

/** Labels shown on a genre or style page before "Show all". */
export const BROWSE_LABELS_SHOWN = 12;

export interface BrowseLabelRow { labelId: string; name: string; releases: number; tracks: number; artworkId: string | null }

/** A label row as the API sends it. */
export const browseLabelItem = (row: BrowseLabelRow): BrowseLabel => ({
  label: { id: row.labelId, name: row.name }, releaseCount: row.releases, trackCount: row.tracks, artworkId: row.artworkId,
});

/** The first labels of a genre or style page, and how many there are. */
async function browseLabels(db: Pool, filter: BrowseFilter): Promise<{ items: BrowseLabel[]; total: number }> {
  const { rows, total } = await listBrowseLabelRows(db, filter, 0, BROWSE_LABELS_SHOWN);
  return { items: rows.map(browseLabelItem), total };
}

/**
 * Record labels with releases in a genre or style (any Browse filter): by
 * how many distinct releases have tracks in it, then tracks, then name. No
 * minimum size. `total` counts them all, for "Show all N labels". The cover
 * is the newest matching release's.
 */
export async function listBrowseLabelRows(db: Pool, filter: BrowseFilter, offset: number, limit: number) {
  const params: unknown[] = [];
  const sql = trackSelection(filter, params);
  params.push(limit + 1, offset);
  // One row per label and release first: counting distinct text per label was
  // three times slower (Rock on dev: 110 ms against 32 ms).
  const rows = (await selectionQuery(db, `
    WITH member AS (
      SELECT DISTINCT c.label_id, t.id, t.album_id, t.art_hash,
             COALESCE(t.release_date, t.original_date, t.year::text) AS released
      FROM (${sql}) sel
      JOIN tracks t ON t.id = sel.track_id
      JOIN track_label_credits c ON c.track_id = t.id AND c.label_id IS NOT NULL
    ), release AS (
      SELECT label_id, album_id, count(*) AS n, max(released) AS released,
             min(art_hash) FILTER (WHERE COALESCE(art_hash, '') <> '') AS art_hash
      FROM member GROUP BY label_id, album_id
    ), ranked AS (
      SELECT label_id, sum(n)::int AS tracks,
             (count(*) FILTER (WHERE album_id IS NOT NULL) + COALESCE(sum(n) FILTER (WHERE album_id IS NULL), 0))::int AS releases
      FROM release GROUP BY label_id
    ), page AS (
      SELECT r.*, l.name, count(*) OVER ()::int AS total
      FROM ranked r JOIN labels l ON l.id = r.label_id
      ORDER BY r.releases DESC, r.tracks DESC, l.name, r.label_id
      LIMIT $${params.length - 1} OFFSET $${params.length}
    )
    SELECT p.*, (
      SELECT x.art_hash FROM release x WHERE x.label_id = p.label_id AND x.art_hash IS NOT NULL
      ORDER BY x.released DESC NULLS LAST, x.album_id LIMIT 1) AS art_hash
    FROM page p
    ORDER BY p.releases DESC, p.tracks DESC, p.name, p.label_id`, params)).rows;
  return {
    rows: rows.slice(0, limit).map((r: any) => ({
      labelId: String(r.label_id), name: String(r.name), releases: r.releases, tracks: r.tracks, artworkId: r.art_hash ?? null,
    })) as BrowseLabelRow[],
    total: rows.length ? Number(rows[0].total) : offset > 0 ? offset : 0,
    hasMore: rows.length > limit,
  };
}

// ── Search and Unsorted ──────────────────────────────────────────────────

/**
 * Genres and styles by name, and by any tag that maps to them ("Drum & Bass"
 * finds Drum n Bass). Only those with tracks; exact names first.
 */
export async function searchBrowseStyles(db: Pool, query: string, limit = 20): Promise<BrowseSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const rows = (await db.query(`
    WITH counts AS (
      SELECT genre, style_id, COUNT(*)::int AS tracks FROM track_styles GROUP BY genre, style_id
    ), named AS (
      SELECT g.name AS genre, NULL::int AS style_id, g.name AS name, NULL::text AS alias FROM taxonomy_genre g WHERE g.name ILIKE '%' || $1 || '%'
      UNION ALL
      SELECT s.genre, s.id, s.name, NULL FROM style s WHERE s.name ILIKE '%' || $1 || '%'
      UNION ALL
      SELECT m.genre, m.style_id, COALESCE(s.name, m.genre), $1 FROM tag_map m LEFT JOIN style s ON s.id = m.style_id
      WHERE m.tag = $2 AND m.reliability >= 0.8
    )
    SELECT DISTINCT ON (n.genre, n.style_id) n.genre, n.style_id, n.name, n.alias, c.tracks
    FROM named n JOIN counts c ON c.genre = n.genre AND c.style_id IS NOT DISTINCT FROM n.style_id
    ORDER BY n.genre, n.style_id, n.alias NULLS FIRST`, [q, tagKey(q)])).rows;
  const lower = q.toLowerCase();
  const rank = (r: any) => {
    const name = String(r.name).toLowerCase();
    return name === lower ? 0 : r.alias ? 1 : name.startsWith(lower) ? 2 : 3;
  };
  return rows
    .sort((a: any, b: any) => rank(a) - rank(b) || b.tracks - a.tracks || String(a.name).localeCompare(String(b.name)))
    .slice(0, limit)
    .map((r: any) => ({
      genre: r.genre,
      styleId: r.style_id === null ? null : Number(r.style_id),
      label: r.style_id === null ? r.genre : `${r.name} · ${r.genre}`,
      matchedAlias: r.alias && String(r.name).toLowerCase() !== lower ? q : null,
      trackCount: r.tracks,
    }));
}

async function getUnsortedCounts(db: Pool): Promise<BrowseGenres['unsorted']> {
  const row = (await db.query(`
    WITH unsorted AS (SELECT t.id FROM tracks t WHERE NOT EXISTS (SELECT 1 FROM track_styles x WHERE x.track_id = t.id))
    SELECT (SELECT COUNT(*) FROM unsorted)::int AS tracks,
           (SELECT COUNT(DISTINCT tt.tag_key) FROM track_tags tt JOIN unsorted u ON u.id = tt.track_id)::int AS tags`)).rows[0];
  return { trackCount: row.tracks, tagCount: row.tags };
}

export async function getBrowseUnsorted(db: Pool, limit = 200): Promise<BrowseUnsorted> {
  const [tags, untagged] = await Promise.all([
    db.query(`
      SELECT mode() WITHIN GROUP (ORDER BY tt.tag) AS tag, COUNT(DISTINCT tt.track_id)::int AS tracks
      FROM track_tags tt
      WHERE NOT EXISTS (SELECT 1 FROM track_styles x WHERE x.track_id = tt.track_id)
      GROUP BY tt.tag_key ORDER BY tracks DESC, tag LIMIT $1`, [limit]),
    db.query(`
      SELECT COUNT(*)::int AS n FROM tracks t
      WHERE NOT EXISTS (SELECT 1 FROM track_styles x WHERE x.track_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM track_tags tt WHERE tt.track_id = t.id)`),
  ]);
  return { tags: tags.rows.map((r: any) => ({ tag: r.tag, trackCount: r.tracks })), untaggedTrackCount: untagged.rows[0].n };
}

// ── Profiles ─────────────────────────────────────────────────────────────

/**
 * Genres and styles each held by ≥ 20 %, or among the 3 strongest of their
 * kind; genres first, each kind by share.
 */
function profileEntries<T extends { style_id: number | null; share: number; rank_value: number }>(rows: T[]): T[] {
  const keep = (list: T[]) => list
    .sort((a, b) => b.rank_value - a.rank_value)
    .filter((row, index) => index < PROFILE_TOP || row.share >= PROFILE_MIN_SHARE)
    .sort((a, b) => b.share - a.share);
  return [...keep(rows.filter(r => r.style_id === null)), ...keep(rows.filter(r => r.style_id !== null))];
}

const profileEntry = (row: any): StyleProfileEntry => ({
  genre: row.genre,
  styleId: row.style_id === null ? null : Number(row.style_id),
  style: row.style ?? null,
  share: Math.min(1, Number(row.share)),
  trackCount: row.tracks,
});

export async function getAlbumStyleProfile(db: Pool, albumId: string): Promise<AlbumStyleProfile> {
  const rows = (await db.query(`
    SELECT a.genre, a.style_id, s.name AS style, a.share, a.strength AS rank_value, a.tracks
    FROM album_styles a LEFT JOIN style s ON s.id = a.style_id WHERE a.album_id = $1`, [albumId])).rows
    .map((r: any) => ({ ...r, share: Number(r.share), rank_value: Number(r.rank_value) }));
  return { entries: profileEntries(rows).map(profileEntry) };
}

export async function getArtistStyleProfile(db: Pool, artistId: string): Promise<ArtistStyleProfile> {
  const [rows, tags] = await Promise.all([
    db.query(`
      SELECT a.genre, a.style_id, s.name AS style, a.share, a.share AS rank_value, a.tracks, a.albums
      FROM artist_styles a LEFT JOIN style s ON s.id = a.style_id WHERE a.artist_id = $1`, [artistId]),
    db.query(`
      SELECT mode() WITHIN GROUP (ORDER BY tag) AS tag, MAX(weight) AS weight
      FROM artist_tags WHERE artist_id = $1 AND weight >= 0.2
      GROUP BY tag_key ORDER BY weight DESC, tag_key LIMIT 8`, [artistId]),
  ]);
  const entries = profileEntries(rows.rows.map((r: any) => ({ ...r, share: Number(r.share), rank_value: Number(r.rank_value) })));
  return {
    entries: entries.map((r: any) => ({ ...profileEntry(r), albumCount: r.albums })),
    listenerTags: tags.rows.map((r: any) => String(r.tag)),
  };
}

/**
 * A record label's genres and styles, as an artist's: the label's tracks,
 * each of its releases counted once (the mean of the per-release shares).
 * Worked out when asked; a label is a few thousand tracks at most. With a
 * filter, only its tracks in that genre or style (Label Radio's targets).
 */
export async function getLabelStyleProfile(db: Pool, labelId: string, filter?: LabelFilter | null): Promise<LabelStyleProfile> {
  const params: unknown[] = [];
  const members = labelMembership(labelId, params, filter);
  const rows = (await db.query(`
    WITH own AS (
      SELECT m.id, m.album_id FROM (${members}) m
    ), buckets AS (
      SELECT album_id, COUNT(*) AS n FROM own GROUP BY album_id
    ), per_album AS (
      SELECT o.album_id, s.genre, s.style_id, COUNT(*) AS m
      FROM own o JOIN track_styles s ON s.track_id = o.id
      GROUP BY o.album_id, s.genre, s.style_id
    )
    SELECT p.genre, p.style_id, st.name AS style,
           (SUM(p.m::real / bk.n) / (SELECT COUNT(*) FROM buckets))::real AS share,
           COUNT(*)::int AS albums, SUM(p.m)::int AS tracks
    FROM per_album p
    JOIN buckets bk ON bk.album_id IS NOT DISTINCT FROM p.album_id
    LEFT JOIN style st ON st.id = p.style_id
    GROUP BY p.genre, p.style_id, st.name`, params)).rows
    .map((r: any) => ({ ...r, share: Number(r.share), rank_value: Number(r.share) }));
  return { entries: profileEntries(rows).map((r: any) => ({ ...profileEntry(r), albumCount: r.albums })) };
}
