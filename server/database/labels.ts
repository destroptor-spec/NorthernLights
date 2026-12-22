import { initDB } from './index';

// Record labels (docs/record-labels.md): what the files say a label released.
// LABEL_MEMBERSHIP_SQL (and labelMembership, the same with a genre or style
// filter) is the one membership rule every label read builds on: a track
// belongs to a label when one of its label credits is that label (publisher
// credits and placeholders never count).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tracks ($1 = label id) of a label, as `tracks t`. */
export const LABEL_MEMBERSHIP_SQL = `
  SELECT t.* FROM tracks t
  WHERE EXISTS (SELECT 1 FROM track_label_credits c WHERE c.track_id = t.id AND c.label_id = $1::uuid)`;

/**
 * A genre or style a label page is narrowed to (docs/record-labels.md,
 * section 5): only the label's tracks the fused genres and styles put in it,
 * as Genre Browse counts them (a genre: its genre-level row; a style: its row).
 */
export interface LabelFilter { genre?: string; styleId?: number }

/**
 * The label's tracks, as `tracks t`, narrowed by `filter`. The label id is
 * pushed onto `params` first, so callers add theirs after it.
 */
export function labelMembership(labelId: string, params: unknown[], filter?: LabelFilter | null): string {
  params.push(labelId);
  const label = `$${params.length}`;
  let narrow = '';
  if (filter?.styleId !== undefined) {
    params.push(filter.styleId);
    narrow = ` AND EXISTS (SELECT 1 FROM track_styles ts WHERE ts.track_id = t.id AND ts.style_id = $${params.length})`;
  } else if (filter?.genre !== undefined) {
    params.push(filter.genre);
    narrow = ` AND EXISTS (SELECT 1 FROM track_styles ts WHERE ts.track_id = t.id AND ts.genre = $${params.length} AND ts.style_id IS NULL)`;
  }
  return `
  SELECT t.* FROM tracks t
  WHERE EXISTS (SELECT 1 FROM track_label_credits c WHERE c.track_id = t.id AND c.label_id = ${label}::uuid)${narrow}`;
}

/** A filter with the names a page shows; null when the genre or style doesn't exist. */
export interface ResolvedLabelFilter { genre: string; styleId: number | null; style: string | null }

export async function resolveLabelFilter(filter: LabelFilter): Promise<ResolvedLabelFilter | null> {
  const db = await initDB();
  if (filter.styleId !== undefined) {
    const row = (await db.query<{ genre: string; name: string }>('SELECT genre, name FROM style WHERE id = $1', [filter.styleId])).rows[0];
    return row ? { genre: row.genre, styleId: filter.styleId, style: row.name } : null;
  }
  if (filter.genre !== undefined) {
    const row = (await db.query<{ name: string }>('SELECT name FROM taxonomy_genre WHERE name = $1', [filter.genre])).rows[0];
    return row ? { genre: row.name, styleId: null, style: null } : null;
  }
  return null;
}

/** Pushes a value onto `params` and returns its placeholder. */
const bind = (params: unknown[], value: unknown) => { params.push(value); return `$${params.length}`; };

export interface LabelSummary {
  id: string;
  name: string;
  tracks: number;
  /** Distinct releases (albums); a compilation counts once. */
  releases: number;
  /** Performers on its tracks (Various Artists aside). */
  artists: number;
  /** Cover of its newest release that has one, for the page's hero. */
  artworkId: string | null;
}

/**
 * A label with the size of its catalogue in the library (with a filter, the
 * part of it in that genre or style); null when there is no such label.
 */
export async function getLabelSummary(labelId: string, filter?: LabelFilter | null): Promise<LabelSummary | null> {
  if (!UUID_RE.test(labelId)) return null;
  const db = await initDB();
  const params: unknown[] = [];
  const { rows } = await db.query<{ id: string; name: string; tracks: string; releases: string; artists: string; art_hash: string | null }>(`
    WITH m AS (${labelMembership(labelId, params, filter)})
    SELECT l.id, l.name,
           (SELECT count(*) FROM m) AS tracks,
           (SELECT count(DISTINCT m.album_id) FROM m) AS releases,
           (SELECT count(DISTINCT m.artist_id) FROM m JOIN artists a ON a.id = m.artist_id
             WHERE COALESCE(a.is_va_pseudo, FALSE) = FALSE) AS artists,
           (SELECT m.art_hash FROM m WHERE COALESCE(m.art_hash, '') <> ''
             ORDER BY COALESCE(m.release_date, m.original_date, m.year::text) DESC NULLS LAST,
                      m.album_id, m.track_number NULLS LAST, m.id
             LIMIT 1) AS art_hash
    FROM labels l WHERE l.id = $1::uuid`, params);
  const row = rows[0];
  return row ? {
    id: row.id, name: row.name, tracks: Number(row.tracks), releases: Number(row.releases),
    artists: Number(row.artists), artworkId: row.art_hash ?? null,
  } : null;
}

/**
 * Every track of a label, in catalogue order: newest release first, then by
 * release, disc and track. For Play, Shuffle and radio seeds.
 */
export async function getLabelTrackIds(labelId: string, filter?: LabelFilter | null): Promise<string[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const params: unknown[] = [];
  const { rows } = await db.query<{ id: string }>(`
    SELECT m.id FROM (${labelMembership(labelId, params, filter)}) m
    ORDER BY COALESCE(m.release_date, m.original_date, m.year::text) DESC NULLS LAST,
             m.album_id, m.disc_number NULLS FIRST, m.track_number NULLS LAST, m.id`, params);
  return rows.map((row) => row.id);
}

export interface TrackLabel {
  trackId: string;
  labelId: string;
  name: string;
  catalogNumber: string | null;
}

/** The labels of these tracks, in the order their files name them. */
export async function getTrackLabels(trackIds: string[]): Promise<TrackLabel[]> {
  if (!trackIds.length) return [];
  const db = await initDB();
  const { rows } = await db.query<{ track_id: string; label_id: string; name: string; catalog_number: string | null }>(`
    SELECT c.track_id, c.label_id, l.name, c.catalog_number
    FROM track_label_credits c JOIN labels l ON l.id = c.label_id
    WHERE c.track_id = ANY($1::text[])
    ORDER BY c.track_id, c.position`, [trackIds]);
  return rows.map((row) => ({ trackId: row.track_id, labelId: row.label_id, name: row.name, catalogNumber: row.catalog_number }));
}

export interface LabelRef { id: string; name: string }

/** Labels by id (unknown or malformed ids are left out), in no particular order. */
export async function getLabelRefsByIds(ids: string[]): Promise<LabelRef[]> {
  const valid = ids.filter((id) => UUID_RE.test(id));
  if (!valid.length) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; name: string }>('SELECT id, name FROM labels WHERE id = ANY($1::uuid[])', [valid]);
  return rows.map((row) => ({ id: String(row.id), name: row.name }));
}

/**
 * The labels of an album: every label its tracks credit, the one on most of
 * its tracks first (a co-release names several).
 */
export async function getAlbumLabels(albumId: string): Promise<LabelRef[]> {
  if (!UUID_RE.test(albumId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; name: string }>(`
    SELECT l.id, l.name
    FROM tracks t JOIN track_label_credits c ON c.track_id = t.id JOIN labels l ON l.id = c.label_id
    WHERE t.album_id = $1::uuid
    GROUP BY l.id, l.name
    ORDER BY count(*) DESC, min(c.position), l.name`, [albumId]);
  return rows.map((row) => ({ id: row.id, name: row.name }));
}

/** A label's releases, newest first: each album with how many of its tracks are on the label. */
export async function listLabelReleaseRows(labelId: string, offset: number, limit: number, filter?: LabelFilter | null) {
  if (!UUID_RE.test(labelId)) return { rows: [], hasMore: false };
  const db = await initDB();
  const params: unknown[] = [];
  const members = labelMembership(labelId, params, filter);
  const { rows } = await db.query<{ album_id: string; tracks: number }>(`
    SELECT m.album_id, count(*)::int AS tracks
    FROM (${members}) m JOIN albums a ON a.id = m.album_id
    GROUP BY m.album_id, a.title
    ORDER BY max(COALESCE(m.release_date, m.original_date, m.year::text)) DESC NULLS LAST, a.title, m.album_id
    LIMIT ${bind(params, limit + 1)} OFFSET ${bind(params, offset)}`, params);
  return {
    rows: rows.slice(0, limit).map((row) => ({ albumId: String(row.album_id), tracks: row.tracks })),
    hasMore: rows.length > limit,
  };
}

/** The performers on a label's tracks, by how many of its releases they're on (Various Artists aside). */
export async function listLabelArtistRows(labelId: string, offset: number, limit: number, filter?: LabelFilter | null) {
  if (!UUID_RE.test(labelId)) return { rows: [], hasMore: false };
  const db = await initDB();
  const params: unknown[] = [];
  const members = labelMembership(labelId, params, filter);
  const { rows } = await db.query<{ artist_id: string; releases: number; tracks: number }>(`
    SELECT m.artist_id, count(DISTINCT COALESCE(m.album_id::text, m.id))::int AS releases, count(*)::int AS tracks
    FROM (${members}) m JOIN artists a ON a.id = m.artist_id
    WHERE COALESCE(a.is_va_pseudo, FALSE) = FALSE
    GROUP BY m.artist_id, a.name
    ORDER BY releases DESC, tracks DESC, a.name, m.artist_id
    LIMIT ${bind(params, limit + 1)} OFFSET ${bind(params, offset)}`, params);
  return {
    rows: rows.slice(0, limit).map((row) => ({ artistId: String(row.artist_id), releases: row.releases, tracks: row.tracks })),
    hasMore: rows.length > limit,
  };
}

/**
 * What Play and Shuffle queue: the label's tracks in catalogue order, or a
 * random sample of the whole catalogue; at most `limit`.
 */
export async function getLabelQueueTrackIds(labelId: string, shuffle: boolean, limit: number, filter?: LabelFilter | null): Promise<string[]> {
  if (!shuffle) return (await getLabelTrackIds(labelId, filter)).slice(0, limit);
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const params: unknown[] = [];
  const members = labelMembership(labelId, params, filter);
  const { rows } = await db.query<{ id: string }>(
    `SELECT m.id FROM (${members}) m ORDER BY random() LIMIT ${bind(params, limit)}`, params);
  return rows.map((row) => row.id);
}

export interface LabelPopularCandidate {
  trackId: string;
  title: string;
  artistId: string | null;
  /** The track's artist, as Last.fm is asked for it. */
  artistName: string | null;
  /** Its MusicBrainz id, as ListenBrainz is asked for it. */
  artistMbid: string | null;
  /** Last.fm's listener count for the artist, when stored. */
  artistListeners: number | null;
  recordingMbid: string | null;
}

/**
 * A label's tracks for "Popular in your library", the version to show first:
 * the one on an album of its own over a compilation, then the earliest release.
 */
export async function getLabelPopularCandidates(labelId: string, limit: number, filter?: LabelFilter | null): Promise<LabelPopularCandidate[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const params: unknown[] = [];
  const members = labelMembership(labelId, params, filter);
  const { rows } = await db.query<{
    id: string; title: string | null; artist_id: string | null; mb_recording_id: string | null;
    artist_name: string | null; artist_mbid: string | null; artist_listeners: string | null;
  }>(`
    SELECT m.id, m.title, m.artist_id, m.mb_recording_id,
           COALESCE(ar.name, m.artist) AS artist_name, COALESCE(ar.mbid, m.mb_artist_id) AS artist_mbid, ar.listeners AS artist_listeners
    FROM (${members}) m LEFT JOIN albums a ON a.id = m.album_id LEFT JOIN artists ar ON ar.id = m.artist_id
    ORDER BY COALESCE(a.is_compilation, FALSE),
             COALESCE(m.original_date, m.release_date, m.year::text) NULLS LAST, m.id
    LIMIT ${bind(params, limit)}`, params);
  return rows
    .filter((row) => row.title?.trim())
    .map((row) => ({
      trackId: row.id,
      title: row.title!.trim(),
      artistId: row.artist_id,
      artistName: row.artist_name?.trim() || null,
      artistMbid: row.artist_mbid && UUID_RE.test(row.artist_mbid.trim()) ? row.artist_mbid.trim().toLowerCase() : null,
      artistListeners: row.artist_listeners && /^\d+$/.test(row.artist_listeners.trim()) ? Number(row.artist_listeners) : null,
      recordingMbid: row.mb_recording_id && UUID_RE.test(row.mb_recording_id.trim()) ? row.mb_recording_id.trim().toLowerCase() : null,
    }));
}

// ─── Identity and enrichment (docs/record-labels.md, section 2) ───────────
// A label's MusicBrainz id and what the providers said, read and written by
// services/labelEnrichment.service.ts. Files still decide membership: none of
// this adds a release to a label or takes one away.

export interface LabelDescription { text: string; source: 'wikipedia' | 'lastfm'; url: string }

export interface StoredLabelLogo {
  url: string;
  provider: 'fanarttv' | 'wikimedia';
  /** fanart.tv's image id, or the Commons file. */
  sourceId: string | null;
  monochrome: boolean;
  width: number;
  height: number;
}

export interface LabelIdentity {
  id: string;
  name: string;
  matchKey: string;
  mbid: string | null;
  mbidSource: 'release' | 'search' | 'review' | null;
  mbidCheckedAt: Date | null;
  type: string | null;
  area: string | null;
  begin: string | null;
  end: string | null;
  labelCode: number | null;
  wikidataId: string | null;
  links: Array<{ url: string; type: string }> | null;
  description: LabelDescription | null;
  infoReadAt: Date | null;
  logo: StoredLabelLogo | null;
  logoReadAt: Date | null;
}

/** A label's identity and stored provider data; null when there is no such label. */
export async function getLabelIdentity(labelId: string): Promise<LabelIdentity | null> {
  if (!UUID_RE.test(labelId)) return null;
  const db = await initDB();
  const { rows } = await db.query(`
    SELECT id, name, match_key, mbid, mbid_source, mbid_checked_at, mb_type, area, begin_date, end_date, label_code,
           wikidata_id, links, description, info_read_at, logo, logo_read_at
    FROM labels WHERE id = $1::uuid`, [labelId]);
  const row = rows[0];
  return row ? {
    id: row.id, name: row.name, matchKey: row.match_key, mbid: row.mbid ?? null, mbidSource: row.mbid_source ?? null,
    mbidCheckedAt: row.mbid_checked_at ?? null, type: row.mb_type ?? null, area: row.area ?? null,
    begin: row.begin_date ?? null, end: row.end_date ?? null, labelCode: row.label_code ?? null,
    wikidataId: row.wikidata_id ?? null, links: row.links ?? null, description: row.description ?? null,
    infoReadAt: row.info_read_at ?? null, logo: row.logo ?? null, logoReadAt: row.logo_read_at ?? null,
  } : null;
}

const RELEASE_MBID_SQL = `t.mb_album_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;

/**
 * The MusicBrainz releases the label's files name, best first for finding the
 * label on them: releases whose tracks credit only this label, then the most
 * tracks.
 */
export async function getLabelReleaseMbids(labelId: string, limit: number): Promise<string[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ mb_album_id: string }>(`
    SELECT lower(t.mb_album_id) AS mb_album_id
    FROM (${LABEL_MEMBERSHIP_SQL}) t
    WHERE ${RELEASE_MBID_SQL}
    GROUP BY lower(t.mb_album_id)
    ORDER BY bool_and(NOT EXISTS (
               SELECT 1 FROM track_label_credits o WHERE o.track_id = t.id AND o.label_id IS NOT NULL AND o.label_id <> $1::uuid
             )) DESC,
             count(*) DESC, lower(t.mb_album_id)
    LIMIT $2`, [labelId, limit]);
  return rows.map(row => row.mb_album_id);
}

/** Every spelling of the label in the files, most releases first. */
export async function getLabelSpellings(labelId: string): Promise<string[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ part: string }>(`
    SELECT c.part FROM track_label_credits c JOIN tracks t ON t.id = c.track_id
    WHERE c.label_id = $1::uuid
    GROUP BY c.part ORDER BY count(DISTINCT t.album_id) DESC, c.part`, [labelId]);
  return rows.map(row => row.part);
}

/** The labels credited on an album's tracks, with their match keys and MusicBrainz ids. */
export async function getAlbumLabelIdentities(albumId: string): Promise<Array<{ id: string; matchKey: string; mbid: string | null }>> {
  if (!albumId) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; match_key: string; mbid: string | null }>(`
    SELECT DISTINCT l.id, l.match_key, l.mbid
    FROM tracks t JOIN track_label_credits c ON c.track_id = t.id JOIN labels l ON l.id = c.label_id
    WHERE t.album_id::text = $1`, [String(albumId)]);
  return rows.map(row => ({ id: row.id, matchKey: row.match_key, mbid: row.mbid }));
}

/** The labels a release names (by MusicBrainz release id), for filling their ids from one release lookup. */
export async function getReleaseLabelIdentities(releaseMbid: string): Promise<Array<{ id: string; matchKey: string; mbid: string | null }>> {
  if (!UUID_RE.test(releaseMbid)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; match_key: string; mbid: string | null }>(`
    SELECT DISTINCT l.id, l.match_key, l.mbid
    FROM tracks t JOIN track_label_credits c ON c.track_id = t.id JOIN labels l ON l.id = c.label_id
    WHERE lower(t.mb_album_id) = lower($1)`, [releaseMbid]);
  return rows.map(row => ({ id: row.id, matchKey: row.match_key, mbid: row.mbid }));
}

/** Another label that already has this MusicBrainz id, with its release count; null when none. */
export async function findLabelByMbid(mbid: string, exceptId: string): Promise<{ id: string; releases: number; mbidSource: string | null } | null> {
  if (!UUID_RE.test(mbid) || !UUID_RE.test(exceptId)) return null;
  const db = await initDB();
  const { rows } = await db.query<{ id: string; releases: string; mbid_source: string | null }>(`
    SELECT l.id, l.mbid_source,
           (SELECT count(DISTINCT t.album_id) FROM track_label_credits c JOIN tracks t ON t.id = c.track_id WHERE c.label_id = l.id) AS releases
    FROM labels l WHERE l.mbid = $1::uuid AND l.id <> $2::uuid
    ORDER BY l.created_at, l.id LIMIT 1`, [mbid, exceptId]);
  return rows[0] ? { id: rows[0].id, releases: Number(rows[0].releases), mbidSource: rows[0].mbid_source } : null;
}

/** Releases of a label (distinct albums). */
export async function countLabelReleases(labelId: string): Promise<number> {
  if (!UUID_RE.test(labelId)) return 0;
  const db = await initDB();
  const { rows } = await db.query<{ n: string }>(`
    SELECT count(DISTINCT t.album_id) AS n FROM track_label_credits c JOIN tracks t ON t.id = c.track_id WHERE c.label_id = $1::uuid`, [labelId]);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Labels on at least `minReleases` releases that have no MusicBrainz id and
 * weren't looked up in `recheckDays` days, most releases first: the background
 * lookup's queue.
 */
export async function listLabelsAwaitingMbid(minReleases: number, recheckDays: number, limit: number, skip: string[] = []): Promise<string[]> {
  const db = await initDB();
  const { rows } = await db.query<{ id: string }>(`
    SELECT l.id
    FROM labels l
    JOIN track_label_credits c ON c.label_id = l.id
    JOIN tracks t ON t.id = c.track_id
    WHERE l.mbid IS NULL
      AND (l.mbid_checked_at IS NULL OR l.mbid_checked_at < NOW() - make_interval(days => $2::int))
      AND NOT (l.id = ANY($4::uuid[]))
    GROUP BY l.id
    HAVING count(DISTINCT t.album_id) >= $1::int
    ORDER BY count(DISTINCT t.album_id) DESC, l.id
    LIMIT $3`, [minReleases, recheckDays, limit, skip.filter(id => UUID_RE.test(id))]);
  return rows.map(row => row.id);
}

/** Records a lookup: the id found (unless review set one), or none; either way, when it was asked. */
export async function setLabelMbid(labelId: string, mbid: string | null, source: 'release' | 'search' | null): Promise<void> {
  if (!UUID_RE.test(labelId)) return;
  const db = await initDB();
  if (mbid && UUID_RE.test(mbid) && source) {
    await db.query(`
      UPDATE labels SET mbid = $2::uuid, mbid_source = $3, mbid_checked_at = NOW(), mb_suggestion = NULL
      WHERE id = $1::uuid AND mbid_source IS DISTINCT FROM 'review'`, [labelId, mbid, source]);
  } else {
    await db.query('UPDATE labels SET mbid_checked_at = NOW() WHERE id = $1::uuid', [labelId]);
  }
}

/** MusicBrainz's label for one of this label's releases under another name, kept for review (labels.mb_suggestion). */
export interface LabelMbSuggestion { mbid: string; name: string; releaseMbid: string }

export async function setLabelMbSuggestion(labelId: string, suggestion: LabelMbSuggestion): Promise<void> {
  if (!UUID_RE.test(labelId) || !UUID_RE.test(suggestion.mbid)) return;
  const db = await initDB();
  await db.query('UPDATE labels SET mb_suggestion = $2::jsonb WHERE id = $1::uuid AND mbid IS NULL', [labelId, JSON.stringify(suggestion)]);
}

export interface LabelRelationRow {
  kind: 'owns' | 'owned-by' | 'renamed-to' | 'renamed-from' | 'founder' | 'personal-label-of' | 'contract';
  targetMbid: string;
  targetName: string;
  begin: string | null;
  end: string | null;
}

export interface LabelInfoToSave {
  type: string | null;
  area: string | null;
  begin: string | null;
  end: string | null;
  labelCode: number | null;
  wikidataId: string | null;
  links: Array<{ url: string; type: string }>;
  description: LabelDescription | null;
  relations: LabelRelationRow[];
}

/**
 * Keeps what the providers said about a label. `complete`: every provider
 * asked answered, so it is kept 90 days; otherwise it is asked again next time.
 */
export async function saveLabelInfo(labelId: string, info: LabelInfoToSave, complete: boolean): Promise<void> {
  if (!UUID_RE.test(labelId)) return;
  const db = await initDB();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(`
      UPDATE labels SET mb_type = $2, area = $3, begin_date = $4, end_date = $5, label_code = $6, wikidata_id = $7,
             links = $8::jsonb, description = $9::jsonb, info_read_at = CASE WHEN $10::boolean THEN NOW() ELSE NULL END
      WHERE id = $1::uuid`,
      [labelId, info.type, info.area, info.begin, info.end, info.labelCode, info.wikidataId,
        JSON.stringify(info.links), info.description ? JSON.stringify(info.description) : null, complete]);
    if (updated.rowCount) {
      await client.query('DELETE FROM label_relations WHERE label_id = $1::uuid', [labelId]);
      const rows = info.relations.filter(r => UUID_RE.test(r.targetMbid));
      if (rows.length) {
        await client.query(`
          INSERT INTO label_relations (label_id, kind, target_mbid, target_name, begin_date, end_date)
          SELECT $1::uuid, * FROM unnest($2::text[], $3::uuid[], $4::text[], $5::text[], $6::text[])
          ON CONFLICT DO NOTHING`,
          [labelId, rows.map(r => r.kind), rows.map(r => r.targetMbid), rows.map(r => r.targetName),
            rows.map(r => r.begin), rows.map(r => r.end)]);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Keeps a label's logo, or that none was found; kept 90 days either way. */
export async function saveLabelLogo(labelId: string, logo: StoredLabelLogo | null): Promise<void> {
  if (!UUID_RE.test(labelId)) return;
  const db = await initDB();
  await db.query('UPDATE labels SET logo = $2::jsonb, logo_read_at = NOW() WHERE id = $1::uuid',
    [labelId, logo ? JSON.stringify(logo) : null]);
}

export interface LabelRelationTarget extends LabelRelationRow {
  /** The library label with that MusicBrainz id, when there is one. */
  labelId: string | null;
  /** The library artist with that MusicBrainz id, when there is one. */
  artistId: string | null;
}

/** A label's stored relations, each matched to the library's labels and artists by MusicBrainz id. */
export async function getLabelRelationTargets(labelId: string): Promise<LabelRelationTarget[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const { rows } = await db.query(`
    SELECT r.kind, r.target_mbid, r.target_name, r.begin_date, r.end_date,
           (SELECT o.id FROM labels o WHERE o.mbid = r.target_mbid AND o.id <> r.label_id ORDER BY o.created_at LIMIT 1) AS label_id,
           (SELECT a.id FROM artists a WHERE a.mbid = r.target_mbid::text AND a.merged_into IS NULL ORDER BY a.id LIMIT 1) AS artist_id
    FROM label_relations r
    WHERE r.label_id = $1::uuid
    ORDER BY r.kind, r.begin_date NULLS LAST, r.target_name`, [labelId]);
  return rows.map(row => ({
    kind: row.kind, targetMbid: row.target_mbid, targetName: row.target_name, begin: row.begin_date ?? null,
    end: row.end_date ?? null, labelId: row.label_id ?? null, artistId: row.artist_id == null ? null : String(row.artist_id),
  }));
}

/** Library artists with this name (case aside), Various Artists aside, with their MusicBrainz ids. */
export async function findLibraryArtistsNamed(name: string): Promise<Array<{ id: string; mbid: string | null }>> {
  const trimmed = name.trim();
  if (!trimmed) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string | number; mbid: string | null }>(`
    SELECT a.id, a.mbid FROM artists a
    WHERE lower(a.name) = lower($1) AND a.merged_into IS NULL AND COALESCE(a.is_va_pseudo, FALSE) = FALSE`, [trimmed]);
  return rows.map(row => ({ id: String(row.id), mbid: row.mbid ? row.mbid.toLowerCase() : null }));
}

// ─── An artist's labels (docs/record-labels.md, section 4) ──────────────────

export type ArtistLabelSource = 'musicbrainz' | 'wikidata';
/** founder, personal (the artist's own label), contract (MusicBrainz), signed (Wikidata's "record label"). */
export type ArtistLabelKind = 'founder' | 'personal' | 'contract' | 'signed';

export interface ArtistLabelToSave {
  kind: ArtistLabelKind;
  labelMbid: string;
  labelName: string;
  begin: string | null;
  end: string | null;
}

export interface ArtistLabelState {
  id: string;
  name: string;
  mbid: string | null;
  /** The Wikidata item its stored MusicBrainz links name, if any. */
  wikidataId: string | null;
  mbReadAt: Date | null;
  wikidataReadAt: Date | null;
}

/** What is known about reading an artist's labels; null when there is no such artist. */
export async function getArtistLabelState(artistId: string): Promise<ArtistLabelState | null> {
  if (!UUID_RE.test(artistId)) return null;
  const db = await initDB();
  const { rows } = await db.query(`
    SELECT id, name, mbid, links, labels_mb_read_at, labels_wikidata_read_at
    FROM artists WHERE id = $1::uuid`, [artistId]);
  const row = rows[0];
  if (!row) return null;
  let wikidataId: string | null = null;
  try {
    const links = typeof row.links === 'string' ? JSON.parse(row.links) : row.links;
    for (const link of Array.isArray(links) ? links : []) {
      const id = link?.type === 'wikidata' ? /\/wiki\/(Q\d+)$/.exec(String(link.url ?? ''))?.[1] : undefined;
      if (id) { wikidataId = id; break; }
    }
  } catch { /* unreadable links: no Wikidata item */ }
  return {
    id: String(row.id),
    name: row.name,
    mbid: typeof row.mbid === 'string' && UUID_RE.test(row.mbid) ? row.mbid.toLowerCase() : null,
    wikidataId,
    mbReadAt: row.labels_mb_read_at ?? null,
    wikidataReadAt: row.labels_wikidata_read_at ?? null,
  };
}

/** Replaces what one source says about an artist's labels, and notes when it was read. */
export async function saveArtistLabelRelations(artistId: string, source: ArtistLabelSource, relations: ArtistLabelToSave[]): Promise<void> {
  if (!UUID_RE.test(artistId)) return;
  const valid = relations.filter((r, i) => UUID_RE.test(r.labelMbid)
    && relations.findIndex(o => o.kind === r.kind && o.labelMbid.toLowerCase() === r.labelMbid.toLowerCase()) === i);
  const db = await initDB();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // The artist may be gone (merged and deleted) by the time a lookup answers.
    const { rowCount } = await client.query(
      `UPDATE artists SET ${source === 'musicbrainz' ? 'labels_mb_read_at' : 'labels_wikidata_read_at'} = NOW() WHERE id = $1::uuid`, [artistId]);
    if (rowCount) {
      await client.query('DELETE FROM artist_labels WHERE artist_id = $1::uuid AND source = $2', [artistId, source]);
      for (const r of valid) {
        await client.query(`
          INSERT INTO artist_labels (artist_id, source, kind, label_mbid, label_name, begin_date, end_date)
          VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6, $7)`,
          [artistId, source, r.kind, r.labelMbid.toLowerCase(), r.labelName, r.begin, r.end]);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** The labels on an artist's own tracks, from the files: most releases first. */
export async function getArtistCatalogueLabels(artistId: string): Promise<Array<{ labelId: string; name: string; releases: number }>> {
  if (!UUID_RE.test(artistId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; name: string; releases: number }>(`
    SELECT l.id, l.name, count(DISTINCT COALESCE(t.album_id::text, t.id))::int AS releases
    FROM tracks t
    JOIN track_label_credits c ON c.track_id = t.id AND c.label_id IS NOT NULL
    JOIN labels l ON l.id = c.label_id
    WHERE t.artist_id = $1::uuid
    GROUP BY l.id, l.name
    ORDER BY releases DESC, l.name`, [artistId]);
  return rows.map(row => ({ labelId: row.id, name: row.name, releases: row.releases }));
}

/** What the providers say about an artist's labels, for the labels in the library (matched by MusicBrainz id). */
export async function getArtistLibraryLabelRelations(artistId: string): Promise<Array<{
  labelId: string; name: string; providerName: string; source: ArtistLabelSource; kind: ArtistLabelKind; begin: string | null; end: string | null;
}>> {
  if (!UUID_RE.test(artistId)) return [];
  const db = await initDB();
  const { rows } = await db.query(`
    SELECT l.id, l.name, r.label_name, r.source, r.kind, r.begin_date, r.end_date
    FROM artist_labels r JOIN labels l ON l.mbid = r.label_mbid
    WHERE r.artist_id = $1::uuid
    ORDER BY l.name, r.kind, r.source`, [artistId]);
  return rows.map(row => ({
    labelId: row.id, name: row.name, providerName: row.label_name, source: row.source, kind: row.kind,
    begin: row.begin_date ?? null, end: row.end_date ?? null,
  }));
}

/** Every spelling the files use for each of these labels. */
export async function getLabelSpellingsFor(labelIds: string[]): Promise<Map<string, string[]>> {
  const ids = [...new Set(labelIds.filter(id => UUID_RE.test(id)))];
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const db = await initDB();
  const { rows } = await db.query<{ label_id: string; part: string }>(`
    SELECT DISTINCT c.label_id, c.part FROM track_label_credits c
    WHERE c.label_id = ANY($1::uuid[]) ORDER BY c.label_id, c.part`, [ids]);
  for (const row of rows) out.set(row.label_id, [...(out.get(row.label_id) ?? []), row.part]);
  return out;
}

/** Library artists the providers relate to a label (by its MusicBrainz id), from the artists' side. */
export async function getLabelArtistRelations(labelMbid: string): Promise<Array<{
  artistId: string; name: string; source: ArtistLabelSource; kind: ArtistLabelKind; begin: string | null; end: string | null;
}>> {
  if (!UUID_RE.test(labelMbid)) return [];
  const db = await initDB();
  const { rows } = await db.query(`
    SELECT a.id, a.name, r.source, r.kind, r.begin_date, r.end_date
    FROM artist_labels r JOIN artists a ON a.id = r.artist_id
    WHERE r.label_mbid = $1::uuid AND a.merged_into IS NULL AND COALESCE(a.is_va_pseudo, FALSE) = FALSE
    ORDER BY a.name, r.kind, r.source`, [labelMbid]);
  return rows.map(row => ({
    artistId: String(row.id), name: row.name, source: row.source, kind: row.kind, begin: row.begin_date ?? null, end: row.end_date ?? null,
  }));
}
