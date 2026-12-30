import { Router, type NextFunction, type Request, type Response } from 'express';
import { initDB, getArtistLibraryRoles, type ArtistLibraryRoles } from '../database';
import { getTrustedClientIp } from '../middleware/clientIp';

const router = Router();

const MAX_GROUPS = 5;
const MAX_CONDITIONS_PER_GROUP = 10;
const MAX_VALUE_LENGTH = 200;
/** A list value ("any of" tags): a JSON array of at most this many names. */
const MAX_LIST_ITEMS = 25;
const MAX_RESULT_IDS = 5000;
const FILTER_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const FILTER_RATE_LIMIT_MAX = 120;

type FilterRateLimitEntry = { count: number; resetAt: number };
const filterRateLimits = new Map<string, FilterRateLimitEntry>();

const ALLOWED_OPERATORS = new Set([
  'contains', 'equals', 'starts with', 'before', 'after',
  'greater than', 'less than', 'is', 'is not', 'any of', 'none of',
]);

type Mode = 'text' | 'json' | 'numeric' | 'image_url' | 'decade';

interface FieldDef {
  /** Real DB column name on the primary table. */
  column: string;
  mode: Mode;
  /** Resolve via an EXISTS subquery on tracks (album-derived fields). */
  via?: 'tracks';
  /** Additional column to OR-match against (e.g. tracks.genre alongside tracks.genres). */
  extraColumn?: string;
  /** Postgres expression that yields a numeric year/integer; defaults to CAST(column AS INTEGER). */
  numericExpr?: string;
}

/** An album or artist is in a style or genre when at least this share of it is (its profile, from fusion). */
export const STYLE_MIN_SHARE = 0.2;

const YEAR_FROM_TEXT = (col: string) =>
  `NULLIF(SUBSTRING(${col} FROM '^[0-9]{4}'), '')::INTEGER`;

const ARTIST_FIELDS: Record<string, FieldDef> = {
  genre: { column: 'genres', mode: 'json' },
  artist_type: { column: 'artist_type', mode: 'text' },
  area: { column: 'area', mode: 'text' },
  lifespan_begin: {
    column: 'lifespan_begin',
    mode: 'decade',
    numericExpr: YEAR_FROM_TEXT('lifespan_begin'),
  },
  community_tags: { column: 'community_tags', mode: 'json' },
  image_url: { column: 'image_url', mode: 'image_url' },
  listeners: { column: 'listeners', mode: 'numeric' },
  name: { column: 'name', mode: 'text' },
};

const ALBUM_FIELDS: Record<string, FieldDef> = {
  // Albums don't carry genre/release_type/year directly; resolve through tracks.
  genre: { column: 'genres', mode: 'json', via: 'tracks', extraColumn: 'genre' },
  release_type: { column: 'release_type', mode: 'text', via: 'tracks' },
  year: { column: 'year', mode: 'decade', via: 'tracks' },
  media: { column: 'media', mode: 'text', via: 'tracks' },
  release_status: { column: 'release_status', mode: 'text', via: 'tracks' },
  release_country: { column: 'release_country', mode: 'text', via: 'tracks' },
  catalog_number: { column: 'catalog_number', mode: 'text', via: 'tracks' },
  artist_name: { column: 'artist_name', mode: 'text' },
  tags: { column: 'tags', mode: 'json' },
  image_url: { column: 'image_url', mode: 'image_url' },
  listeners: { column: 'listeners', mode: 'numeric' },
  title: { column: 'title', mode: 'text' },
};

interface BuildResult { sql: string; params: any[]; }

function consumeFilterRateLimit(req: Request, res: Response, next: NextFunction) {
  const now = Date.now();
  const routeKey = req.path || req.originalUrl;
  const userKey = req.user?.userId ? `user:${req.user.userId}` : `ip:${getTrustedClientIp(req)}`;
  const key = `${routeKey}:${userKey}`;
  const existing = filterRateLimits.get(key);

  for (const [entryKey, entry] of filterRateLimits) {
    if (entry.resetAt <= now) filterRateLimits.delete(entryKey);
  }

  const nextEntry: FilterRateLimitEntry = existing && existing.resetAt > now
    ? { count: existing.count + 1, resetAt: existing.resetAt }
    : { count: 1, resetAt: now + FILTER_RATE_LIMIT_WINDOW_MS };

  filterRateLimits.set(key, nextEntry);

  if (nextEntry.count > FILTER_RATE_LIMIT_MAX) {
    const retryAfter = Math.max(1, Math.ceil((nextEntry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({ error: 'Too many filter requests. Try again later.' });
  }

  next();
}

/** Build the SQL fragment for a single condition relative to its base table.
 *  The fragment references the column by its bare name; the caller wraps in
 *  EXISTS(...) when the field resolves through tracks. */
function buildInnerCondition(
  def: FieldDef,
  operator: string,
  value: string,
  paramIdx: number,
): BuildResult | null {
  const col = def.column;
  const next = () => paramIdx + 1;

  if (def.mode === 'image_url') {
    if (operator === 'is') return { sql: `${col} IS NOT NULL AND ${col} != ''`, params: [] };
    if (operator === 'is not') return { sql: `(${col} IS NULL OR ${col} = '')`, params: [] };
    return null;
  }

  // A decade (1990 = 1990–1999): in it, before it, after it. A year typed into an
  // older query counts as its decade.
  if (def.mode === 'decade') {
    const year = parseInt(value, 10);
    if (!Number.isFinite(year)) return null;
    const decade = Math.floor(year / 10) * 10;
    const expr = def.numericExpr || `CAST(${col} AS INTEGER)`;
    switch (operator) {
      case 'equals':
      case 'is':
        return { sql: `${expr} BETWEEN $${next()} AND $${next() + 1}`, params: [decade, decade + 9] };
      case 'before':
        return { sql: `${expr} < $${next()}`, params: [decade] };
      case 'after':
        return { sql: `${expr} > $${next()}`, params: [decade + 9] };
      // A year, as before decades.
      case 'greater than':
        return { sql: `${expr} > $${next()}`, params: [year] };
      case 'less than':
        return { sql: `${expr} < $${next()}`, params: [year] };
      default:
        return null;
    }
  }

  if (def.mode === 'numeric') {
    const num = parseInt(value, 10);
    if (!Number.isFinite(num)) return null;
    const expr = def.numericExpr || `CAST(${col} AS INTEGER)`;
    switch (operator) {
      case 'equals':
      case 'is':
        return { sql: `${expr} = $${next()}`, params: [num] };
      case 'is not':
        return { sql: `${expr} != $${next()}`, params: [num] };
      case 'before':
      case 'less than':
        return { sql: `${expr} < $${next()}`, params: [num] };
      case 'after':
      case 'greater than':
        return { sql: `${expr} > $${next()}`, params: [num] };
      default:
        return null;
    }
  }

  if (def.mode === 'json') {
    // Columns store stringified JSON (either string arrays or {name} object
    // arrays). Treat operators as substring matches against the serialized
    // text. The same placeholder is referenced twice when extraColumn is
    // set, so only one param is pushed.
    const p = next();
    const ilike = `${col} ILIKE $${p}`;
    const extraIlike = def.extraColumn ? ` OR ${def.extraColumn} ILIKE $${p}` : '';
    const extraNot = def.extraColumn
      ? ` AND (${def.extraColumn} IS NULL OR ${def.extraColumn} NOT ILIKE $${p})`
      : '';
    switch (operator) {
      case 'contains':
      case 'equals':
      case 'is':
        return { sql: `(${ilike}${extraIlike})`, params: [`%${value}%`] };
      case 'starts with':
        return { sql: `(${ilike}${extraIlike})`, params: [`%"${value}%`] };
      case 'is not':
        return {
          sql: `((${col} IS NULL OR ${col} NOT ILIKE $${p})${extraNot})`,
          params: [`%${value}%`],
        };
      default:
        return null;
    }
  }

  // text mode
  switch (operator) {
    case 'contains':
      return { sql: `${col} ILIKE $${next()}`, params: [`%${value}%`] };
    case 'equals':
    case 'is':
      return { sql: `lower(${col}) = lower($${next()})`, params: [value] };
    case 'is not':
      return { sql: `lower(${col}) != lower($${next()})`, params: [value] };
    case 'starts with':
      return { sql: `${col} ILIKE $${next()}`, params: [`${value}%`] };
    default:
      return null;
  }
}

/** Artist ids credited for `role` (featured, composer, …), from the cached
 * library roles; no per-row scan of the credits. */
function artistIdsWithRole(libraryRoles: ArtistLibraryRoles, role: string): string[] {
  const wanted = role.trim().toLowerCase();
  const ids: string[] = [];
  libraryRoles.roles.forEach((roles, id) => { if (roles.includes(wanted)) ids.push(id); });
  return ids;
}

function buildCondition(
  view: 'artists' | 'albums',
  metadataType: string,
  operator: string,
  value: string,
  paramIdx: number,
  libraryRoles: ArtistLibraryRoles | null,
): BuildResult | null {
  if (!ALLOWED_OPERATORS.has(operator)) return null;

  if (view === 'artists' && metadataType === 'credit_role') {
    if (operator !== 'equals' || !libraryRoles) return null;
    return { sql: `artists.id = ANY($${paramIdx + 1}::uuid[])`, params: [artistIdsWithRole(libraryRoles, value)] };
  }

  // Anyone credited on one of the album's tracks: a credit of any role, or a
  // performer in the track's artist list ("A feat. B").
  if (view === 'albums' && metadataType === 'credit') {
    const name = value.trim();
    if (!name) return null;
    const p = paramIdx + 1;
    if (operator === 'contains') {
      return {
        sql: `albums.id IN (
          SELECT t.album_id FROM track_artist_credits c
            JOIN artists ca ON ca.id = c.artist_id
            JOIN tracks t ON t.id = c.track_id
           WHERE ca.name ILIKE $${p}
          UNION
          SELECT t.album_id FROM tracks t WHERE t.artists ILIKE $${p}
        )`,
        params: [`%${name}%`],
      };
    }
    if (operator === 'equals' || operator === 'is') {
      // The artist list is JSON, so an exact name is a quoted element.
      return {
        sql: `albums.id IN (
          SELECT t.album_id FROM track_artist_credits c
            JOIN artists ca ON ca.id = c.artist_id
            JOIN tracks t ON t.id = c.track_id
           WHERE lower(btrim(ca.name)) = lower($${p})
          UNION
          SELECT t.album_id FROM tracks t WHERE t.artists ILIKE '%' || to_json($${p}::text)::text || '%'
        )`,
        params: [name],
      };
    }
    return null;
  }
  const special = buildProfileCondition(view, metadataType, operator, value, paramIdx);
  if (special !== undefined) return special;

  const fields = view === 'artists' ? ARTIST_FIELDS : ALBUM_FIELDS;
  const def = fields[metadataType];
  if (!def) return null;

  if (view === 'albums' && metadataType === 'genre') {
    const parameter = `$${paramIdx + 1}`;
    const exact = operator === 'equals' || operator === 'is' || operator === 'is not';
    const positive = exact ? `lower(g.name) = lower(${parameter})` : `g.name ILIKE ${parameter}`;
    const pattern = exact ? value : operator === 'starts with' ? `${value}%` : `%${value}%`;
    if (operator === 'is not') {
      return {
        sql: `NOT EXISTS (
          SELECT 1 FROM tracks t
          JOIN track_genres tg ON tg.track_id = t.id
          JOIN genres g ON g.id = tg.genre_id
          WHERE t.album_id = albums.id AND ${positive}
        )`,
        params: [pattern],
      };
    }
    if (['contains', 'equals', 'is', 'starts with'].includes(operator)) {
      return {
        sql: `EXISTS (
          SELECT 1 FROM tracks t
          JOIN track_genres tg ON tg.track_id = t.id
          JOIN genres g ON g.id = tg.genre_id
          WHERE t.album_id = albums.id AND ${positive}
        )`,
        params: [pattern],
      };
    }
    return null;
  }

  const inner = buildInnerCondition(def, operator, value, paramIdx);
  if (!inner) return null;

  if (def.via === 'tracks') {
    return {
      sql: `EXISTS (SELECT 1 FROM tracks WHERE tracks.album_id = albums.id AND (${inner.sql}))`,
      params: inner.params,
    };
  }
  return inner;
}

const isListOperator = (operator: string) => operator === 'any of' || operator === 'none of';

/** A list value: a JSON array of names (or one name), trimmed, at most MAX_LIST_ITEMS. */
export function parseListValue(value: string): string[] {
  let items: unknown = value;
  if (value.trim().startsWith('[')) {
    try { items = JSON.parse(value); } catch { return []; }
  }
  const list = Array.isArray(items) ? items : [items];
  return [...new Set(list.filter((item): item is string => typeof item === 'string')
    .map(item => item.trim().slice(0, MAX_VALUE_LENGTH)).filter(Boolean))].slice(0, MAX_LIST_ITEMS);
}

/** A stored JSON list column as jsonb elements (strings or {name} objects); nothing for a malformed one. */
const jsonListSql = (col: string) =>
  `jsonb_array_elements(CASE WHEN pg_input_is_valid(${col}, 'jsonb') THEN CASE WHEN jsonb_typeof(${col}::jsonb) = 'array' THEN ${col}::jsonb END END)`;

/** A list element's name, lowercased: the string, or the object's name. */
const ELEMENT_NAME = `lower(btrim(COALESCE(e->>'name', e#>>'{}')))`;

/** A name comparison for a field the query matches by name: exact (is) or in part (contains). */
function nameMatch(column: string, operator: string, value: string, p: number): { sql: string; param: string } | null {
  const name = value.trim();
  if (!name) return null;
  if (operator === 'equals' || operator === 'is' || operator === 'is not') return { sql: `lower(${column}) = lower($${p})`, param: name };
  if (operator === 'contains') return { sql: `${column} ILIKE $${p}`, param: `%${name}%` };
  if (operator === 'starts with') return { sql: `${column} ILIKE $${p}`, param: `${name}%` };
  return null;
}

/**
 * Fields read from what Norsona worked out rather than one column: genres and
 * styles (the fused profiles, as Genre Browse and the pages show them), labels
 * (from the files: an album's tracks, an artist's own tracks and the labels
 * MusicBrainz or Wikidata relate it to) and collaborations. `undefined`: not
 * one of these.
 */
function buildProfileCondition(
  view: 'artists' | 'albums',
  metadataType: string,
  operator: string,
  value: string,
  paramIdx: number,
): BuildResult | null | undefined {
  const p = paramIdx + 1;
  const negate = operator === 'is not';
  const wrap = (exists: string, param?: unknown): BuildResult =>
    ({ sql: `${negate ? 'NOT ' : ''}EXISTS (${exists})`, params: param === undefined ? [] : [param] });

  if (metadataType === 'style' || (view === 'artists' && metadataType === 'genre')) {
    const isStyle = metadataType === 'style';
    const match = nameMatch(isStyle ? 's.name' : 'p.genre', operator, value, p);
    if (!match) return null;
    const table = view === 'artists' ? 'artist_styles' : 'album_styles';
    const owner = view === 'artists' ? 'p.artist_id = artists.id' : 'p.album_id = albums.id';
    return wrap(`SELECT 1 FROM ${table} p ${isStyle ? 'JOIN style s ON s.id = p.style_id' : ''}
      WHERE ${owner} AND p.style_id IS ${isStyle ? 'NOT ' : ''}NULL AND p.share >= ${STYLE_MIN_SHARE} AND ${match.sql}`, match.param);
  }

  if (metadataType === 'label') {
    const match = nameMatch('l.name', operator, value, p);
    if (!match) return null;
    if (view === 'albums') {
      return wrap(`SELECT 1 FROM tracks t JOIN track_label_credits c ON c.track_id = t.id JOIN labels l ON l.id = c.label_id
        WHERE t.album_id = albums.id AND c.outcome = 'label' AND ${match.sql}`, match.param);
    }
    const related = nameMatch('r.label_name', operator, value, p)!;
    return wrap(`SELECT 1 FROM tracks t JOIN track_label_credits c ON c.track_id = t.id JOIN labels l ON l.id = c.label_id
        WHERE t.artist_id = artists.id AND c.outcome = 'label' AND ${match.sql}
      UNION ALL
      SELECT 1 FROM artist_labels r WHERE r.artist_id = artists.id AND ${related.sql}`, match.param);
  }

  // Tags, any of a list or none of it: whole tag names, any case. Artists' tags include the providers' genres.
  if (isListOperator(operator) && ((view === 'artists' && metadataType === 'community_tags') || (view === 'albums' && metadataType === 'tags'))) {
    const names = parseListValue(value);
    if (names.length === 0) return null;
    const columns = view === 'artists' ? ['community_tags', 'genres'] : ['tags'];
    const anyMatch = columns.map(col => `EXISTS (SELECT 1 FROM ${jsonListSql(col)} e WHERE ${ELEMENT_NAME} = ANY($${p}::text[]))`).join(' OR ');
    return { sql: operator === 'any of' ? `(${anyMatch})` : `NOT (${anyMatch})`, params: [names.map(name => name.toLowerCase())] };
  }

  if (view === 'artists' && metadataType === 'collaboration') {
    if (operator !== 'is' && operator !== 'is not') return null;
    return wrap('SELECT 1 FROM artist_collab_members m WHERE m.collab_id = artists.id');
  }

  // A track flag the album has when any track has it: "is not" means none does.
  if (view === 'albums' && (metadataType === 'explicit' || metadataType === 'lossless')) {
    if (operator !== 'is' && operator !== 'is not') return null;
    return wrap(`SELECT 1 FROM tracks t WHERE t.album_id = albums.id AND t.${metadataType} IS TRUE`);
  }
  return undefined;
}

/** The tag names in JSON list columns (strings or {name} objects), counted once per artist or album; malformed lists are skipped. */
function tagValues(table: string, columns: string[], where: string): string {
  const elements = columns.map(col => `SELECT id, e FROM ${table}, ${jsonListSql(col)} e WHERE ${where}`).join(' UNION ALL ');
  return `SELECT ${ELEMENT_NAME} AS v, count(DISTINCT id) AS n FROM (${elements}) x
    WHERE jsonb_typeof(e) IN ('string', 'object') AND ${ELEMENT_NAME} <> '' GROUP BY 1`;
}

/** The values a field's suggestions offer, most used first. */
const VALUE_SOURCES: Record<'artists' | 'albums', Record<string, string>> = {
  artists: {
    genre: `SELECT genre AS v, count(*) AS n FROM artist_styles WHERE style_id IS NULL AND share >= ${STYLE_MIN_SHARE} GROUP BY 1`,
    style: `SELECT s.name AS v, count(*) AS n FROM artist_styles p JOIN style s ON s.id = p.style_id WHERE p.share >= ${STYLE_MIN_SHARE} GROUP BY 1`,
    label: `SELECT l.name AS v, count(DISTINCT t.artist_id) AS n FROM track_label_credits c JOIN labels l ON l.id = c.label_id JOIN tracks t ON t.id = c.track_id
      WHERE c.outcome = 'label' AND t.artist_id IS NOT NULL GROUP BY 1`,
    community_tags: tagValues('artists', ['community_tags', 'genres'], 'merged_into IS NULL'),
    area: `SELECT area AS v, count(*) AS n FROM artists WHERE merged_into IS NULL AND area IS NOT NULL AND area <> '' GROUP BY 1`,
    artist_type: `SELECT artist_type AS v, count(*) AS n FROM artists WHERE merged_into IS NULL AND artist_type IS NOT NULL AND artist_type <> '' GROUP BY 1`,
  },
  albums: {
    genre: `SELECT genre AS v, count(*) AS n FROM album_styles WHERE style_id IS NULL AND share >= ${STYLE_MIN_SHARE} GROUP BY 1`,
    style: `SELECT s.name AS v, count(*) AS n FROM album_styles p JOIN style s ON s.id = p.style_id WHERE p.share >= ${STYLE_MIN_SHARE} GROUP BY 1`,
    label: `SELECT l.name AS v, count(DISTINCT t.album_id) AS n FROM track_label_credits c JOIN labels l ON l.id = c.label_id JOIN tracks t ON t.id = c.track_id
      WHERE c.outcome = 'label' AND t.album_id IS NOT NULL GROUP BY 1`,
    tags: tagValues('albums', ['tags'], 'true'),
    release_type: `SELECT lower(release_type) AS v, count(DISTINCT album_id) AS n FROM tracks WHERE release_type IS NOT NULL AND release_type <> '' GROUP BY 1`,
    media: `SELECT media AS v, count(DISTINCT album_id) AS n FROM tracks WHERE media IS NOT NULL AND media <> '' GROUP BY 1`,
    release_country: `SELECT upper(release_country) AS v, count(DISTINCT album_id) AS n FROM tracks WHERE release_country IS NOT NULL AND release_country <> '' GROUP BY 1`,
  },
};
const MAX_VALUES = 500;

interface QueryCondition { metadataType: string; operator: string; value: string; }
interface QueryGroup { id: string; conditions: QueryCondition[]; }

function validateGroups(
  raw: unknown,
): { groups: QueryGroup[]; error?: undefined } | { error: string; groups?: undefined } {
  if (!Array.isArray(raw)) return { error: 'groups must be an array' };
  if (raw.length > MAX_GROUPS) return { error: `Maximum ${MAX_GROUPS} query groups allowed` };

  const groups: QueryGroup[] = [];
  for (const g of raw) {
    if (!g || typeof g !== 'object' || !Array.isArray((g as any).conditions)) {
      return { error: 'Each group must have a conditions array' };
    }
    const rawConds = (g as any).conditions;
    if (rawConds.length > MAX_CONDITIONS_PER_GROUP) {
      return { error: `Maximum ${MAX_CONDITIONS_PER_GROUP} conditions per group allowed` };
    }
    const conditions: QueryCondition[] = [];
    for (const c of rawConds) {
      if (!c || typeof c !== 'object') continue;
      const metadataType = String(c.metadataType || '');
      const operator = String(c.operator || '');
      const value = String(c.value || '').slice(0, isListOperator(String(c.operator || '')) ? MAX_VALUE_LENGTH * MAX_LIST_ITEMS : MAX_VALUE_LENGTH);
      conditions.push({ metadataType, operator, value });
    }
    if (conditions.length > 0) {
      groups.push({ id: String((g as any).id || ''), conditions });
    }
  }
  return { groups };
}

function buildSql(
  view: 'artists' | 'albums',
  groups: QueryGroup[],
  libraryRoles: ArtistLibraryRoles | null = null,
): BuildResult {
  const params: any[] = [];
  const groupClauses: string[] = [];
  for (const group of groups) {
    const condClauses: string[] = [];
    for (const cond of group.conditions) {
      const built = buildCondition(view, cond.metadataType, cond.operator, cond.value, params.length, libraryRoles);
      if (!built) continue;
      condClauses.push(built.sql);
      params.push(...built.params);
    }
    if (condClauses.length > 0) {
      groupClauses.push(`(${condClauses.join(' OR ')})`);
    }
  }
  if (groupClauses.length === 0) return { sql: '', params: [] };
  return { sql: ` AND (${groupClauses.join(' AND ')})`, params };
}

/** The values a field offers as suggestions: `{ values: [{ value, count }] }`, most used first. */
router.get('/values/:view/:field', consumeFilterRateLimit, async (req, res) => {
  const view = req.params.view === 'artists' || req.params.view === 'albums' ? req.params.view : null;
  const field = String(req.params.field);
  const source = view && Object.hasOwn(VALUE_SOURCES[view], field) ? VALUE_SOURCES[view][field] : undefined;
  if (!source) return res.status(404).json({ error: 'No values for that field' });
  try {
    const db = await initDB();
    const { rows } = await db.query(`SELECT v, n::int AS n FROM (${source}) x WHERE v IS NOT NULL ORDER BY n DESC, v LIMIT ${MAX_VALUES}`);
    res.json({ values: rows.map((row: any) => ({ value: String(row.v), count: row.n })) });
  } catch (error) {
    console.error('Filter values error:', error);
    res.status(500).json({ error: 'Failed to read filter values' });
  }
});

/**
 * The genre filter's data: each artist's or album's genres and styles (at least a fifth of it, as the
 * query's Genre and Style fields count them). `keys` lists each genre or style once; `members` maps an
 * artist or album id to indexes into `keys`. The list filters and counts what it shows from this.
 */
router.get('/genres/:view', consumeFilterRateLimit, async (req, res) => {
  const view = req.params.view === 'artists' || req.params.view === 'albums' ? req.params.view : null;
  if (!view) return res.status(404).json({ error: 'No genres for that view' });
  const table = view === 'artists' ? 'artist_styles' : 'album_styles';
  const owner = view === 'artists' ? 'artist_id' : 'album_id';
  try {
    const db = await initDB();
    const { rows } = await db.query(
      `SELECT p.${owner}::text AS id, p.genre, s.name AS style, s.label
         FROM ${table} p LEFT JOIN style s ON s.id = p.style_id
        WHERE p.share >= ${STYLE_MIN_SHARE}
        ORDER BY p.genre, s.name NULLS FIRST`,
    );
    const keys: { key: string; genre: string; style: string | null }[] = [];
    const index = new Map<string, number>();
    const members: Record<string, number[]> = {};
    for (const row of rows as { id: string; genre: string; style: string | null; label: string | null }[]) {
      const key = row.style ? (row.label || `${row.genre}---${row.style}`) : row.genre;
      let at = index.get(key);
      if (at === undefined) {
        at = keys.push({ key, genre: row.genre, style: row.style }) - 1;
        index.set(key, at);
      }
      (members[row.id] ??= []).push(at);
    }
    res.json({ keys, members });
  } catch (error) {
    console.error('Filter genres error:', error);
    res.status(500).json({ error: 'Failed to read genres' });
  }
});

router.post('/artists', consumeFilterRateLimit, async (req, res) => {
  try {
    const result = validateGroups(req.body.groups);
    if (result.error) return res.status(400).json({ error: result.error });
    const groups = result.groups!;
    if (groups.length === 0) return res.json({ ids: [] });

    const wantsRoles = groups.some(g => g.conditions.some(c => c.metadataType === 'credit_role'));
    const { sql, params } = buildSql('artists', groups, wantsRoles ? await getArtistLibraryRoles() : null);
    if (!sql) return res.json({ ids: [] });

    const db = await initDB();
    const query = `SELECT id FROM artists WHERE merged_into IS NULL${sql} LIMIT ${MAX_RESULT_IDS}`;
    const dbResult = await db.query(query, params);
    res.json({ ids: dbResult.rows.map((r: any) => r.id) });
  } catch (error) {
    console.error('Filter artists error:', error);
    res.status(500).json({ error: 'Failed to filter artists' });
  }
});

router.post('/albums', consumeFilterRateLimit, async (req, res) => {
  try {
    const result = validateGroups(req.body.groups);
    if (result.error) return res.status(400).json({ error: result.error });
    const groups = result.groups!;
    if (groups.length === 0) return res.json({ ids: [] });

    const { sql, params } = buildSql('albums', groups);
    if (!sql) return res.json({ ids: [] });

    const db = await initDB();
    const query = `SELECT id FROM albums WHERE 1=1${sql} LIMIT ${MAX_RESULT_IDS}`;
    const dbResult = await db.query(query, params);
    res.json({ ids: dbResult.rows.map((r: any) => r.id) });
  } catch (error) {
    console.error('Filter albums error:', error);
    res.status(500).json({ error: 'Failed to filter albums' });
  }
});

export default router;
