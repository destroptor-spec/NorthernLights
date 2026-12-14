/**
 * @jest-environment node
 *
 * Record labels from the files (docs/record-labels.md): label values become
 * credits and labels, spellings of one label are one label, publisher credits
 * and placeholders never count, and a change in the files (or a label's last
 * track going) is followed on the next sync. Against the real schema.
 *
 * Gated on AURORA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const ENABLED = process.env.AURORA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('record labels from the files', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `aurora_labels_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let labels: typeof import('../../services/labelCatalogue.service');
  let pool: Pool;
  const albums: Record<string, string> = {};

  const addTrack = (id: string, album: string, values: { label?: string | null; labels?: string[] | null; catalog?: string | null; date?: string }) =>
    pool.query(
      `INSERT INTO tracks (id, title, path, album_id, label, labels, catalog_number, release_date, track_number)
       VALUES ($1, $1, $1, $2, $3, $4, $5, $6, 1)`,
      [id, albums[album], values.label ?? null, values.labels ?? null, values.catalog ?? null, values.date ?? null]);
  const creditsOf = async (trackId: string) => (await pool.query(
    `SELECT c.part, c.outcome, c.rule, l.name AS label, c.catalog_number
       FROM track_label_credits c LEFT JOIN labels l ON l.id = c.label_id
      WHERE c.track_id = $1 ORDER BY c.position`, [trackId])).rows;
  const labelId = async (name: string) => (await pool.query('SELECT id FROM labels WHERE name = $1', [name])).rows[0]?.id as string | undefined;

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    labels = await import('../../services/labelCatalogue.service');
    pool = await db.initDB();
    for (const name of ['Boy', 'Hits', 'Dark Matter', 'Rubens', 'Knife']) {
      albums[name] = (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $1) RETURNING id', [name])).rows[0].id;
    }
    // A file read since version 6 (labels) and one read before (label only).
    await addTrack('boy-1', 'Boy', { labels: ['Columbia Records'], catalog: 'C 123', date: '1980' });
    await addTrack('boy-2', 'Boy', { labels: ['Columbia Records'], date: '1980' });
    await addTrack('hits-1', 'Hits', { label: 'Columbia', date: '1999' });
    await addTrack('dark-1', 'Dark Matter', { labels: ['Iboga Records;Psy-Nation'], catalog: 'IBOGACD1', date: '2011' });
    await addTrack('rubens-1', 'Rubens', { labels: ['Self-released'] });
    await addTrack('knife-1', 'Knife', { labels: ['Songs In The Key Of Knife/Sentric Music/Copyright Control'] });
    await addTrack('none-1', 'Knife', { labels: [] });
    // Performers: The Boy on both Columbia releases, Various Artists on one.
    const artist = async (name: string, va = false) =>
      (await pool.query('INSERT INTO artists (name, is_va_pseudo) VALUES ($1, $2) RETURNING id', [name, va])).rows[0].id as string;
    const boy = await artist('The Boy');
    const va = await artist('Various Artists', true);
    await pool.query(`UPDATE tracks SET artist_id = $1 WHERE id IN ('boy-1', 'boy-2', 'hits-1')`, [boy]);
    await pool.query(`UPDATE tracks SET artist_id = $1, mb_recording_id = '0f6a1c3e-6a4b-4f2f-9c1d-2b8e5a7d9f10' WHERE id = 'dark-1'`, [va]);
    await pool.query(`UPDATE tracks SET art_hash = 'hits-art' WHERE id = 'hits-1'`);
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('builds labels and credits from every label value', async () => {
    const result = await labels.syncLabelCredits(pool);
    expect(result.tracks).toBe(7);

    // Two spellings, one label, named by the spelling on most releases (a tie: most tracks).
    expect(await creditsOf('boy-1')).toEqual([{ part: 'Columbia Records', outcome: 'label', rule: 'tag', label: 'Columbia Records', catalog_number: 'C 123' }]);
    expect((await creditsOf('hits-1'))[0].label).toBe('Columbia Records');

    // A co-release: both labels, no catalogue number (it can't say whose).
    expect(await creditsOf('dark-1')).toEqual([
      { part: 'Iboga Records', outcome: 'label', rule: 'split', label: 'Iboga Records', catalog_number: null },
      { part: 'Psy-Nation', outcome: 'label', rule: 'split', label: 'Psy-Nation', catalog_number: null },
    ]);

    // Kept, but never a label.
    expect(await creditsOf('rubens-1')).toEqual([{ part: 'Self-released', outcome: 'no-label', rule: 'no-label', label: null, catalog_number: null }]);
    expect((await creditsOf('knife-1')).map((c: any) => [c.part, c.outcome])).toEqual([
      ['Songs In The Key Of Knife', 'label'], ['Sentric Music', 'publisher'], ['Copyright Control', 'publisher'],
    ]);
    expect(await creditsOf('none-1')).toEqual([]);

    const names = (await pool.query('SELECT name FROM labels ORDER BY name')).rows.map((row) => row.name);
    expect(names).toEqual(['Columbia Records', 'Iboga Records', 'Psy-Nation', 'Songs In The Key Of Knife']);
  });

  it('reads a label\'s catalogue and a track\'s labels', async () => {
    const columbia = (await labelId('Columbia Records'))!;
    expect(await db.getLabelSummary(columbia)).toEqual({
      id: columbia, name: 'Columbia Records', tracks: 3, releases: 2, artists: 1, artworkId: 'hits-art',
    });
    expect(await db.getLabelTrackIds(columbia)).toEqual(['hits-1', 'boy-1', 'boy-2']);
    expect((await db.getTrackLabels(['dark-1', 'boy-1'])).map((l) => [l.trackId, l.name, l.catalogNumber])).toEqual([
      ['boy-1', 'Columbia Records', 'C 123'], ['dark-1', 'Iboga Records', null], ['dark-1', 'Psy-Nation', null],
    ]);
    expect(await db.getLabelSummary('not-a-uuid')).toBeNull();
  });

  it('reads what the label page shows', async () => {
    const columbia = (await labelId('Columbia Records'))!;
    // Releases newest first, with how many of their tracks are on the label.
    expect(await db.listLabelReleaseRows(columbia, 0, 1)).toEqual({ rows: [{ albumId: albums.Hits, tracks: 1 }], hasMore: true });
    expect(await db.listLabelReleaseRows(columbia, 1, 1)).toEqual({ rows: [{ albumId: albums.Boy, tracks: 2 }], hasMore: false });
    // Performers by releases; Various Artists never.
    const artists = await db.listLabelArtistRows(columbia, 0, 24);
    expect(artists.rows).toEqual([{ artistId: expect.any(String), releases: 2, tracks: 3 }]);
    expect((await db.listLabelArtistRows((await labelId('Iboga Records'))!, 0, 24)).rows).toEqual([]);
    // An album's labels, a co-release naming both.
    expect((await db.getAlbumLabels(albums['Dark Matter'])).map((l) => l.name)).toEqual(['Iboga Records', 'Psy-Nation']);
    expect(await db.getAlbumLabels(albums.Rubens)).toEqual([]);
    // Play queues the catalogue in order; Shuffle the same tracks in some order.
    expect(await db.getLabelQueueTrackIds(columbia, false, 2)).toEqual(['hits-1', 'boy-1']);
    expect((await db.getLabelQueueTrackIds(columbia, true, 500)).sort()).toEqual(['boy-1', 'boy-2', 'hits-1']);
    // Popular candidates carry the recording ids ListenBrainz is asked about.
    expect(await db.getLabelPopularCandidates((await labelId('Psy-Nation'))!, 10)).toEqual([
      { trackId: 'dark-1', title: 'dark-1', artistId: expect.any(String), recordingMbid: '0f6a1c3e-6a4b-4f2f-9c1d-2b8e5a7d9f10' },
    ]);
    // A label's genres and styles: none without fused styles.
    const { getLabelStyleProfile } = await import('../../services/browse.service');
    expect(await getLabelStyleProfile(pool, columbia)).toEqual({ entries: [] });
    await pool.query(`INSERT INTO taxonomy_genre (name, taxonomy_version) VALUES ('Rock', 1) ON CONFLICT DO NOTHING`);
    await pool.query(`INSERT INTO track_styles (track_id, genre, style_id, strength, confidence, source, fusion_version)
      VALUES ('boy-1', 'Rock', NULL, 1, 1, 'tag', 1), ('hits-1', 'Rock', NULL, 1, 1, 'tag', 1)`);
    // Boy: 1 of 2 tracks, Hits: 1 of 1, each release counted once: (0.5 + 1) / 2.
    expect(await getLabelStyleProfile(pool, columbia)).toEqual({
      entries: [{ genre: 'Rock', styleId: null, style: null, share: 0.75, trackCount: 2, albumCount: 2 }],
    });
    await pool.query(`DELETE FROM track_styles`);
  });

  it('does nothing when nothing changed', async () => {
    expect((await labels.syncLabelCredits(pool)).tracks).toBe(0);
  });

  it('follows the files: a re-read file and a removed track', async () => {
    // The older file is read again: it names a co-release now.
    await pool.query(`UPDATE tracks SET labels = ARRAY['Columbia', 'Ninja Tune'] WHERE id = 'hits-1'`);
    // Psy-Nation's only track goes.
    await pool.query(`DELETE FROM tracks WHERE id = 'dark-1'`);
    const result = await labels.syncLabelCredits(pool);
    expect(result.tracks).toBe(1);
    expect(result.removed).toBe(2);
    expect((await creditsOf('hits-1')).map((c: any) => c.label)).toEqual(['Columbia Records', 'Ninja Tune']);
    expect(await labelId('Psy-Nation')).toBeUndefined();
    expect(await labelId('Iboga Records')).toBeUndefined();
  });

  it('applies a review\'s call on a name', async () => {
    await pool.query(`INSERT INTO label_name_decisions (match_key, outcome, source) VALUES ('songs in the key of knife', 'publisher', 'review')`);
    await pool.query(`UPDATE tracks SET label_credits_version = NULL WHERE id = 'knife-1'`);
    await labels.syncLabelCredits(pool);
    expect((await creditsOf('knife-1'))[0]).toMatchObject({ part: 'Songs In The Key Of Knife', outcome: 'publisher', rule: 'review', label: null });
    expect(await labelId('Songs In The Key Of Knife')).toBeUndefined();
  });

  it('stores every label value a scan reads', async () => {
    await db.addTrack({
      path: 'L211c2ljL25ldy5mbGFj', title: 'New', originRead: true,
      label: 'Interscope Records', labels: ['Interscope Records', 'Cherrytree Records'],
    });
    const row = (await pool.query(`SELECT labels, label FROM tracks WHERE path = 'L211c2ljL25ldy5mbGFj'`)).rows[0];
    expect(row).toEqual({ labels: ['Interscope Records', 'Cherrytree Records'], label: 'Interscope Records' });
  });
});
