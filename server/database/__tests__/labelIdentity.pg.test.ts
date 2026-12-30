/**
 * @jest-environment node
 *
 * A record label's MusicBrainz id and what the providers say about it
 * (docs/record-labels.md, sections 1 and 2): ids from owned releases or one
 * exact search hit, labels with one id merged, the About card from the
 * admin's provider lists, Last.fm text only when it is about the label, and
 * nothing lost when a provider fails. Providers mocked; the real schema.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

jest.mock('../../services/metadata/providers/musicbrainzLabels', () => ({
  ...jest.requireActual('../../services/metadata/providers/musicbrainzLabels'),
  mbReleaseLabels: jest.fn(),
  mbSearchLabels: jest.fn(),
  mbGetLabel: jest.fn(),
}));
jest.mock('../../services/metadata/providers/wikimedia', () => ({
  ...jest.requireActual('../../services/metadata/providers/wikimedia'),
  wikidataLabelFacts: jest.fn(),
  wikipediaSummary: jest.fn(),
}));
jest.mock('../../services/metadata/providers/fanarttv', () => ({
  ...jest.requireActual('../../services/metadata/providers/fanarttv'),
  fanartLabel: jest.fn(),
}));
jest.mock('../../services/metadata/providers/lastfm', () => ({
  ...jest.requireActual('../../services/metadata/providers/lastfm'),
  lastFmArtistInfo: jest.fn(),
}));
jest.mock('../../services/lastfmPlan.service', () => ({
  ...jest.requireActual('../../services/lastfmPlan.service'),
  lastFmProKey: jest.fn(async () => 'lastfm-key'),
}));
jest.mock('../../services/labelLogo', () => ({ readLogo: jest.fn() }));

import { mbGetLabel, mbReleaseLabels, mbSearchLabels, type MbLabel } from '../../services/metadata/providers/musicbrainzLabels';
import { wikidataLabelFacts, wikipediaSummary } from '../../services/metadata/providers/wikimedia';
import { fanartLabel } from '../../services/metadata/providers/fanarttv';
import { lastFmArtistInfo } from '../../services/metadata/providers/lastfm';
import { readLogo } from '../../services/labelLogo';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

const MB = {
  anjunabeats: '4fcdf709-d710-4524-ae76-0d1c19c77d42',
  anjunadeep: 'a1b2c3d4-0000-4000-8000-00000000000d',
  involved: 'a1b2c3d4-0000-4000-8000-0000000000aa',
  warner: 'c595c289-47ce-4fba-b999-b87503e8cb71',
  liquicity: 'a1b2c3d4-0000-4000-8000-00000000000c',
  kygo: 'a1b2c3d4-0000-4000-8000-00000000000b',
  kygoArtist: 'a1b2c3d4-0000-4000-8000-0000000000a1',
  aboveBeyond: 'a1b2c3d4-0000-4000-8000-0000000000a2',
};
const REL = {
  anjuna1: '10000000-0000-4000-8000-000000000001',
  anjuna2: '10000000-0000-4000-8000-000000000002',
  warner1: '10000000-0000-4000-8000-000000000003',
  warner2: '10000000-0000-4000-8000-000000000004',
  wb3: '10000000-0000-4000-8000-000000000005',
  deep1: '10000000-0000-4000-8000-000000000006',
};

const mbLabel = (patch: Partial<MbLabel> & { mbid: string; name: string }): MbLabel => ({
  type: 'Original Production', area: null, begin: null, end: null, labelCode: null, links: [], wikidataId: null,
  wikipediaTitle: null, commonsLogo: null, relations: [], ...patch,
});

describeDb('record label identity and enrichment', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_label_identity_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let sync: typeof import('../../services/labelCatalogue.service');
  let enrich: typeof import('../../services/labelEnrichment.service');
  let pool: Pool;
  const albums: Record<string, string> = {};

  const addTrack = (id: string, album: string, label: string, release: string | null, artistId: string | null = null) =>
    pool.query(
      `INSERT INTO tracks (id, title, path, album_id, labels, mb_album_id, artist_id, track_number) VALUES ($1, $1, $1, $2, $3, $4, $5, 1)`,
      [id, albums[album], [label], release, artistId]);
  const labelNamed = async (name: string) =>
    (await pool.query('SELECT id, mbid, mbid_source, mbid_checked_at FROM labels WHERE name = $1', [name])).rows[0];

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    sync = await import('../../services/labelCatalogue.service');
    enrich = await import('../../services/labelEnrichment.service');
    pool = await db.initDB();
    for (const name of ['Anjuna 1', 'Anjuna 2', 'Warner 1', 'Warner 2', 'WB 3', 'Deep 1', 'Liquid 1', 'Kygo 1', 'Lone 1']) {
      albums[name] = (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $1) RETURNING id', [name])).rows[0].id;
    }
    const kygo = (await pool.query(`INSERT INTO artists (name, mbid) VALUES ('Kygo', $1) RETURNING id`, [MB.kygoArtist])).rows[0].id;
    await pool.query(`INSERT INTO artists (name, mbid) VALUES ('Above & Beyond', $1)`, [MB.aboveBeyond]);
    await addTrack('anjuna-1', 'Anjuna 1', 'Anjunabeats', REL.anjuna1);
    await addTrack('anjuna-2', 'Anjuna 2', 'Anjunabeats', REL.anjuna2);
    // Two spellings MusicBrainz knows as one label: two releases one way, one the other.
    await addTrack('warner-1', 'Warner 1', 'Warner Bros. Records', REL.warner1);
    await addTrack('warner-2', 'Warner 2', 'Warner Bros. Records', REL.warner2);
    await addTrack('wb-3', 'WB 3', 'WB Records', REL.wb3);
    await addTrack('deep-1', 'Deep 1', 'Anjunadeep', REL.deep1);
    await addTrack('liquid-1', 'Liquid 1', 'Liquicity', null);
    await addTrack('kygo-1', 'Kygo 1', 'Kygo', null, kygo);
    await addTrack('lone-1', 'Lone 1', 'Lonely Records', null);
    await sync.syncLabelCredits(pool);
    await db.setSystemSetting('musicBrainzEnabled', true);
    await db.setSystemSetting('fanartTvApiKey', 'fanart-key');

    jest.mocked(mbReleaseLabels).mockImplementation(async (release: string) => ({
      [REL.anjuna1]: [{ mbid: MB.anjunabeats, name: 'Anjunabeats' }],
      [REL.anjuna2]: [{ mbid: MB.anjunabeats, name: 'Anjunabeats' }],
      [REL.warner1]: [{ mbid: MB.warner, name: 'Warner Bros. Records' }],
      [REL.warner2]: [{ mbid: MB.warner, name: 'Warner Bros. Records' }],
      [REL.wb3]: [{ mbid: MB.warner, name: 'WB Records' }],
      [REL.deep1]: [{ mbid: MB.anjunadeep, name: 'Anjunadeep' }],
    } as Record<string, Array<{ mbid: string; name: string }>>)[release] ?? []);
    jest.mocked(mbSearchLabels).mockImplementation(async (name: string) => ({
      Liquicity: [{ mbid: MB.liquicity, name: 'Liquicity', aliases: [] }, { mbid: MB.kygo, name: 'Liquid Sounds', aliases: [] }],
      Kygo: [{ mbid: MB.kygo, name: 'Kygo', aliases: [] }],
      // Two labels of that name: neither is taken.
      'Lonely Records': [
        { mbid: 'a1b2c3d4-0000-4000-8000-0000000000f1', name: 'Lonely Records', aliases: [] },
        { mbid: 'a1b2c3d4-0000-4000-8000-0000000000f2', name: 'Lonely Records', aliases: [] },
      ],
    } as Record<string, Array<{ mbid: string; name: string; aliases: string[] }>>)[name] ?? []);
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('finds the ids of labels on two or more releases in the background, and merges two spellings of one label', async () => {
    const result = await enrich.runLabelIdentityBackfill();
    expect(result).toEqual({ found: 2, missing: 0, failed: 0 });

    expect(await labelNamed('Anjunabeats')).toMatchObject({ mbid: MB.anjunabeats, mbid_source: 'release' });
    // "WB Records" is on one release, so the background leaves it for later.
    const warner = await labelNamed('Warner Bros. Records');
    expect(warner).toMatchObject({ mbid: MB.warner, mbid_source: 'release' });
    // Labels on one release wait for their page.
    expect(await labelNamed('Liquicity')).toMatchObject({ mbid: null, mbid_checked_at: null });

    // The album page's lookup fills "WB Records" for free, and the two become one label.
    await enrich.noteReleaseLabels(REL.wb3, [{ mbid: MB.warner, name: 'WB Records' }]);
    expect(await labelNamed('WB Records')).toBeUndefined();
    const credits = (await pool.query(`SELECT c.part, c.rule, c.label_id FROM track_label_credits c WHERE c.track_id = 'wb-3'`)).rows;
    expect(credits).toEqual([{ part: 'WB Records', rule: 'musicbrainz', label_id: warner.id }]);
    expect((await pool.query(`SELECT source, label_id FROM label_name_decisions WHERE match_key = 'wb'`)).rows)
      .toEqual([{ source: 'musicbrainz', label_id: warner.id }]);
    expect((await db.getLabelSummary(warner.id))?.releases).toBe(3);
    // A rescan keeps it: the decision holds.
    await pool.query(`UPDATE tracks SET label_credits_version = NULL WHERE id = 'wb-3'`);
    await sync.syncLabelCredits(pool);
    expect((await pool.query(`SELECT label_id FROM track_label_credits WHERE track_id = 'wb-3'`)).rows[0].label_id).toBe(warner.id);
  });

  it('skips a label MusicBrainz does not answer for, leaving it for the next run', async () => {
    for (const n of [1, 2]) {
      albums[`Flaky ${n}`] = (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $1) RETURNING id', [`Flaky ${n}`])).rows[0].id;
      await addTrack(`flaky-${n}`, `Flaky ${n}`, 'Flaky Records', `20000000-0000-4000-8000-00000000000${n}`);
    }
    await sync.syncLabelCredits(pool);
    jest.mocked(mbReleaseLabels).mockRejectedValueOnce(new Error('MusicBrainz HTTP 503'));
    expect(await enrich.runLabelIdentityBackfill()).toEqual({ found: 0, missing: 0, failed: 1 });
    expect(await labelNamed('Flaky Records')).toMatchObject({ mbid: null, mbid_checked_at: null });
    // Next run: answered (no label of that name), and stamped.
    expect(await enrich.runLabelIdentityBackfill()).toEqual({ found: 0, missing: 1, failed: 0 });
    expect((await labelNamed('Flaky Records')).mbid_checked_at).not.toBeNull();
  });

  it('builds the About card when the page opens: facts, owners, founders, description and logo, kept for later', async () => {
    const anjunabeats = await labelNamed('Anjunabeats');
    // Anjunadeep is in the library: its own release names it.
    await enrich.resolveLabelMbid((await labelNamed('Anjunadeep')).id);
    jest.mocked(mbGetLabel).mockResolvedValueOnce(mbLabel({
      mbid: MB.anjunabeats, name: 'Anjunabeats', area: 'United Kingdom', begin: '2000-04-01', wikidataId: 'Q551566',
      links: [{ url: 'https://anjunabeats.com/', type: 'official site' }],
      relations: [
        { kind: 'founder', targetMbid: MB.aboveBeyond, targetName: 'Above & Beyond', begin: null, end: null },
        { kind: 'founder', targetMbid: 'a1b2c3d4-0000-4000-8000-0000000000a3', targetName: 'Jono Grant', begin: '2000', end: '2000' },
        { kind: 'owned-by', targetMbid: MB.involved, targetName: 'Involved Group', begin: null, end: null },
        { kind: 'owned-by', targetMbid: 'a1b2c3d4-0000-4000-8000-0000000000a4', targetName: 'CDjshop owner', begin: '2006', end: '2009' },
        { kind: 'owns', targetMbid: MB.anjunadeep, targetName: 'Anjunadeep', begin: null, end: null },
        { kind: 'owns', targetMbid: 'a1b2c3d4-0000-4000-8000-0000000000a5', targetName: 'Anjunachill', begin: null, end: null },
      ],
    }));
    jest.mocked(wikidataLabelFacts).mockResolvedValueOnce({ enwikiTitle: 'Anjunabeats', logoFile: null });
    jest.mocked(wikipediaSummary).mockResolvedValueOnce({ text: 'Anjunabeats is a British record label.', url: 'https://en.wikipedia.org/wiki/Anjunabeats' });
    jest.mocked(fanartLabel).mockResolvedValueOnce({ musiclabel: [
      { id: '1', url: 'https://assets.fanart.tv/fanart/labels/x/musiclabel/white.png', colour: 'white', likes: '3' },
    ] });
    jest.mocked(readLogo).mockResolvedValueOnce({ url: 'https://assets.fanart.tv/fanart/labels/x/musiclabel/white.png', width: 400, height: 270, monochrome: true });

    const about = await enrich.getLabelAbout(anjunabeats.id);
    expect(about).toMatchObject({
      movedTo: null, musicBrainzId: MB.anjunabeats, area: 'United Kingdom', founded: '2000-04-01',
      description: { source: 'wikipedia', text: 'Anjunabeats is a British record label.' },
      logo: { provider: 'fanarttv', monochrome: true, width: 400, height: 270 },
      // Owners today only; imprints only when they are in the library; founders linked when they are.
      partOf: [{ name: 'Involved Group', labelId: null }],
      imprints: [{ name: 'Anjunadeep', labelId: (await labelNamed('Anjunadeep')).id }],
    });
    expect(about!.founders).toEqual(expect.arrayContaining([
      { name: 'Above & Beyond', artistId: expect.any(String) },
      { name: 'Jono Grant', artistId: null },
    ]));
    expect(about!.links).toEqual([
      { url: 'https://anjunabeats.com/', type: 'official site' },
      { url: `https://musicbrainz.org/label/${MB.anjunabeats}`, type: 'musicbrainz' },
    ]);
    // Last.fm isn't asked: Wikipedia, above it, had text.
    expect(lastFmArtistInfo).not.toHaveBeenCalled();

    // Kept: the next opening asks no provider.
    jest.mocked(mbGetLabel).mockClear();
    expect(await enrich.getLabelAbout(anjunabeats.id)).toEqual(about);
    expect(mbGetLabel).not.toHaveBeenCalled();

    // Off the admin's lists, a provider's part isn't shown.
    await db.setSystemSetting('metadataProviderPriority', { labelLogo: ['wikimedia'], labelInfo: ['wikipedia'] });
    const narrowed = await enrich.getLabelAbout(anjunabeats.id);
    expect(narrowed).toMatchObject({ logo: null, area: null, partOf: [], links: [], description: { source: 'wikipedia' } });
    await db.setSystemSetting('metadataProviderPriority', null);
  });

  it('finds a one-release label by one exact search hit when its page opens, and takes Last.fm text only about the label', async () => {
    const liquicity = await labelNamed('Liquicity');
    jest.mocked(mbGetLabel).mockResolvedValueOnce(mbLabel({ mbid: MB.liquicity, name: 'Liquicity', area: 'Netherlands' }));
    jest.mocked(fanartLabel).mockResolvedValueOnce(null);
    jest.mocked(lastFmArtistInfo).mockResolvedValueOnce({
      name: 'Liquicity', url: 'https://www.last.fm/music/Liquicity',
      bio: { summary: 'Liquicity is a Dutch liquid drum and bass record label, run since 2011. <a href="https://www.last.fm/music/Liquicity">Read more on Last.fm</a>' },
    });
    const about = await enrich.getLabelAbout(liquicity.id);
    expect(await labelNamed('Liquicity')).toMatchObject({ mbid: MB.liquicity, mbid_source: 'search' });
    expect(about).toMatchObject({
      area: 'Netherlands', logo: null,
      description: { source: 'lastfm', text: 'Liquicity is a Dutch liquid drum and bass record label, run since 2011.', url: 'https://www.last.fm/music/Liquicity' },
    });
    expect(lastFmArtistInfo).toHaveBeenLastCalledWith('Liquicity', 'lastfm-key', { exactName: true });

    // Kygo: a library artist of that name, whom MusicBrainz doesn't link to the label. No Last.fm text.
    const kygo = await labelNamed('Kygo');
    jest.mocked(mbGetLabel).mockResolvedValueOnce(mbLabel({ mbid: MB.kygo, name: 'Kygo' }));
    jest.mocked(fanartLabel).mockResolvedValueOnce(null);
    jest.mocked(lastFmArtistInfo).mockResolvedValueOnce({ name: 'Kygo', bio: { summary: 'Kygo is a record label from Norway.' } });
    expect((await enrich.getLabelAbout(kygo.id))!.description).toBeNull();
  });

  it('leaves a label unresolved when MusicBrainz has no single match, and asks again only after 90 days', async () => {
    const lone = await labelNamed('Lonely Records');
    const about = await enrich.getLabelAbout(lone.id);
    expect(about).toMatchObject({ musicBrainzId: null, logo: null, description: null, links: [], founders: [] });
    expect((await labelNamed('Lonely Records')).mbid_checked_at).not.toBeNull();
    jest.mocked(mbSearchLabels).mockClear();
    await enrich.getLabelAbout(lone.id);
    expect(mbSearchLabels).not.toHaveBeenCalled();
  });

  it('keeps what it has when a provider fails, and asks again next time', async () => {
    const deep = await labelNamed('Anjunadeep');
    jest.mocked(mbGetLabel).mockRejectedValueOnce(new Error('MusicBrainz HTTP 503'));
    const about = await enrich.getLabelAbout(deep.id);
    expect(about).toMatchObject({ musicBrainzId: MB.anjunadeep, description: null, logo: null });
    expect((await db.getLabelIdentity(deep.id))!.infoReadAt).toBeNull();

    jest.mocked(mbGetLabel).mockResolvedValueOnce(mbLabel({ mbid: MB.anjunadeep, name: 'Anjunadeep', area: 'United Kingdom' }));
    jest.mocked(fanartLabel).mockRejectedValueOnce(new Error('fanart.tv down'));
    jest.mocked(lastFmArtistInfo).mockResolvedValueOnce(null);
    expect((await enrich.getLabelAbout(deep.id))!.area).toBe('United Kingdom');
    const stored = (await db.getLabelIdentity(deep.id))!;
    expect(stored.infoReadAt).not.toBeNull();
    // The logo wasn't settled: asked again next time.
    expect(stored.logoReadAt).toBeNull();
  });

  it('sends a page of a label merged away to the label it became', async () => {
    // A one-release spelling the search ties to Anjunabeats' id.
    albums['Anjuna 3'] = (await pool.query(`INSERT INTO albums (title, artist_name) VALUES ('Anjuna 3', 'x') RETURNING id`)).rows[0].id;
    await addTrack('anjuna-3', 'Anjuna 3', 'Anjuna Beats Music', null);
    await sync.syncLabelCredits(pool);
    const variant = await labelNamed('Anjuna Beats Music');
    jest.mocked(mbSearchLabels).mockResolvedValueOnce([{ mbid: MB.anjunabeats, name: 'Anjunabeats', aliases: ['Anjuna Beats Music'] }]);
    const about = await enrich.getLabelAbout(variant.id);
    expect(about!.movedTo).toBe((await labelNamed('Anjunabeats')).id);
    expect(await labelNamed('Anjuna Beats Music')).toBeUndefined();
  });
});
