/**
 * @jest-environment node
 *
 * The recipe's hard filters as SQL (#325), on the real schema: excluded
 * artists (and their collaborations), required tags (the song's own file
 * tag, or its title or album naming it; not the artist's tag), and the
 * out-of-season Christmas filter,
 * lifted only for a Christmas tag. The engine's candidate query composes
 * these same helpers.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';
import { groundingFilters, seasonalFilterFor, type RecipeGrounding } from '../../services/playlistRecipe';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;
const JULY = new Date(2026, 6, 15);
const DECEMBER = new Date(2026, 11, 19);
const none: RecipeGrounding = { seedTrackIds: [], seedArtistIds: [], excludeArtistIds: [], requiredTags: [] };

describeDb('recipe filters', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_playlist_recipe_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let pool: Pool;
  const ids: Record<string, string> = {};
  const artists: Record<string, string> = {};

  const track = async (key: string, artistId: string, fields: { title?: string; album?: string; genre?: string }) => {
    const id = `cmVjaXBl${key}`;
    await pool.query(
      `INSERT INTO tracks (id, title, artist, album_artist, album, genre, path, artist_id, duration, artists)
       VALUES ($1, $2, 'x', 'x', $3, $4, $1, $5, 180, '[]')`,
      [id, fields.title ?? `Song ${key}`, fields.album ?? 'Album', fields.genre ?? 'Pop', artistId],
    );
    ids[key] = id;
  };
  const tag = (key: string, name: string) =>
    pool.query(`INSERT INTO track_tags (track_id, tag, tag_key, position) VALUES ($1, $2, lower($2), 0)`, [ids[key], name]);
  const matching = async (grounding: RecipeGrounding | null, now: Date) => {
    const values: unknown[] = [];
    const bind = (value: unknown) => { values.push(value); return `$${values.length}`; };
    const where = [...groundingFilters(grounding, bind)];
    const seasonal = seasonalFilterFor(grounding, bind, now);
    if (seasonal) where.push(seasonal);
    const rows = (await pool.query(`SELECT t.id FROM tracks t WHERE ${where.length ? where.join(' AND ') : 'TRUE'}`, values)).rows;
    const byId = new Map(Object.entries(ids).map(([key, id]) => [id, key]));
    return rows.map(r => byId.get(r.id)).sort();
  };

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    pool = await db.initDB();
    for (const name of ['Pop Singer', 'Film Composer', 'Crooner', 'Duo Member', 'Partner', 'Duo Member & Partner']) {
      artists[name] = await db.getOrCreateArtist(name, null);
    }
    await pool.query(`INSERT INTO artist_collab_members (collab_id, member_id, position, source) VALUES ($1, $2, 0, 'review'), ($1, $3, 1, 'review')`,
      [artists['Duo Member & Partner'], artists['Duo Member'], artists.Partner]);
    await track('pop', artists['Pop Singer'], {});
    await track('carol', artists['Pop Singer'], { title: 'A Christmas Carol', genre: 'Christmas' });
    await track('xmasSoundtrack', artists['Film Composer'], { album: 'Christmas Movie Soundtrack', genre: 'Soundtrack' });
    await tag('xmasSoundtrack', 'Soundtrack');
    await track('soundtrack', artists['Film Composer'], { genre: 'Soundtrack' });
    await tag('soundtrack', 'Soundtrack');
    await track('croon', artists.Crooner, { album: 'Christmas With Crooner', genre: 'Jazz' });
    await track('lastChristmas', artists['Pop Singer'], { title: 'Last Christmas', genre: 'Pop' });
    await track('croonSummer', artists.Crooner, { title: 'Summer Wind', genre: 'Jazz' });
    await track('duo', artists['Duo Member & Partner'], {});
    await track('member', artists['Duo Member'], {});
    await pool.query(`INSERT INTO artist_tags (artist_id, provider, tag, tag_key, raw_count, weight) VALUES ($1, 'lastfm', 'christmas', 'christmas', 50, 0.5)`, [artists.Crooner]);
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('out of season, a recipe without grounding keeps Christmas genres and albums out', async () => {
    expect(await matching(null, JULY)).toEqual(['croonSummer', 'duo', 'lastChristmas', 'member', 'pop', 'soundtrack']);
  });

  it('a soundtrack tag still keeps the Christmas soundtrack out of season', async () => {
    expect(await matching({ ...none, requiredTags: ['soundtrack'] }, JULY)).toEqual(['soundtrack']);
  });

  it('a Christmas tag lets in only Christmas music: the file tag, the artist tag or a title naming it', async () => {
    // carol and lastChristmas: the title; croon and xmasSoundtrack: the album.
    // Not croonSummer: its artist is tagged christmas, the song isn't.
    expect(await matching({ ...none, requiredTags: ['christmas'] }, JULY)).toEqual(['carol', 'croon', 'lastChristmas', 'xmasSoundtrack']);
  });

  it('a seed song that is Christmas music lets in itself, and nothing else Christmas', async () => {
    expect(await matching({ ...none, seedTrackIds: [ids.carol] }, JULY)).toEqual(['carol', 'croonSummer', 'duo', 'lastChristmas', 'member', 'pop', 'soundtrack']);
  });

  it('in the season nothing is held back', async () => {
    expect(await matching(null, DECEMBER)).toHaveLength(Object.keys(ids).length);
    expect(await matching({ ...none, requiredTags: ['soundtrack'] }, DECEMBER)).toEqual(['soundtrack', 'xmasSoundtrack']);
  });

  it('an excluded artist takes their collaborations with them', async () => {
    expect(await matching({ ...none, excludeArtistIds: [artists['Duo Member']] }, DECEMBER)).not.toEqual(expect.arrayContaining(['duo']));
    const left = await matching({ ...none, excludeArtistIds: [artists['Duo Member']] }, DECEMBER);
    expect(left).not.toContain('member');
    expect(left).not.toContain('duo');
    expect(left).toContain('pop');
  });
});
