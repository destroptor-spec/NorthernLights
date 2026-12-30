/**
 * @jest-environment node
 *
 * Album results in search carry the album's cover (art_hash, sent to clients as
 * artworkId), picked like album cards do: the first track, by track number,
 * that has one. The albums table holds no cover of its own.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests; with the gate on and
 * Postgres unreachable they FAIL rather than skip.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('search: album covers', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_search_covers_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let pool: Pool;
  let rumours: string;
  let tusk: string;

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    pool = await db.initDB();
    const artistId = (await pool.query(`INSERT INTO artists (name) VALUES ('Fleetwood Mac') RETURNING id`)).rows[0].id;
    rumours = (await pool.query(`INSERT INTO albums (title, artist_name) VALUES ('Rumours', 'Fleetwood Mac') RETURNING id`)).rows[0].id;
    tusk = (await pool.query(`INSERT INTO albums (title, artist_name) VALUES ('Tusk', 'Fleetwood Mac') RETURNING id`)).rows[0].id;
    const track = (id: string, album: string, n: number | null, art: string | null) => pool.query(
      `INSERT INTO tracks (id, title, path, album_id, artist_id, artist, album, track_number, art_hash)
       VALUES ($1, $1, $1, $2, $3, 'Fleetwood Mac', 'x', $4, $5)`, [id, album, artistId, n, art]);
    // Track 1 has no cover, track 2 has one, and a track without a number has another: track 2's wins.
    await track('r1', rumours, 1, null);
    await track('r2', rumours, 2, 'cover-two');
    await track('rx', rumours, null, 'cover-unnumbered');
    await track('r3', rumours, 3, 'cover-three');
    // An album none of whose files has a cover.
    await track('t1', tusk, 1, null);
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('gives each album its first numbered track\'s cover, in quick and ranked search', async () => {
    const quick = (await db.searchLibrary('fleetwood', null, { artistLimit: 0, trackLimit: 0, albumLimit: 5 })).albums as any[];
    const byId = Object.fromEntries(quick.map(a => [a.id, a.art_hash]));
    expect(byId).toEqual({ [rumours]: 'cover-two', [tusk]: null });

    const ranked = (await db.searchLibraryRanked('rumours', null, { types: ['album'] })).results;
    expect(ranked.map(r => (r.item as any).art_hash)).toEqual(['cover-two']);
  });

  it('reaches clients as artworkId', async () => {
    const { mapAlbumSummaryV1 } = await import('../../services/apiV1Dto.service');
    const quick = (await db.searchLibrary('rumours', null, { artistLimit: 0, trackLimit: 0, albumLimit: 5 })).albums as any[];
    expect(mapAlbumSummaryV1(quick[0]).artworkId).toBe('cover-two');
  });
});
