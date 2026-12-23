import { initDB } from './index';
import { normalizeArtistIdentityKey } from '../../shared/artistIdentity';
import { artistImageSql } from '../utils/artistImage';
import { DEFAULT_SEARCH_TYPES, SEARCH_MAX_LIMIT, SEARCH_PAGE_SIZE, type SearchResultType } from '../../shared/librarySearch';
import { labelMatchKey } from '../../shared/labelCredits';

export type RankedSearchResultType = SearchResultType;
type Kind = RankedSearchResultType;
export interface RankedSearchResult {
  type: Kind;
  relevance: number;
  item: { id: string } & Record<string, unknown>;
}

interface SearchRow {
  kind: Kind;
  type_rank: number;
  id: string;
  sort_label: string;
  relevance: number;
  similarity: number;
  item: RankedSearchResult['item'];
}

interface RankedSearchCursor {
  query: string;
  relevance: number;
  similarity: number;
  sortLabel: string;
  typeRank: number;
  id: string;
}

export class InvalidSearchCursorError extends Error {
  constructor(message = 'Invalid search cursor') {
    super(message);
    this.name = 'InvalidSearchCursorError';
  }
}

function encodeRankedSearchCursor(cursor: RankedSearchCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeRankedSearchCursor(cursor: string, query: string): RankedSearchCursor {
  if (!cursor || cursor.length > 2048) throw new InvalidSearchCursorError();

  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<RankedSearchCursor>;
    const normalizedQuery = query.trim().toLowerCase();
    const valid = parsed.query === normalizedQuery
      && Number.isInteger(parsed.relevance)
      && Number(parsed.relevance) >= 50
      && Number(parsed.relevance) <= 100
      && Number.isFinite(parsed.similarity)
      && Number(parsed.similarity) >= 0
      && Number(parsed.similarity) <= 1
      && typeof parsed.sortLabel === 'string'
      && Number.isInteger(parsed.typeRank)
      && Number(parsed.typeRank) >= 1
      && Number(parsed.typeRank) <= 4
      && typeof parsed.id === 'string'
      && parsed.id.length > 0;

    if (!valid) throw new InvalidSearchCursorError();
    return parsed as RankedSearchCursor;
  } catch (error) {
    if (error instanceof InvalidSearchCursorError) throw error;
    throw new InvalidSearchCursorError();
  }
}

// SQL identifiers come exclusively from this catalog. All user text is bound.
// Record labels: only those a track's files name (a label whose tracks are
// gone has no page), found by name or by match key, which covers the
// spellings in the files ("Columbia Records" finds Columbia) and names merged
// into the label by MusicBrainz or review.
const entities = [
  { kind: 'artist', table: 'artists', rank: 1, title: 'name', credits: [] },
  { kind: 'album', table: 'albums', rank: 2, title: 'title', credits: ['artist_name'] },
  { kind: 'track', table: 'tracks', rank: 3, title: 'title', credits: ['artist', 'album'] },
  { kind: 'label', table: 'labels', rank: 4, title: 'name', credits: [] },
] as const;

const order = 'relevance DESC, similarity DESC, sort_label, type_rank, id';
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');
type Limits = Partial<Record<Kind, number>>;

type SearchWindow = { limits: Limits } | { limit: number; cursor: RankedSearchCursor | null; types: readonly Kind[] };

async function findHits(query: string, window: SearchWindow) {
  const page = 'cursor' in window ? window : null;
  const values: unknown[] = [];
  function bind(value: unknown) {
    values.push(value);
    return `$${values.length}`;
  }
  const q = bind(query.toLowerCase());
  const pattern = bind(`%${escapeLike(query)}%`);
  const prefix = bind(`${escapeLike(query)}%`);
  const word = bind(`% ${escapeLike(query)}%`);
  const literalSymbol = /[%_\\]/.test(query);
  // Only the kinds searched for: Postgres refuses a bound parameter no query uses.
  const wanted = 'limits' in window
    ? entities.filter(e => (window.limits[e.kind] ?? 0) > 0)
    : entities.filter(e => window.types.includes(e.kind));
  const searches = (kind: Kind) => wanted.some(e => e.kind === kind);
  const artistKey = literalSymbol || !searches('artist') ? '' : normalizeArtistIdentityKey(query);
  const key = artistKey ? bind(artistKey) : null;
  const labelKeyText = literalSymbol || !searches('label') ? '' : labelMatchKey(query);
  const labelKey = labelKeyText ? bind(labelKeyText) : null;
  const tokens = [...new Set(query.toLowerCase().split(/\s+/))].sort((a, b) => b.length - a.length);
  const anchor = tokens.length > 1 ? bind(`%${escapeLike(tokens[0])}%`) : null;
  const rest = anchor ? bind(tokens.slice(1).map(token => `%${escapeLike(token)}%`)) : null;
  const lettersAndDigits = query.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const fuzzy = !literalSymbol && lettersAndDigits >= 4;
  // A transposition in a five-letter title can leave only a third of its trigrams.
  const minimumSimilarity = lettersAndDigits <= 5 ? 0.3 : 0.4;

  const sources = wanted.map(({ kind, table, rank, title, credits }) => {
    const fields = [title, ...credits];
    const contains = (columns: readonly string[], param: string) => columns.map(c => `${c} ILIKE ${param}`).join(' OR ');
    const lexical = [contains(fields, pattern)];
    const artistIdentity = kind === 'artist' && key;
    if (artistIdentity) lexical.push(`normalized_key LIKE '%' || ${key} || '%'`);
    const labelIdentity = kind === 'label' && labelKey;
    if (labelIdentity) {
      lexical.push(`match_key LIKE '%' || ${labelKey} || '%'`);
      lexical.push(`EXISTS (SELECT 1 FROM label_name_decisions d WHERE d.label_id = labels.id AND d.match_key LIKE '%' || ${labelKey} || '%')`);
    }
    if (anchor) lexical.push(`((${contains(fields, anchor)}) AND NOT EXISTS (
      SELECT 1 FROM unnest(${rest}::text[]) AS terms(token)
      WHERE NOT (${fields.map(c => `COALESCE(${c}, '') ILIKE token`).join(' OR ')})
    ))`);
    const visible = kind === 'artist' ? 'merged_into IS NULL AND '
      : kind === 'label' ? 'EXISTS (SELECT 1 FROM track_label_credits c WHERE c.label_id = labels.id) AND ' : '';
    const similarities = fields.map(column => `similarity(${column}, ${q})`);
    const scores = [`CASE
      WHEN LOWER(BTRIM(${title})) = ${q} THEN 100
      WHEN ${title} ILIKE ${prefix} THEN 85
      WHEN (' ' || regexp_replace(${title}, '[^[:alnum:]]+', ' ', 'g')) ILIKE ${word} THEN 75
      WHEN ${title} ILIKE ${pattern} THEN 65 ELSE 0 END`];
    if (labelIdentity) {
      similarities.push(`similarity(match_key, ${labelKey})`);
      scores.push(`CASE WHEN match_key = ${labelKey} THEN 100
        WHEN match_key LIKE ${labelKey} || '%' THEN 85
        WHEN EXISTS (SELECT 1 FROM label_name_decisions d WHERE d.label_id = labels.id AND d.match_key = ${labelKey}) THEN 90
        WHEN match_key LIKE '%' || ${labelKey} || '%' THEN 65 ELSE 0 END`);
    }
    if (artistIdentity) {
      similarities.push(`similarity(normalized_key, ${key})`);
      scores.push(`CASE WHEN normalized_key = ${key} THEN 100
        WHEN normalized_key LIKE ${key} || '%' THEN 85
        WHEN normalized_key LIKE '%' || ${key} || '%' THEN 65 ELSE 0 END`);
    }
    if (credits.length) {
      const exactCredit = credits.map(column => `LOWER(BTRIM(${column})) = ${q}`).join(' OR ');
      const wordCredit = credits.map(column =>
        `(' ' || regexp_replace(${column}, '[^[:alnum:]]+', ' ', 'g')) ILIKE ${word}`).join(' OR ');
      scores.push(`CASE WHEN ${exactCredit} THEN 80 WHEN ${contains(credits, prefix)} THEN 70
        WHEN ${wordCredit} THEN 60 ELSE 0 END`);
    }
    if (anchor) {
      const singleField = fields.map(column => `COALESCE(${column}, '') ILIKE ${pattern}`).join(' OR ');
      scores.push(`CASE WHEN NOT (${singleField}) THEN 82 ELSE 0 END`);
    }
    const relevance = `GREATEST(55, ${scores.join(', ')})`;
    const similarity = `GREATEST(${similarities.join(', ')})`;
    const columns = `'${kind}' AS kind, ${rank} AS type_rank, id::text AS id, lower(coalesce(${title}, '')) AS sort_label`;
    const direct = `SELECT ${columns}, ${relevance} AS relevance, ${similarity} AS similarity
      FROM ${table} WHERE ${visible}(${lexical.join(' OR ')})`;

    // Decide fallback from all literal hits, before applying a page cursor.
    // The title/name trigram index supplies fuzzy candidates. At most five
    // extra hits of each kind are eligible over the entire result set.
    const candidates = fuzzy ? `WITH direct AS (${direct}), suggestions AS (
      SELECT ${columns}, 50 AS relevance, similarity(${title}, ${q}) AS similarity
      FROM ${table} WHERE ${visible}${title} % ${q} AND similarity(${title}, ${q}) >= ${minimumSimilarity}
        AND (SELECT count(*) FROM (SELECT 1 FROM direct LIMIT 5) few) < 5
        AND NOT EXISTS (SELECT 1 FROM direct WHERE direct.id = ${table}.id::text)
      ORDER BY similarity DESC, sort_label, id LIMIT 5
    ) SELECT * FROM direct UNION ALL SELECT * FROM suggestions` : direct;
    if (!('limits' in window)) return `(${candidates})`;
    return `(SELECT * FROM (${candidates}) hits ORDER BY ${order} LIMIT ${bind(window.limits[kind] ?? 0)})`;
  });

  const cursor = page?.cursor;
  // Negating the two descending keys allows one lexicographic comparison
  // with the same tie breakers as ORDER BY.
  const after = cursor ? `WHERE (-relevance, -similarity, sort_label, type_rank, id) >
    (${bind(-cursor.relevance)}::int, ${bind(-cursor.similarity)}::real, ${bind(cursor.sortLabel)}::text,
     ${bind(cursor.typeRank)}::int, ${bind(cursor.id)}::text)` : '';
  const sql = `WITH hits AS (${sources.join(' UNION ALL ')}), selected AS MATERIALIZED (
    SELECT * FROM hits ${after} ORDER BY ${order} ${page ? `LIMIT ${bind(page.limit + 1)}` : ''}
  )
  SELECT s.*, CASE s.kind
    WHEN 'artist' THEN to_jsonb(a) || jsonb_build_object('image_url', ${artistImageSql('a')})
    WHEN 'album' THEN to_jsonb(b) || jsonb_build_object('art_hash', (
      -- The albums table has no cover: the album's first track with one gives it, as on album cards.
      SELECT t.art_hash FROM tracks t
      WHERE t.album_id = b.id AND COALESCE(t.art_hash, '') <> ''
      ORDER BY t.track_number NULLS LAST LIMIT 1))
    WHEN 'label' THEN jsonb_build_object('id', l.id, 'name', l.name)
    ELSE jsonb_build_object('id', s.id) END AS item
  FROM selected s
  LEFT JOIN artists a ON a.id = (CASE WHEN s.kind = 'artist' THEN s.id END)::uuid
  LEFT JOIN albums b ON b.id = (CASE WHEN s.kind = 'album' THEN s.id END)::uuid
  LEFT JOIN labels l ON l.id = (CASE WHEN s.kind = 'label' THEN s.id END)::uuid
  ORDER BY s.relevance DESC, s.similarity DESC, s.sort_label, s.type_rank, s.id`;
  if (!sources.length) return [];
  const db = await initDB();
  return (await db.query<SearchRow>(sql, values)).rows;
}

function limitOf(value: number | undefined, fallback: number, min: number) {
  return Math.min(SEARCH_MAX_LIMIT, Math.max(min, Number.isFinite(value) ? Math.trunc(value ?? fallback) : fallback));
}

/** Labels are left out unless asked for (labelLimit > 0). */
export async function searchLibrary(query: string, _userId: string | null, opts: { artistLimit?: number; albumLimit?: number; trackLimit?: number; labelLimit?: number } = {}) {
  const limits = {
    artist: limitOf(opts.artistLimit, 20, 0),
    album: limitOf(opts.albumLimit, 20, 0),
    track: limitOf(opts.trackLimit, 50, 0),
    label: limitOf(opts.labelLimit, 0, 0),
  };
  const rows = query.trim() ? await findHits(query.trim(), { limits }) : [];
  const items = (kind: Kind) => rows.filter(row => row.kind === kind).map(row => row.item);
  return { artists: items('artist'), albums: items('album'), tracks: items('track'), labels: items('label') as Array<{ id: string; name: string }> };
}

export async function searchLibraryRanked(
  query: string, _userId: string | null, opts: { limit?: number; cursor?: string; types?: readonly RankedSearchResultType[] } = {},
) {
  const q = query.trim();
  if (!q) return { results: [], nextCursor: null };
  const limit = limitOf(opts.limit, SEARCH_PAGE_SIZE, 1);
  const cursor = opts.cursor ? decodeRankedSearchCursor(opts.cursor, q) : null;
  const rows = await findHits(q, { limit, cursor, types: opts.types?.length ? opts.types : DEFAULT_SEARCH_TYPES });
  const selected = rows.slice(0, limit);
  const last = selected[selected.length - 1];
  const nextCursor = rows.length > limit ? encodeRankedSearchCursor({
    query: q.toLowerCase(), relevance: last.relevance, similarity: last.similarity,
    sortLabel: last.sort_label, typeRank: last.type_rank, id: last.id,
  }) : null;
  return { results: selected.map(row => ({ type: row.kind, relevance: row.relevance, item: row.item })), nextCursor };
}
