/**
 * @jest-environment node
 *
 * Reading the similarity index into memory (services/soundIndexWarmup.service)
 * against a real database: the file PostgreSQL names is there and read whole,
 * and a database user without the right to read server files is left alone.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('the sound index warm-up', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_sound_index_test_${suffix}`;
  const ROLE = `norsona_plain_${suffix}`;
  let admin: Pool;
  let pool: Pool;
  let warm: typeof import('../../services/soundIndexWarmup.service');

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    pool = await (await import('../index')).initDB();
    warm = await import('../../services/soundIndexWarmup.service');
  });
  afterAll(async () => {
    await pool?.end().catch(() => {});
    await admin?.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin?.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await admin?.end();
  });

  it('reads the index the schema creates, whole', async () => {
    const size = Number((await pool.query('SELECT pg_relation_size($1::regclass) AS n', [warm.SOUND_INDEX])).rows[0].n);
    expect(size).toBeGreaterThan(0);
    await pool.query('CHECKPOINT');
    expect(await warm.warmSoundIndex(pool, () => 2 ** 33, () => false)).toEqual({ outcome: 'read', bytes: size });
  });

  it('leaves it to a database user who may not read server files', async () => {
    await admin.query(`CREATE ROLE ${ROLE}`);
    const client = await pool.connect();
    try {
      await client.query(`SET ROLE ${ROLE}`);
      expect(await warm.warmSoundIndex(client as any, () => 2 ** 33, () => false)).toEqual({ outcome: 'not-allowed' });
    } finally {
      await client.query('RESET ROLE');
      client.release();
    }
  });
});
