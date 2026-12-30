/**
 * @jest-environment node
 *
 * "Your last searches" live in user_settings as references to the results a
 * user chose, change under a row lock (updateUserSetting) so two devices
 * saving at once both count, and are read back as the results are now.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests; with the gate on and
 * Postgres unreachable they FAIL rather than skip.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('recent searches', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_recent_searches_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let service: typeof import('../../services/recentSearches.service');
  let pool: Pool;
  let userId: string;
  let otherId: string;
  let artistId: string;
  let albumId: string;
  let labelId: string;

  const storedRefs = async (id: string) => {
    const row = await pool.query(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'recentSearches'`, [id]);
    return row.rows[0] ? JSON.parse(row.rows[0].value) : null;
  };

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    service = await import('../../services/recentSearches.service');
    pool = await db.initDB();
    userId = (await db.createUser('searcher', 'x')).id;
    otherId = (await db.createUser('other', 'x')).id;
    artistId = (await pool.query(`INSERT INTO artists (name) VALUES ('Chase & Status') RETURNING id`)).rows[0].id;
    albumId = (await pool.query(`INSERT INTO albums (title, artist_name) VALUES ('No More Idols', 'Chase & Status') RETURNING id`)).rows[0].id;
    await pool.query(
      `INSERT INTO tracks (id, title, path, album_id, artist_id, artist, album, track_number) VALUES ('t1', 'Blind Faith', 't1', $1, $2, 'Chase & Status', 'No More Idols', 1)`,
      [albumId, artistId]);
    labelId = (await pool.query(`INSERT INTO labels (name, match_key) VALUES ('Ram Records', 'ram records') RETURNING id`)).rows[0].id;
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('keeps the chosen results per user, newest first, once each, as they are now', async () => {
    expect(await service.getRecentSearches(userId)).toEqual([]);
    await service.rememberRecentSearch(userId, { type: 'album', id: albumId });
    await service.rememberRecentSearch(userId, { type: 'track', id: 't1' });
    await service.rememberRecentSearch(userId, { type: 'label', id: labelId });
    const list = await service.rememberRecentSearch(userId, { type: 'artist', id: artistId });
    expect(list.map((entry) => entry.type)).toEqual(['artist', 'label', 'track', 'album']);
    expect(list[0]).toMatchObject({ type: 'artist', item: { id: artistId, name: 'Chase & Status' } });
    expect(list[1]).toMatchObject({ type: 'label', item: { id: labelId, name: 'Ram Records' } });
    expect(list[2]).toMatchObject({ type: 'track', item: { id: 't1', title: 'Blind Faith' } });
    expect(list[3]).toMatchObject({ type: 'album', item: { id: albumId, title: 'No More Idols', artistName: 'Chase & Status' } });
    // Choosing it again moves it up instead of adding it twice.
    const again = await service.rememberRecentSearch(userId, { type: 'album', id: albumId });
    expect(again.map((entry) => entry.type)).toEqual(['album', 'artist', 'label', 'track']);
    expect(await service.getRecentSearches(otherId)).toEqual([]);
    // A renamed artist shows its new name.
    await pool.query(`UPDATE artists SET name = 'Chase and Status' WHERE id = $1`, [artistId]);
    expect((await service.getRecentSearches(userId))[1]).toMatchObject({ item: { name: 'Chase and Status' } });
  });

  it('leaves out what has left the library, or never existed', async () => {
    await service.rememberRecentSearch(userId, { type: 'artist', id: '00000000-0000-4000-8000-000000000000' });
    await service.rememberRecentSearch(userId, { type: 'album', id: 'not-a-uuid' });
    await service.rememberRecentSearch(userId, { type: 'track', id: 'gone' });
    const list = await service.getRecentSearches(userId);
    expect(list.map((entry) => entry.type)).toEqual(['album', 'artist', 'label', 'track']);
  });

  it('forgets one or all', async () => {
    const list = await service.forgetRecentSearch(userId, { type: 'label', id: labelId });
    expect(list.map((entry) => entry.type)).toEqual(['album', 'artist', 'track']);
    expect(await service.clearRecentSearches(userId)).toEqual([]);
    expect(await storedRefs(userId)).toEqual([]);
  });

  it('two devices remembering at once both count, and the list keeps the last 30', async () => {
    await Promise.all(Array.from({ length: 6 }, (_, i) => service.rememberRecentSearch(userId, { type: 'track', id: `x${i}` })));
    expect((await storedRefs(userId)).map((ref: { id: string }) => ref.id).sort()).toEqual(['x0', 'x1', 'x2', 'x3', 'x4', 'x5']);
    for (let i = 6; i < 40; i++) await service.rememberRecentSearch(userId, { type: 'track', id: `x${i}` });
    const refs = await storedRefs(userId);
    expect(refs).toHaveLength(30);
    expect(refs[0]).toEqual({ type: 'track', id: 'x39' });
  });

  it('reads an old list of typed words, or a damaged value, as no results, and mends it on the next change', async () => {
    await pool.query(`UPDATE user_settings SET value = '["chase and"]' WHERE user_id = $1 AND key = 'recentSearches'`, [userId]);
    expect(await service.getRecentSearches(userId)).toEqual([]);
    await pool.query(`UPDATE user_settings SET value = '{broken' WHERE user_id = $1 AND key = 'recentSearches'`, [userId]);
    expect(await service.rememberRecentSearch(userId, { type: 'track', id: 't1' })).toHaveLength(1);
  });

  it('goes with the account', async () => {
    await service.rememberRecentSearch(otherId, { type: 'track', id: 't1' });
    await pool.query('DELETE FROM users WHERE id = $1', [otherId]);
    expect((await pool.query(`SELECT 1 FROM user_settings WHERE user_id = $1`, [otherId])).rowCount).toBe(0);
  });
});
