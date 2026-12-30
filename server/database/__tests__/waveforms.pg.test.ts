/**
 * @jest-environment node
 *
 * The stored waveforms against a real database: what still has to be made,
 * when one is out of date, and that they go with their track.
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const describeDb = process.env.NORSONA_DB_TESTS === '1' ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };

describeDb('stored waveforms', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_waveform_test_${process.pid}_${Date.now().toString(36)}`;
  const waveform = { peaks: Buffer.from([0, 128, 255]), levels: Buffer.from([0, 60, 90]) };
  let admin: Pool;
  let pool: Pool;
  let store: typeof import('../waveforms');

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    pool = await (await import('../index')).initDB();
    store = await import('../waveforms');
    for (const [id, mtime, played] of [['old', 1, null], ['heard', 2, '2026-01-01'], ['nomtime', null, '2025-01-01']]) {
      await pool.query('INSERT INTO tracks (id, title, path, file_mtime, last_played_at) VALUES ($1, $1, $2, $3, $4)',
        [id, Buffer.from(`/music/${id}.flac`).toString('base64'), mtime, played]);
    }
  });
  afterAll(async () => {
    await pool?.end().catch(() => {});
    await admin?.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin?.end();
  });

  it('lists what is left, last played first, and picks up where it was', async () => {
    expect(await store.getTracksWithoutWaveform(1)).toEqual(['heard', 'nomtime', 'old']);
    await store.saveWaveform('heard', 1, 2, waveform);
    await store.saveWaveform('nomtime', 1, null, null); // can't be read: also an answer
    expect(await store.getTracksWithoutWaveform(1)).toEqual(['old']);
    expect(await store.getStoredWaveform('heard', 1)).toEqual({ filePath: Buffer.from('/music/heard.flac'), fileMtime: 2, current: true, peaks: waveform.peaks });
    expect(await store.getStoredWaveform('nomtime', 1)).toMatchObject({ current: true, peaks: null });
    expect(await store.getStoredWaveform('old', 1)).toMatchObject({ current: false, peaks: null });
    expect(await store.getStoredWaveform('nobody', 1)).toBeNull();
  });
  it('makes one again when the file or the version changed', async () => {
    expect(await store.getStoredWaveform('heard', 2)).toMatchObject({ current: false, peaks: null });
    await pool.query("UPDATE tracks SET file_mtime = 3 WHERE id = 'heard'");
    expect(await store.getStoredWaveform('heard', 1)).toMatchObject({ current: false, peaks: null });
    await store.saveWaveform('heard', 1, 3, waveform);
    expect(await store.getStoredWaveform('heard', 1)).toMatchObject({ current: true, peaks: waveform.peaks });
  });
  it('goes with its track, and a track removed meanwhile is no error', async () => {
    await pool.query("DELETE FROM tracks WHERE id = 'heard'");
    expect((await pool.query("SELECT 1 FROM track_waveforms WHERE track_id = 'heard'")).rowCount).toBe(0);
    await expect(store.saveWaveform('heard', 1, 3, waveform)).resolves.toBeUndefined();
  });
});
