/**
 * @jest-environment node
 *
 * Generate a Playlist's tools (#325) on the real schema: each tool's SQL
 * runs, and answers with the library's own ids, tags and counts. No AI and
 * no outside service.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('Generate a Playlist tools', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_playlist_tools_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let tools: typeof import('../../services/ai/playlistTools');
  let pool: Pool;
  const artists: Record<string, string> = {};
  let n = 0;
  let userId = '';
  let albumId = '';

  const track = async (artist: string, title: string, fields: { album?: string; genre?: string; year?: number; energy?: number; albumId?: string } = {}) => {
    const id = `dG9vbHM${n++}`;
    await pool.query(
      `INSERT INTO tracks (id, title, artist, album_artist, album, genre, year, path, artist_id, album_id, duration, artists)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $1, $7, $8, 200, $9)`,
      [id, title, artist, fields.album ?? 'Album', fields.genre ?? 'Pop', fields.year ?? 2001, artists[artist], fields.albumId ?? null, JSON.stringify([artist])],
    );
    const e = fields.energy ?? 0.5;
    await pool.query(`INSERT INTO track_features (track_id, acoustic_vector_8d) VALUES ($1, $2)`, [id, `[${[e, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5].join(',')}]`]);
    return id;
  };
  const run = (tool: { run: (args: Record<string, unknown>, signal?: AbortSignal, context?: any) => Promise<unknown> }, args: Record<string, unknown>, context?: any) =>
    tool.run(args, undefined, context) as Promise<any>;

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    tools = await import('../../services/ai/playlistTools');
    pool = await db.initDB();
    for (const name of ['Crooner', 'Rocker', 'Duo A', 'Duo A & B']) artists[name] = await db.getOrCreateArtist(name, null);
    await pool.query(`INSERT INTO artist_collab_members (collab_id, member_id, position, source) VALUES ($1, $2, 0, 'review')`, [artists['Duo A & B'], artists['Duo A']]);
    albumId = (await pool.query(`INSERT INTO albums (title, artist_name, release_year) VALUES ('Christmas With Crooner', 'Crooner', 1999) RETURNING id`)).rows[0].id;
    const carol = await track('Crooner', 'A Christmas Carol', { album: 'Christmas With Crooner', albumId, energy: 0.2 });
    await track('Crooner', 'Snow Song', { album: 'Christmas With Crooner', albumId, energy: 0.3 });
    await track('Crooner', 'Summer Song', { energy: 0.4 });
    await track('Rocker', 'Loud One', { genre: 'Rock', year: 1995, energy: 0.9 });
    await track('Rocker', 'Loud Two', { genre: 'Rock', year: 1996, energy: 0.95 });
    await track('Duo A & B', 'Together', { energy: 0.6 });
    await pool.query(`INSERT INTO track_tags (track_id, tag, tag_key, position) VALUES ($1, 'Christmas Music', 'christmas music', 0)`, [carol]);
    await pool.query(`INSERT INTO artist_tags (artist_id, provider, tag, tag_key, raw_count, weight) VALUES ($1, 'lastfm', 'christmas', 'christmas', 10, 0.5)`, [artists.Crooner]);
    userId = (await pool.query(`INSERT INTO users (username, password_hash, role) VALUES ('listener', 'x', 'user') RETURNING id`)).rows[0].id;
    await pool.query(`INSERT INTO user_playback_stats (user_id, track_id, play_count, last_played_at) VALUES ($1, $2, 7, NOW())`, [userId, carol]);
    await pool.query(`INSERT INTO user_loved_tracks (user_id, track_id) VALUES ($1, $2)`, [userId, carol]);
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('search_library finds an artist with its id', async () => {
    const found = await run(tools.searchLibraryTool, { query: 'Crooner' });
    expect(found.artists).toEqual(expect.arrayContaining([expect.objectContaining({ id: artists.Crooner, name: 'Crooner' })]));
  });

  it('get_artist reads songs, years and collaborations; get_album its songs', async () => {
    const artist = await run(tools.getArtistTool, { id: artists['Duo A'] });
    expect(artist.collaborations).toEqual([{ id: artists['Duo A & B'], name: 'Duo A & B' }]);
    const crooner = await run(tools.getArtistTool, { id: artists.Crooner });
    expect(crooner).toMatchObject({ name: 'Crooner', tracksInLibrary: 3 });
    expect(crooner.mostPlayed).toHaveLength(3);
    expect(await run(tools.getArtistTool, { id: 'nope' })).toHaveProperty('error');
    const album = await run(tools.getAlbumTool, { id: albumId });
    expect(album).toMatchObject({ title: 'Christmas With Crooner', artist: 'Crooner', year: 1999 });
    expect(album.songs.map((s: any) => s.title).sort()).toEqual(['A Christmas Carol', 'Snow Song']);
  });

  it('search_tags finds file tags, artist tags and titles naming the word', async () => {
    const found = await run(tools.searchTagsTool, { word: 'Christmas' });
    expect(found.requiredTags).toEqual(['christmas', 'christmas music']);
    expect(found.fileTags).toEqual([{ tag: 'christmas music', tracks: 1, artists: 1 }]);
    expect(found.titlesOrAlbumsNaming).toMatchObject({ word: 'christmas', tracks: 2 });
    // Tagged artists are seed ideas, not proof a song fits.
    expect(found.artistsTagged).toEqual([{ tag: 'christmas', artists: 1, examples: [{ id: artists.Crooner, name: 'Crooner' }] }]);
  });

  it('find_tracks counts and samples by tag, years and energy', async () => {
    // The carol (title and file tag) and the Christmas album's song; not the
    // summer song, though its artist is tagged christmas.
    expect(await run(tools.findTracksTool, { tag: 'christmas' })).toMatchObject({ songs: 2, artists: 1 });
    expect(await run(tools.findTracksTool, { energy_min: 0.85 })).toMatchObject({ songs: 2, artists: 1 });
    const none = await run(tools.findTracksTool, { style: 'Polka' });
    expect(none.notes[0]).toMatch(/Polka/);
  });

  it('check_recipe says how many songs qualify, whether that is enough, and which seeds exist', async () => {
    const checked = await run(tools.checkRecipeTool, {
      required_tags: ['christmas'], exclude_artists: [artists.Rocker], seed_artists: [artists.Crooner, '00000000-0000-0000-0000-000000000000'],
    }, { playlistLength: 10 });
    expect(checked).toMatchObject({ songs: 2, artists: 1, needed: 10, enough: false, seedsFound: '1 of 2' });
    expect(checked.mostSongs).toEqual(['Crooner 2']);
    expect(checked.notes.join(' ')).toMatch(/not in the library/);
    const leftOut = await run(tools.checkRecipeTool, { exclude_artists: [artists['Duo A']] }, { playlistLength: 5 });
    expect(leftOut).toMatchObject({ songs: 5, enough: true });
  });

  it("my_listening reads only the signed-in listener's plays and loves", async () => {
    const mine = await run(tools.myListeningTool, {}, { userId });
    expect(mine.mostPlayedArtists).toEqual([{ id: artists.Crooner, name: 'Crooner', plays: 7 }]);
    expect(mine.loved.map((t: any) => t.title)).toEqual(['A Christmas Carol']);
    expect(await run(tools.myListeningTool, {}, {})).toHaveProperty('error');
  });
});
