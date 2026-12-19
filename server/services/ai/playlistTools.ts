// Tools for Generate a Playlist (#325): read-only lookups in the library so
// the AI can ground its recipe (real seed songs and artists, excluded
// artists, tags, and a dry run of the recipe) before the engine picks the
// songs. Nothing here calls an outside service. All start off until a blind
// A/B shows they help (#21); my_listening also sends a user's listening to
// the AI provider, so it stays an explicit choice.
import { getSimilarArtistsByAudioProfile, initDB } from '../../database';
import { searchLibrary } from '../../database/librarySearch';
import { getSongDedupKey } from '../candidatePool.service';
import { originFilterOf, originFilterSql } from '../recommendation.service';
import { tagKey } from '../genreTaxonomy/data';
import { groundingFilters, groundingOf, resolveGrounding, ARTIST_TAG_MIN_WEIGHT } from '../playlistRecipe';
import { STRONG_MEMBER } from '../aiPlaylistScore.service';
import { STYLE_REQUEST_FOCUS } from '../aiPlaylistSupport';
import type { AiTool } from './tools';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_PLAYLIST_LENGTH = 20;
const SAMPLE = 12;
/** Rows read to count songs for check_recipe; past this the answer is "at least". */
const COUNT_CAP = 3000;

const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const number = (value: unknown) => (value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null);
const list = (value: unknown, max = 10) => (Array.isArray(value) ? value : value == null ? [] : [value])
  .map(item => String(item).trim()).filter(Boolean).slice(0, max);
const compact = <T extends Record<string, unknown>>(object: T) =>
  Object.fromEntries(Object.entries(object).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)));

/** SQL binder: returns "$n" for each value. */
function binder() {
  const values: unknown[] = [];
  return { values, bind: (value: unknown) => { values.push(value); return `$${values.length}`; } };
}

/** Style and genre names → style ids and genre names the library knows (case ignored). */
async function resolveStyleNames(names: string[]): Promise<{ styleIds: number[]; genres: string[]; unknown: string[] }> {
  if (!names.length) return { styleIds: [], genres: [], unknown: [] };
  const db = await initDB();
  const keys = names.map(name => name.toLowerCase());
  const [styles, genres] = await Promise.all([
    db.query(`SELECT id, lower(name) AS key FROM style WHERE lower(name) = ANY($1::text[]) OR lower(label) = ANY($1::text[])`, [keys]),
    db.query(`SELECT name, lower(name) AS key FROM taxonomy_genre WHERE lower(name) = ANY($1::text[])`, [keys]),
  ]);
  const found = new Set([...styles.rows.map((r: any) => r.key), ...genres.rows.map((r: any) => r.key)]);
  return {
    styleIds: styles.rows.map((r: any) => Number(r.id)),
    genres: genres.rows.filter((r: any) => !styles.rows.some((s: any) => s.key === r.key)).map((r: any) => String(r.name)),
    unknown: names.filter(name => !found.has(name.toLowerCase())),
  };
}

const membersSql = (styleIds: number[], genres: string[], minStrength: number, bind: (v: unknown) => string) =>
  `EXISTS (SELECT 1 FROM track_styles ms WHERE ms.track_id = t.id
    AND (ms.style_id = ANY(${bind(styleIds)}::int[]) OR (ms.style_id IS NULL AND ms.genre = ANY(${bind(genres)}::text[])))
    AND ms.strength >= ${bind(minStrength)})`;

const trackLine = (r: any) => compact({ id: r.id, title: r.title, artist: r.artist, album: r.album, year: r.year ?? undefined });

export const searchLibraryTool: AiTool = {
  name: 'search_library',
  label: 'Search the library',
  summary: 'Finds artists, albums, songs and styles in the library by name, with their ids.',
  touches: 'library',
  features: ['customPlaylist'],
  defaultOn: false,
  description: 'Search the listener\'s library by name. Returns matching artists, albums, songs and genres/styles with their ids, to use in seed_tracks, seed_artists and exclude_artists.',
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'A name: artist, album, song, genre or style' } },
    required: ['query'],
  },
  run: async (args) => {
    const query = text(args.query, 120);
    if (!query) return { error: 'query is required' };
    const db = await initDB();
    const found = await searchLibrary(query, null, { artistLimit: 6, albumLimit: 6, trackLimit: 8, labelLimit: 0 });
    const trackIds = found.tracks.map((t: any) => String(t.id));
    const tracks = trackIds.length ? (await db.query(
      `SELECT id, title, artist, album, COALESCE(original_year, year) AS year FROM tracks WHERE id = ANY($1::text[])`, [trackIds])).rows : [];
    const styles = (await db.query(`
      SELECT s.name, s.genre, (SELECT COUNT(*) FROM track_styles ts WHERE ts.style_id = s.id AND ts.strength >= $2)::int AS tracks
      FROM style s WHERE s.name ILIKE $1 OR s.genre ILIKE $1 ORDER BY tracks DESC LIMIT 8`,
    [`%${query.replace(/[\\%_]/g, '\\$&')}%`, STRONG_MEMBER])).rows.filter((r: any) => r.tracks > 0);
    return compact({
      artists: found.artists.map((a: any) => compact({ id: a.id, name: a.name, country: a.country })),
      albums: found.albums.map((a: any) => compact({ id: a.id, title: a.title, artist: a.artist_name, year: a.release_year })),
      songs: trackIds.map(id => tracks.find((t: any) => t.id === id)).filter(Boolean).map(trackLine),
      styles: styles.map((s: any) => ({ name: s.name, genre: s.genre, tracks: s.tracks })),
    });
  },
};

export const getArtistTool: AiTool = {
  name: 'get_artist',
  label: 'Artist details',
  summary: "Reads an artist in the library: styles, years, country, albums, best-known songs, similar artists.",
  touches: 'library',
  features: ['customPlaylist'],
  defaultOn: false,
  description: "Get an artist in the listener's library by id: country, years active in the library, styles, albums, their most played songs (with ids) and similar-sounding artists in the library.",
  parameters: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The artist id from search_library' } },
    required: ['id'],
  },
  run: async (args) => {
    const id = text(args.id, 60);
    if (!UUID.test(id)) return { error: 'id must be an artist id from search_library' };
    const db = await initDB();
    const artist = (await db.query(`SELECT id, name, country, artist_type, lifespan_begin, lifespan_end FROM artists WHERE id = $1`, [id])).rows[0];
    if (!artist) return { error: 'No such artist in the library' };
    const [styles, stats, songs, albums, similar, collabs] = await Promise.all([
      db.query(`SELECT COALESCE(s.name, a.genre) AS name, round(a.share::numeric, 2) AS share FROM artist_styles a LEFT JOIN style s ON s.id = a.style_id
        WHERE a.artist_id = $1 ORDER BY a.share DESC LIMIT 6`, [id]),
      db.query(`SELECT COUNT(*)::int AS tracks, MIN(COALESCE(original_year, year)) AS first, MAX(COALESCE(original_year, year)) AS last FROM tracks WHERE artist_id = $1`, [id]),
      db.query(`SELECT id, title, artist, album, COALESCE(original_year, year) AS year FROM tracks WHERE artist_id = $1
        ORDER BY COALESCE(play_count, 0) DESC, title LIMIT 8`, [id]),
      db.query(`SELECT DISTINCT ON (t.album_id) t.album_id AS id, t.album AS title, COALESCE(t.original_year, t.year) AS year FROM tracks t
        WHERE t.artist_id = $1 AND t.album_id IS NOT NULL ORDER BY t.album_id, year LIMIT 12`, [id]),
      getSimilarArtistsByAudioProfile(id, 6).catch(() => []),
      db.query(`SELECT a.id, a.name, 'collaboration' AS role FROM artist_collab_members m JOIN artists a ON a.id = m.collab_id WHERE m.member_id = $1
        UNION ALL SELECT a.id, a.name, 'member' FROM artist_collab_members m JOIN artists a ON a.id = m.member_id WHERE m.collab_id = $1`, [id]),
    ]);
    const s = stats.rows[0] ?? {};
    return compact({
      id: artist.id,
      name: artist.name,
      type: artist.artist_type,
      country: artist.country,
      active: artist.lifespan_begin || artist.lifespan_end ? `${artist.lifespan_begin ?? '?'}–${artist.lifespan_end ?? ''}` : null,
      tracksInLibrary: s.tracks,
      yearsInLibrary: s.first ? `${s.first}–${s.last}` : null,
      styles: styles.rows.map((r: any) => `${r.name} ${r.share}`),
      albums: albums.rows.sort((a: any, b: any) => (a.year ?? 0) - (b.year ?? 0)).map((r: any) => compact({ id: r.id, title: r.title, year: r.year })),
      mostPlayed: songs.rows.map(trackLine),
      similarInLibrary: (similar as any[]).map((r: any) => compact({ id: r.id ?? r.artist_id, name: r.name })),
      collaborations: collabs.rows.filter((r: any) => r.role === 'collaboration').map((r: any) => ({ id: r.id, name: r.name })),
      members: collabs.rows.filter((r: any) => r.role === 'member').map((r: any) => ({ id: r.id, name: r.name })),
    });
  },
};

export const getAlbumTool: AiTool = {
  name: 'get_album',
  label: 'Album details',
  summary: 'Reads an album in the library: artist, year, styles and its songs with ids.',
  touches: 'library',
  features: ['customPlaylist'],
  defaultOn: false,
  description: "Get an album in the listener's library by id: artist, year, styles and its songs (with ids, for seed_tracks).",
  parameters: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The album id from search_library or get_artist' } },
    required: ['id'],
  },
  run: async (args) => {
    const id = text(args.id, 60);
    if (!UUID.test(id)) return { error: 'id must be an album id from search_library or get_artist' };
    const db = await initDB();
    const album = (await db.query(`SELECT id, title, artist_name, release_year FROM albums WHERE id = $1`, [id])).rows[0];
    if (!album) return { error: 'No such album in the library' };
    const [tracks, styles] = await Promise.all([
      db.query(`SELECT id, title, artist, COALESCE(original_year, year) AS year FROM tracks WHERE album_id = $1
        ORDER BY disc_number NULLS FIRST, track_number NULLS LAST, title LIMIT 40`, [id]),
      db.query(`SELECT COALESCE(s.name, ts.genre) AS name, COUNT(*)::int AS tracks FROM track_styles ts JOIN tracks t ON t.id = ts.track_id
        LEFT JOIN style s ON s.id = ts.style_id WHERE t.album_id = $1 AND ts.strength >= $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, [id, STRONG_MEMBER]),
    ]);
    return compact({
      id: album.id,
      title: album.title,
      artist: album.artist_name,
      year: album.release_year,
      styles: styles.rows.map((r: any) => r.name),
      songs: tracks.rows.map((r: any) => compact({ id: r.id, title: r.title, artist: r.artist !== album.artist_name ? r.artist : undefined })),
    });
  },
};

export const searchTagsTool: AiTool = {
  name: 'search_tags',
  label: 'Search tags',
  summary: "Finds tags like \"christmas\" or \"soundtrack\" in the files' own tags, artists' tags and titles, with how many tracks carry them.",
  touches: 'library',
  features: ['customPlaylist'],
  defaultOn: false,
  description: "Find tags matching a word (\"christmas\", \"xmas\", \"soundtrack\", \"live\", \"cover\") for themes that are not a genre or style: the songs' own file tags and how many songs have the word in their title or album (those keys go in required_tags), and artists tagged with it on Last.fm or MusicBrainz (their ids can go in seed_artists; an artist's tag doesn't make every song of theirs fit).",
  parameters: {
    type: 'object',
    properties: { word: { type: 'string', description: 'One word or short phrase, in any language' } },
    required: ['word'],
  },
  run: async (args) => {
    const word = text(args.word, 60);
    const key = tagKey(word);
    if (!key || key.length < 2) return { error: 'word is required' };
    const db = await initDB();
    const like = `%${key.replace(/[\\%_]/g, '\\$&')}%`;
    const [fileTags, artistTags, titles] = await Promise.all([
      db.query(`SELECT tt.tag_key AS tag, COUNT(DISTINCT tt.track_id)::int AS tracks, COUNT(DISTINCT t.artist_id)::int AS artists
        FROM track_tags tt JOIN tracks t ON t.id = tt.track_id WHERE tt.tag_key LIKE $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, [like]),
      db.query(`SELECT at.tag_key AS tag, COUNT(DISTINCT at.artist_id)::int AS artists,
          (array_agg(json_build_object('id', a.id, 'name', a.name) ORDER BY at.weight DESC))[1:5] AS examples
        FROM artist_tags at JOIN artists a ON a.id = at.artist_id
        WHERE at.tag_key LIKE $1 AND at.weight >= $2 AND EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = at.artist_id)
        GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, [like, ARTIST_TAG_MIN_WEIGHT]),
      db.query(`SELECT COUNT(*)::int AS tracks, COUNT(DISTINCT artist_id)::int AS artists FROM tracks
        WHERE title ~* $1 OR COALESCE(album, '') ~* $1`, [`\\m${key.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().replace(/ +/g, '\\s+')}\\M`]),
    ]);
    // Ready for required_tags: the word itself (titles and albums naming it)
    // and the file tags containing it, so "christmas" isn't narrowed to the
    // few files tagged "christmas music".
    const requiredTags = [...new Set([key, ...fileTags.rows.map((r: any) => String(r.tag))])].slice(0, 5);
    return {
      requiredTags,
      fileTags: fileTags.rows,
      titlesOrAlbumsNaming: { word: key, ...titles.rows[0] },
      artistsTagged: artistTags.rows,
      note: 'Put requiredTags (or the ones that fit) in required_tags: a song matches when it has one as a file tag, or its title or album names one. Artists tagged with the word are only ideas for seed_artists.',
    };
  },
};

/** Shared by find_tracks and check_recipe: the recipe's filters as SQL on `t`. */
async function recipeWhere(args: Record<string, unknown>, bind: (v: unknown) => string, opts: { styles: 'members' | 'strong' | 'none' }) {
  const where = ['tf.acoustic_vector_8d IS NOT NULL', 't.duration > 90'];
  const notes: string[] = [];
  const styleNames = [...list(args.target_genres, 4), ...list(args.styles, 4), ...(text(args.style) ? [text(args.style)] : [])];
  const styles = await resolveStyleNames(styleNames);
  if (styles.unknown.length) notes.push(`Not genres or styles in this library: ${styles.unknown.join(', ')}.`);
  const hasStyles = styles.styleIds.length + styles.genres.length > 0;
  const origin = originFilterOf({
    countries: args.countries ?? args.country, languages: args.languages ?? args.language,
    year_from: args.year_from, year_to: args.year_to, vocals: args.vocals,
  });
  const originSql = originFilterSql(origin, bind);
  if (originSql) where.push(originSql);
  const grounding = await resolveGrounding(await initDB(), groundingOf({
    exclude_artists: args.exclude_artists,
    required_tags: args.required_tags ?? (text(args.tag) ? [text(args.tag)] : undefined),
  }));
  where.push(...groundingFilters(grounding, bind));
  const hard = !!originSql || !!grounding?.requiredTags.length;
  if (hasStyles && opts.styles !== 'none') {
    where.push(membersSql(styles.styleIds, styles.genres, opts.styles === 'strong' && !hard ? STRONG_MEMBER : 0, bind));
  }
  const energyMin = number(args.energy_min);
  const energyMax = number(args.energy_max);
  if (energyMin !== null) where.push(`(tf.acoustic_vector_8d::real[])[1] >= ${bind(energyMin)}`);
  if (energyMax !== null) where.push(`(tf.acoustic_vector_8d::real[])[1] <= ${bind(energyMax)}`);
  return { where, notes, hasStyles, hard };
}

export const findTracksTool: AiTool = {
  name: 'find_tracks',
  label: 'Find tracks',
  summary: 'Counts and samples songs matching a style, tag, years, country, language or energy.',
  touches: 'library',
  features: ['customPlaylist'],
  defaultOn: false,
  description: 'Find songs in the library matching filters, as a count and a short sample with ids. All filters are optional and combine.',
  parameters: {
    type: 'object',
    properties: {
      style: { type: 'string', description: 'A genre or style name from the list' },
      tag: { type: 'string', description: 'A tag key from search_tags' },
      year_from: { type: 'integer' },
      year_to: { type: 'integer' },
      country: { type: 'string', description: 'ISO 3166-1 alpha-2' },
      language: { type: 'string', description: 'ISO 639-1' },
      energy_min: { type: 'number', description: '0 (calm) to 1 (intense)' },
      energy_max: { type: 'number' },
    },
  },
  run: async (args) => {
    const { values, bind } = binder();
    const { where, notes } = await recipeWhere(args, bind, { styles: 'members' });
    const db = await initDB();
    const sql = `FROM tracks t JOIN track_features tf ON tf.track_id = t.id WHERE ${where.join(' AND ')}`;
    const [count, sample] = await Promise.all([
      db.query(`SELECT COUNT(*)::int AS songs, COUNT(DISTINCT t.artist_id)::int AS artists ${sql}`, values),
      db.query(`SELECT t.id, t.title, t.artist, t.album, COALESCE(t.original_year, t.year) AS year ${sql} ORDER BY md5(t.id) LIMIT ${SAMPLE}`, values),
    ]);
    return compact({ ...count.rows[0], sample: sample.rows.map(trackLine), notes });
  },
};

export const checkRecipeTool: AiTool = {
  name: 'check_recipe',
  label: 'Check the recipe',
  summary: 'A dry run of the recipe: how many songs and artists qualify, and who dominates, before the playlist is made.',
  touches: 'library',
  features: ['customPlaylist'],
  defaultOn: false,
  description: 'Dry-run a recipe before answering: give the fields you plan to answer with. Returns how many songs and artists the library has for it, whether that is enough for the playlist, the artists with the most songs, and the seeds that were found. A request that names a style (focus 0.5 or more), or has hard filters or required tags, is only made when enough songs qualify.',
  parameters: {
    type: 'object',
    properties: {
      target_genres: { type: 'array', items: { type: 'string' } },
      focus: { type: 'number' },
      countries: { type: 'array', items: { type: 'string' } },
      languages: { type: 'array', items: { type: 'string' } },
      year_from: { type: 'integer' },
      year_to: { type: 'integer' },
      vocals: { type: 'string', enum: ['female', 'male'] },
      required_tags: { type: 'array', items: { type: 'string' } },
      exclude_artists: { type: 'array', items: { type: 'string' } },
      seed_tracks: { type: 'array', items: { type: 'string' } },
      seed_artists: { type: 'array', items: { type: 'string' } },
    },
  },
  run: async (args, _signal, context) => {
    const needed = Math.max(5, Math.min(100, Math.round(context?.playlistLength ?? DEFAULT_PLAYLIST_LENGTH)));
    const focus = number(args.focus) ?? 0.6;
    // As the engine checks it: the styles' members count only for a request
    // that names a style or has hard filters (strong members unless filtered).
    const probe = await recipeWhere(args, binder().bind, { styles: 'none' });
    const checked = probe.hasStyles && (probe.hard || focus >= STYLE_REQUEST_FOCUS);
    const run = binder();
    const { where, notes } = await recipeWhere(args, run.bind, { styles: checked ? 'strong' : 'none' });
    const db = await initDB();
    const rows = (await db.query(`SELECT t.id, t.title, t.artist, t.mb_recording_id FROM tracks t JOIN track_features tf ON tf.track_id = t.id
      WHERE ${where.join(' AND ')} LIMIT ${COUNT_CAP}`, run.values)).rows as Array<{ id: string; title: string; artist: string; mb_recording_id: string | null }>;
    const songs = new Set(rows.map(getSongDedupKey)).size;
    const byArtist = new Map<string, number>();
    for (const r of rows) byArtist.set(r.artist || '?', (byArtist.get(r.artist || '?') ?? 0) + 1);
    const top = [...byArtist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => `${name} ${count}`);
    const seeds = await resolveGrounding(db, groundingOf({ seed_tracks: args.seed_tracks, seed_artists: args.seed_artists }));
    const askedSeeds = list(args.seed_tracks).length + list(args.seed_artists).length;
    const foundSeeds = (seeds?.seedTrackIds.length ?? 0) + (seeds?.seedArtistIds.length ?? 0);
    if (askedSeeds > foundSeeds) notes.push(`${askedSeeds - foundSeeds} seed id(s) are not in the library; use ids from search_library.`);
    const gated = checked || probe.hard;
    return compact({
      songs: rows.length >= COUNT_CAP ? `${songs}+` : songs,
      artists: byArtist.size,
      needed,
      enough: !gated || songs >= needed,
      ...(gated ? {} : { note: 'A mood request may also reach close-sounding music outside these filters.' }),
      mostSongs: top,
      seedsFound: askedSeeds ? `${foundSeeds} of ${askedSeeds}` : null,
      notes,
    });
  },
};

export const myListeningTool: AiTool = {
  name: 'my_listening',
  label: 'Listening history',
  summary: "Reads the listener's most played artists and styles, recent plays and loved songs.",
  touches: 'listening',
  features: ['customPlaylist'],
  defaultOn: false,
  description: "The listener's own taste: most played artists and styles, recently played songs and loved songs (with ids). Use it for requests about what they like or play.",
  parameters: { type: 'object', properties: {} },
  run: async (_args, _signal, context) => {
    const userId = context?.userId;
    if (!userId) return { error: 'No listener for this request' };
    const db = await initDB();
    const [artists, styles, recent, loved] = await Promise.all([
      db.query(`SELECT a.id, a.name, SUM(u.play_count)::int AS plays FROM user_playback_stats u JOIN tracks t ON t.id = u.track_id
        JOIN artists a ON a.id = t.artist_id WHERE u.user_id = $1 GROUP BY a.id, a.name ORDER BY plays DESC LIMIT 10`, [userId]),
      db.query(`SELECT COALESCE(s.name, ts.genre) AS name, SUM(u.play_count)::int AS plays FROM user_playback_stats u
        JOIN track_styles ts ON ts.track_id = u.track_id AND ts.strength >= $2 LEFT JOIN style s ON s.id = ts.style_id
        WHERE u.user_id = $1 GROUP BY 1 ORDER BY plays DESC LIMIT 8`, [userId, STRONG_MEMBER]),
      db.query(`SELECT t.id, t.title, t.artist FROM user_playback_stats u JOIN tracks t ON t.id = u.track_id
        WHERE u.user_id = $1 AND u.last_played_at IS NOT NULL ORDER BY u.last_played_at DESC LIMIT 10`, [userId]),
      db.query(`SELECT t.id, t.title, t.artist FROM user_loved_tracks l JOIN tracks t ON t.id = l.track_id
        WHERE l.user_id = $1 ORDER BY l.loved_at DESC LIMIT 10`, [userId]),
    ]);
    return compact({
      mostPlayedArtists: artists.rows.map((r: any) => ({ id: r.id, name: r.name, plays: r.plays })),
      mostPlayedStyles: styles.rows.map((r: any) => r.name),
      recentlyPlayed: recent.rows.map(trackLine),
      loved: loved.rows.map(trackLine),
    });
  },
};

export const PLAYLIST_TOOLS: readonly AiTool[] = [
  searchLibraryTool, getArtistTool, getAlbumTool, searchTagsTool, findTracksTool, checkRecipeTool, myListeningTool,
];
