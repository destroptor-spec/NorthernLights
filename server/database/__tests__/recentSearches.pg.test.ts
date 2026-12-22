/**
 * @jest-environment node
 *
 * "Your last searches" live in user_settings and change under a row lock
 * (updateUserSetting), so two devices remembering at once both count.
 *
 * Gated on AURORA_DB_TESTS=1 like the other *.pg tests; with the gate on and
 * Postgres unreachable they FAIL rather than skip.
 */
import { Pool } from 'pg';

const ENABLED = process.env.AURORA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('recent searches', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `aurora_recent_searches_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let service: typeof import('../../services/recentSearches.service');
  let pool: Pool;
  let userId: string;
  let otherId: string;

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    service = await import('../../services/recentSearches.service');
    pool = await db.initDB();
    userId = (await db.createUser('searcher', 'x')).id;
    otherId = (await db.createUser('other', 'x')).id;
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('keeps them per user, newest first, once each, and forgets one or all', async () => {
    expect(await service.getRecentSearches(userId)).toEqual([]);
    await service.rememberRecentSearch(userId, 'daft punk');
    await service.rememberRecentSearch(userId, 'Moby');
    expect(await service.rememberRecentSearch(userId, '  Daft  Punk ')).toEqual(['Daft Punk', 'Moby']);
    expect(await service.getRecentSearches(otherId)).toEqual([]);
    expect(await service.forgetRecentSearch(userId, 'Moby')).toEqual(['Daft Punk']);
    expect(await service.clearRecentSearches(userId)).toEqual([]);
    const row = await pool.query(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'recentSearches'`, [userId]);
    expect(JSON.parse(row.rows[0].value)).toEqual([]);
  });

  it('two devices remembering at once both count, and the list stops at eight', async () => {
    await service.clearRecentSearches(userId);
    await Promise.all(Array.from({ length: 6 }, (_, i) => service.rememberRecentSearch(userId, `term ${i}`)));
    const stored = await pool.query(`SELECT value FROM user_settings WHERE user_id = $1 AND key = 'recentSearches'`, [userId]);
    expect(JSON.parse(stored.rows[0].value).sort()).toEqual(['term 0', 'term 1', 'term 2', 'term 3', 'term 4', 'term 5']);
    for (let i = 6; i < 12; i++) await service.rememberRecentSearch(userId, `term ${i}`);
    const list = await service.getRecentSearches(userId);
    expect(list).toHaveLength(8);
    expect(list[0]).toBe('term 11');
  });

  it('reads a damaged value as no searches, and mends it on the next change', async () => {
    await pool.query(`UPDATE user_settings SET value = '{broken' WHERE user_id = $1 AND key = 'recentSearches'`, [userId]);
    expect(await service.rememberRecentSearch(userId, 'fresh')).toEqual(['fresh']);
  });

  it('goes with the account', async () => {
    await service.rememberRecentSearch(otherId, 'mine');
    await pool.query('DELETE FROM users WHERE id = $1', [otherId]);
    const rows = await pool.query(`SELECT 1 FROM user_settings WHERE user_id = $1`, [otherId]);
    expect(rows.rowCount).toBe(0);
  });
});
