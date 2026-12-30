/**
 * @jest-environment node
 *
 * An artist's record labels (docs/record-labels.md, section 4): the labels of
 * its own releases from the files, MusicBrainz's and Wikidata's relations for
 * labels in the library, read once and kept 90 days, and the label page
 * linking back to the artists. Providers mocked; the real schema.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

jest.mock('../../services/metadata/providers/musicbrainzLabels', () => ({
  ...jest.requireActual('../../services/metadata/providers/musicbrainzLabels'),
  mbArtistLabels: jest.fn(),
}));
jest.mock('../../services/metadata/providers/wikimedia', () => ({
  ...jest.requireActual('../../services/metadata/providers/wikimedia'),
  wikidataArtistLabels: jest.fn(),
}));

import { mbArtistLabels } from '../../services/metadata/providers/musicbrainzLabels';
import { wikidataArtistLabels } from '../../services/metadata/providers/wikimedia';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

const MB = {
  kygo: 'ba0e7638-0cd6-4ff4-8987-c3e224d22c23',
  sony: '9e6b4d7f-4958-4db7-8504-d89e315836af',
  ultra: '9e799347-c185-4e49-a96f-c462d649013d',
  kygoLabel: '100df896-c36a-4a62-8538-a015dcef0aeb',
  palmTree: '44e2808d-0000-4000-8000-000000000001',
  elsewhere: '44e2808d-0000-4000-8000-000000000002',
};

describeDb("an artist's record labels", () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_artist_labels_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let sync: typeof import('../../services/labelCatalogue.service');
  let service: typeof import('../../services/artistLabels.service');
  let enrich: typeof import('../../services/labelEnrichment.service');
  let pool: Pool;
  let kygo: string;
  let other: string;
  const labelId = async (name: string) => (await pool.query('SELECT id FROM labels WHERE name = $1', [name])).rows[0]?.id as string;
  const stamps = async (id: string) => (await pool.query('SELECT labels_mb_read_at, labels_wikidata_read_at FROM artists WHERE id = $1', [id])).rows[0];

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    sync = await import('../../services/labelCatalogue.service');
    service = await import('../../services/artistLabels.service');
    enrich = await import('../../services/labelEnrichment.service');
    pool = await db.initDB();
    const links = JSON.stringify([{ url: 'https://www.wikidata.org/wiki/Q16845512', type: 'wikidata' }]);
    kygo = (await pool.query(`INSERT INTO artists (name, mbid, links) VALUES ('Kygo', $1, $2) RETURNING id`, [MB.kygo, links])).rows[0].id;
    other = (await pool.query(`INSERT INTO artists (name) VALUES ('Someone Else') RETURNING id`)).rows[0].id;
    const album = async (title: string) => (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $1) RETURNING id', [title])).rows[0].id;
    const track = async (id: string, albumId: string, artistId: string, label: string) => pool.query(
      `INSERT INTO tracks (id, title, path, album_id, artist_id, labels, track_number) VALUES ($1, $1, $1, $2, $3, $4, 1)`, [id, albumId, artistId, [label]]);
    const [cloud, stole, kids, hits] = [await album('Cloud Nine'), await album('Stole the Show'), await album('Kids in Love'), await album('Hits')];
    await track('cloud-1', cloud, kygo, 'Sony Music');
    await track('cloud-2', cloud, kygo, 'Sony Music');
    await track('stole-1', stole, kygo, 'Ultra Records');
    await track('kids-1', kids, kygo, 'Sony Music');
    await track('hits-1', hits, other, 'Kygo');
    await sync.syncLabelCredits(pool);
    // Step 3 found their MusicBrainz ids; "Kygo" (the label) is only on someone else's release.
    await pool.query(`UPDATE labels SET mbid = $2::uuid, mbid_source = 'release' WHERE name = $1`, ['Sony Music', MB.sony]);
    await pool.query(`UPDATE labels SET mbid = $2::uuid, mbid_source = 'release' WHERE name = $1`, ['Ultra Records', MB.ultra]);
    await pool.query(`UPDATE labels SET mbid = $2::uuid, mbid_source = 'search' WHERE name = $1`, ['Kygo', MB.kygoLabel]);
    await db.setSystemSetting('musicBrainzEnabled', true);
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('works from the files alone while MusicBrainz is off', async () => {
    await db.setSystemSetting('musicBrainzEnabled', false);
    expect(await service.getArtistLabels(kygo)).toEqual({
      labels: [
        { labelId: await labelId('Sony Music'), name: 'Sony Music', releases: 2, relations: [], names: ['Sony Music'] },
        { labelId: await labelId('Ultra Records'), name: 'Ultra Records', releases: 1, relations: [], names: ['Ultra Records'] },
      ],
    });
    expect(mbArtistLabels).not.toHaveBeenCalled();
    expect(await service.getArtistLabels('00000000-0000-4000-8000-000000000000')).toBeNull();
    await db.setSystemSetting('musicBrainzEnabled', true);
  });

  it('asks MusicBrainz and Wikidata once, keeps library labels only, and links back from the label', async () => {
    jest.mocked(mbArtistLabels).mockResolvedValueOnce({
      wikidataId: 'Q16845512',
      relations: [
        { kind: 'personal', labelMbid: MB.kygoLabel, labelName: 'Kygo', begin: null, end: null },
        { kind: 'founder', labelMbid: MB.palmTree, labelName: 'Palm Tree Records', begin: '2018', end: '2018' },
        { kind: 'contract', labelMbid: MB.ultra, labelName: 'Ultra', begin: '2014', end: '2016' },
      ],
    });
    jest.mocked(wikidataArtistLabels).mockResolvedValueOnce([
      { labelMbid: MB.ultra, labelName: 'Ultra Records', begin: null, end: null },
      { labelMbid: MB.sony, labelName: 'Sony Music', begin: '2015', end: null },
      { labelMbid: MB.elsewhere, labelName: 'Not In This Library', begin: null, end: null },
    ]);
    const { labels } = (await service.getArtistLabels(kygo))!;
    expect(labels.map(l => [l.name, l.releases, l.relations])).toEqual([
      ['Sony Music', 2, [{ kind: 'signed', from: '2015', to: null }]],
      ['Ultra Records', 1, [{ kind: 'signed', from: '2014', to: '2016' }]],
      ['Kygo', 0, [{ kind: 'own', from: null, to: null }]],
    ]);
    // "Ultra" as MusicBrainz writes it can be linked in the bio too; the artist's own name never.
    expect(labels[1].names).toEqual(['Ultra Records', 'Ultra']);
    expect(labels[2].names).toEqual([]);
    expect(wikidataArtistLabels).toHaveBeenCalledWith('Q16845512');
    const read = await stamps(kygo);
    expect(read.labels_mb_read_at).not.toBeNull();
    expect(read.labels_wikidata_read_at).not.toBeNull();

    // Kept: the next opening asks nobody.
    jest.mocked(mbArtistLabels).mockClear();
    jest.mocked(wikidataArtistLabels).mockClear();
    await service.getArtistLabels(kygo);
    expect(mbArtistLabels).not.toHaveBeenCalled();
    expect(wikidataArtistLabels).not.toHaveBeenCalled();

    // The label's About card links back: Kygo signed to Ultra, and the founder of the "Kygo" label.
    await pool.query(`UPDATE labels SET info_read_at = NOW(), logo_read_at = NOW() WHERE mbid IS NOT NULL`);
    const ultra = await enrich.getLabelAbout(await labelId('Ultra Records'));
    expect(ultra!.signedArtists).toEqual([{ name: 'Kygo', artistId: kygo, from: '2014', to: '2016' }]);
    const own = await enrich.getLabelAbout(await labelId('Kygo'));
    expect(own!.founders).toEqual([{ name: 'Kygo', artistId: kygo }]);
  });

  it('keeps what it has when a provider fails, and asks again next time', async () => {
    await pool.query('UPDATE artists SET labels_mb_read_at = NULL, labels_wikidata_read_at = NULL WHERE id = $1', [kygo]);
    jest.mocked(mbArtistLabels).mockRejectedValueOnce(new Error('MusicBrainz HTTP 503'));
    jest.mocked(wikidataArtistLabels).mockResolvedValueOnce([{ labelMbid: MB.sony, labelName: 'Sony Music', begin: '2015', end: null }]);
    const { labels } = (await service.getArtistLabels(kygo))!;
    // MusicBrainz's relations from before are still there; Wikidata, from the stored link, was asked.
    expect(labels.find(l => l.name === 'Kygo')?.relations).toEqual([{ kind: 'own', from: null, to: null }]);
    expect(wikidataArtistLabels).toHaveBeenLastCalledWith('Q16845512');
    const read = await stamps(kygo);
    expect(read.labels_mb_read_at).toBeNull();
    expect(read.labels_wikidata_read_at).not.toBeNull();
  });

  it("keeps the relations of an artist lookup made for the page's metadata, at no extra call", async () => {
    await service.noteArtistLabelRelations(other, [
      { 'target-type': 'label', type: 'label founder', label: { id: MB.kygoLabel, name: 'Kygo' }, begin: '2020', end: '2020' },
      { 'target-type': 'label', type: 'producer position', label: { id: MB.ultra, name: 'Ultra' } },
    ]);
    expect((await pool.query('SELECT kind, label_name FROM artist_labels WHERE artist_id = $1', [other])).rows)
      .toEqual([{ kind: 'founder', label_name: 'Kygo' }]);
    expect((await stamps(other)).labels_mb_read_at).not.toBeNull();
    // Deleting the artist takes its relations along.
    await pool.query('UPDATE tracks SET artist_id = NULL WHERE artist_id = $1', [other]);
    await pool.query('DELETE FROM artists WHERE id = $1', [other]);
    expect((await pool.query('SELECT count(*)::int AS n FROM artist_labels WHERE artist_id = $1', [other])).rows[0].n).toBe(0);
  });
});
