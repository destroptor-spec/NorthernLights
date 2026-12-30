/**
 * @jest-environment node
 *
 * The playlist list without tracks (getPlaylistSummaries) against a real
 * database: the same playlists as the full lists, with their count and first
 * different covers. Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const ME = '11111111-1111-4111-8111-111111111111';
const BO = '22222222-2222-4222-8222-222222222222';

describeDb('playlist summaries', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_playlist_summaries_test_${process.pid}_${Date.now().toString(36)}`;
  let admin: Pool;
  let pool: Pool;
  let db: typeof import('../index');

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    pool = await db.initDB();
    await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, 'me', 'x', 'admin'), ($2, 'bo', 'x', 'user')`, [ME, BO]);
    // Covers in order: none, c1, c1, c2, c3, c4, c5.
    const covers = [null, 'c1', 'c1', 'c2', 'c3', 'c4', 'c5'];
    for (const [i, cover] of covers.entries()) await pool.query('INSERT INTO tracks (id, path, title, art_hash) VALUES ($1, $1, $1, $2)', [`t${i}`, cover]);
    await pool.query(`INSERT INTO playlists (id, title, user_id, is_private) VALUES ('mine', 'Mine', $1, false), ('empty', 'Empty', $1, false), ('bos', 'Bo', $2, false), ('hidden', 'Hidden', $2, true)`, [ME, BO]);
    for (const i of covers.keys()) await pool.query(`INSERT INTO playlist_tracks (playlist_id, track_id, sort_order) VALUES ('mine', $1, $2)`, [`t${i}`, i]);
    await pool.query(`INSERT INTO playlist_tracks (playlist_id, track_id, sort_order) VALUES ('bos', 't3', 0)`);
  });
  afterAll(async () => {
    await pool?.end().catch(() => {});
    await admin?.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin?.end();
  });

  it("lists the user's own with count and first four different covers", async () => {
    const rows = await db.getPlaylistSummaries(ME, 'own');
    expect(rows.map((r) => r.id).sort()).toEqual(['empty', 'mine']);
    expect(rows.find((r) => r.id === 'mine')).toMatchObject({ trackCount: 7, coverHashes: ['c1', 'c2', 'c3', 'c4'], isOwner: true, ownerUsername: 'me' });
    expect(rows.find((r) => r.id === 'empty')).toMatchObject({ trackCount: 0, coverHashes: [] });
  });

  it('gives the cover the lists would show first, and nothing without one', async () => {
    const [album, bare] = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
    await pool.query(`INSERT INTO albums (id, title) VALUES ($1, 'North'), ($2, 'Bare')`, [album, bare]);
    await pool.query(`UPDATE tracks SET album_id = $1, track_number = CASE id WHEN 't0' THEN 1 WHEN 't5' THEN 2 ELSE 3 END WHERE id IN ('t0', 't3', 't5')`, [album]);
    const covers = await db.getFirstCovers([album, bare], ['mine', 'empty']);
    expect([...covers.albums]).toEqual([[album, 'c4']]);
    expect([...covers.playlists]).toEqual([['mine', 'c1']]);
  });

  it("lists other users' playlists, not the private ones", async () => {
    const rows = await db.getPlaylistSummaries(ME, 'discover');
    expect(rows.map((r) => [r.id, r.trackCount, r.isOwner, r.ownerUsername])).toEqual([['bos', 1, false, 'bo']]);
  });
});
