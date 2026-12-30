/**
 * @jest-environment node
 *
 * The Artists and Albums advanced query (server/routes/filter.routes.ts)
 * against the real schema: genres and styles from the fused profiles,
 * labels from the files, collaborations, release facts and decades.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';
import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('the library advanced query', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_library_query_test_${suffix}`;
  let admin: Pool;
  let pool: Pool;
  let server: Server;
  let base: string;
  const ids: Record<string, string> = {};

  type Condition = { metadataType: string; operator: string; value?: string };
  const run = async (view: 'artists' | 'albums', ...groups: Condition[][]) => {
    const res = await fetch(`${base}/${view}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groups: groups.map((conditions, i) => ({ id: `g${i}`, conditions: conditions.map(c => ({ value: '', ...c })) })) }),
    });
    expect(res.status).toBe(200);
    const names = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
    return ((await res.json()).ids as string[]).map(id => names[id]).sort();
  };

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    const db = await import('../index');
    const catalogue = await import('../../services/labelCatalogue.service');
    const router = (await import('../../routes/filter.routes')).default;
    pool = await db.initDB();

    const artist = async (name: string, extra: { type?: string; begin?: string } = {}) => {
      ids[name] = (await pool.query(`INSERT INTO artists (name, artist_type, lifespan_begin) VALUES ($1, $2, $3) RETURNING id`,
        [name, extra.type ?? null, extra.begin ?? null])).rows[0].id;
    };
    await artist('Daft Punk', { type: 'Group', begin: '1993' });
    await artist('Macklemore & Ryan Lewis', { type: 'Group', begin: '2008' });
    await artist('Macklemore', { type: 'Person', begin: '1982' });
    await artist('Ryan Lewis', { type: 'Person', begin: '1988' });
    await pool.query(`INSERT INTO artist_collab_members (collab_id, member_id, position, source) VALUES ($1, $2, 0, 'review'), ($1, $3, 1, 'review')`,
      [ids['Macklemore & Ryan Lewis'], ids.Macklemore, ids['Ryan Lewis']]);
    await pool.query(`INSERT INTO artist_labels (artist_id, source, kind, label_mbid, label_name) VALUES ($1, 'musicbrainz', 'founder', gen_random_uuid(), 'Macklemore LLC')`,
      [ids.Macklemore]);

    // Provider tags: {name} objects or plain strings, in community_tags and genres; one list malformed.
    await pool.query(`UPDATE artists SET community_tags = $2, genres = $3 WHERE id = $1`,
      [ids['Daft Punk'], JSON.stringify([{ name: 'French House', count: 100, providers: ['lastfm'] }]), JSON.stringify(['electronic'])]);
    await pool.query(`UPDATE artists SET community_tags = $2 WHERE id = $1`, [ids['Macklemore & Ryan Lewis'], JSON.stringify(['hip-hop', 'name'])]);
    await pool.query(`UPDATE artists SET community_tags = 'not json [' WHERE id = $1`, [ids.Macklemore]);

    const album = async (title: string, artistName: string) => {
      ids[title] = (await pool.query(`INSERT INTO albums (title, artist_name) VALUES ($1, $2) RETURNING id`, [title, artistName])).rows[0].id;
    };
    await album('Discovery', 'Daft Punk');
    await album('The Heist', 'Macklemore & Ryan Lewis');
    await pool.query(`UPDATE albums SET tags = $2 WHERE id = $1`, [ids.Discovery, JSON.stringify(['house', 'electronic'])]);
    const track = async (id: string, albumTitle: string, artistName: string, facts: Record<string, unknown>) => {
      const columns = Object.keys(facts);
      await pool.query(
        `INSERT INTO tracks (id, title, path, album_id, artist_id, track_number${columns.map(c => `, ${c}`).join('')})
         VALUES ($1, $1, $1, $2, $3, 1${columns.map((_, i) => `, $${i + 4}`).join('')})`,
        [id, ids[albumTitle], ids[artistName], ...Object.values(facts)]);
    };
    await track('one-more-time', 'Discovery', 'Daft Punk', {
      year: 2001, media: 'CD', release_status: 'official', release_country: 'GB', lossless: true, catalog_number: 'V2940', labels: ['Virgin'],
    });
    await track('thrift-shop', 'The Heist', 'Macklemore & Ryan Lewis', {
      year: 2012, media: 'Digital Media', release_status: 'official', release_country: 'US', explicit: true, lossless: false, labels: ['Macklemore LLC'],
    });
    await catalogue.syncLabelCredits(pool);

    await pool.query(`INSERT INTO taxonomy_genre (name, hidden, taxonomy_version) VALUES ('Electronic', false, 1), ('Hip Hop', false, 1) ON CONFLICT DO NOTHING`);
    const style = async (genre: string, name: string) => (await pool.query(
      `INSERT INTO style (label, genre, name, source, taxonomy_version) VALUES ($1, $2, $3, 'local', 1)
       ON CONFLICT (label) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [`${genre}---${name}`, genre, name])).rows[0].id as number;
    const frenchHouse = await style('Electronic', 'French House');
    const conscious = await style('Hip Hop', 'Conscious');
    const profile = async (table: 'album_styles' | 'artist_styles', owner: string, genre: string, styleId: number | null, share: number) => {
      const counts = table === 'album_styles' ? 'strength, tracks' : 'albums, tracks';
      await pool.query(`INSERT INTO ${table} (${table === 'album_styles' ? 'album_id' : 'artist_id'}, genre, style_id, share, ${counts}, fusion_version)
        VALUES ($1, $2, $3, $4, $5, 1, 1)`, [ids[owner], genre, styleId, share, table === 'album_styles' ? share : 1]);
    };
    await profile('album_styles', 'Discovery', 'Electronic', null, 1);
    await profile('album_styles', 'Discovery', 'Electronic', frenchHouse, 0.8);
    await profile('album_styles', 'The Heist', 'Hip Hop', null, 1);
    // A tenth of the album: too little to count it as Conscious.
    await profile('album_styles', 'The Heist', 'Hip Hop', conscious, 0.1);
    await profile('artist_styles', 'Daft Punk', 'Electronic', null, 1);
    await profile('artist_styles', 'Daft Punk', 'Electronic', frenchHouse, 0.9);
    await profile('artist_styles', 'Macklemore & Ryan Lewis', 'Hip Hop', null, 1);
    await profile('artist_styles', 'Macklemore & Ryan Lewis', 'Hip Hop', conscious, 0.6);

    const app = express();
    app.use(express.json());
    app.use('/api/filter', router);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/filter`;
  });
  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('genres and styles come from the profiles, with at least a fifth of the album or artist', async () => {
    expect(await run('albums', [{ metadataType: 'style', operator: 'equals', value: 'french house' }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'style', operator: 'equals', value: 'Conscious' }])).toEqual([]);
    expect(await run('albums', [{ metadataType: 'style', operator: 'is not', value: 'French House' }])).toEqual(['The Heist']);
    expect(await run('artists', [{ metadataType: 'style', operator: 'contains', value: 'consc' }])).toEqual(['Macklemore & Ryan Lewis']);
    expect(await run('artists', [{ metadataType: 'genre', operator: 'equals', value: 'Electronic' }])).toEqual(['Daft Punk']);
  });

  it('labels come from the files, and for artists from the labels they are related to', async () => {
    expect(await run('albums', [{ metadataType: 'label', operator: 'equals', value: 'virgin' }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'label', operator: 'contains', value: 'LLC' }])).toEqual(['The Heist']);
    expect(await run('artists', [{ metadataType: 'label', operator: 'equals', value: 'Macklemore LLC' }])).toEqual(['Macklemore', 'Macklemore & Ryan Lewis']);
  });

  it('collaborations, and flags an album has when any track has them', async () => {
    expect(await run('artists', [{ metadataType: 'collaboration', operator: 'is' }])).toEqual(['Macklemore & Ryan Lewis']);
    expect(await run('artists', [{ metadataType: 'collaboration', operator: 'is not' }], [{ metadataType: 'artist_type', operator: 'equals', value: 'group' }]))
      .toEqual(['Daft Punk']);
    expect(await run('albums', [{ metadataType: 'explicit', operator: 'is' }])).toEqual(['The Heist']);
    expect(await run('albums', [{ metadataType: 'lossless', operator: 'is not' }])).toEqual(['The Heist']);
  });

  it('release facts from the files', async () => {
    expect(await run('albums', [{ metadataType: 'media', operator: 'contains', value: 'digital' }])).toEqual(['The Heist']);
    expect(await run('albums', [{ metadataType: 'release_country', operator: 'equals', value: 'gb' }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'release_status', operator: 'equals', value: 'official' }])).toEqual(['Discovery', 'The Heist']);
    expect(await run('albums', [{ metadataType: 'catalog_number', operator: 'contains', value: '2940' }])).toEqual(['Discovery']);
  });

  it('a decade is the ten years from it; a year from an older query counts as its decade', async () => {
    expect(await run('albums', [{ metadataType: 'year', operator: 'equals', value: '2000' }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'year', operator: 'equals', value: '2005' }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'year', operator: 'after', value: '2000' }])).toEqual(['The Heist']);
    expect(await run('albums', [{ metadataType: 'year', operator: 'before', value: '2010' }])).toEqual(['Discovery']);
    expect(await run('artists', [{ metadataType: 'lifespan_begin', operator: 'equals', value: '1980' }])).toEqual(['Macklemore', 'Ryan Lewis']);
    // Years still compare as years.
    expect(await run('albums', [{ metadataType: 'year', operator: 'greater than', value: '2010' }])).toEqual(['The Heist']);
  });

  it('tags: any of a list, or none of it, by whole name in any case', async () => {
    const list = (...names: string[]) => JSON.stringify(names);
    expect(await run('artists', [{ metadataType: 'community_tags', operator: 'any of', value: list('french house') }])).toEqual(['Daft Punk']);
    // The providers' genres count as tags too.
    expect(await run('artists', [{ metadataType: 'community_tags', operator: 'any of', value: list('Electronic', 'hip-hop') }]))
      .toEqual(['Daft Punk', 'Macklemore & Ryan Lewis']);
    // A whole name: "house" isn't "French House"; nor is a key of the stored objects a tag.
    expect(await run('artists', [{ metadataType: 'community_tags', operator: 'any of', value: list('house', 'count') }])).toEqual([]);
    expect(await run('artists', [{ metadataType: 'community_tags', operator: 'none of', value: list('hip-hop', 'electronic') }]))
      .toEqual(['Macklemore', 'Ryan Lewis']);
    expect(await run('albums', [{ metadataType: 'tags', operator: 'any of', value: list('HOUSE') }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'tags', operator: 'none of', value: list('house') }])).toEqual(['The Heist']);
    // One name without the list brackets works too; an empty list asks nothing.
    expect(await run('albums', [{ metadataType: 'tags', operator: 'any of', value: 'electronic' }])).toEqual(['Discovery']);
    expect(await run('albums', [{ metadataType: 'tags', operator: 'any of', value: '[]' }])).toEqual([]);
  });

  it('gives the genre filter each artist\'s and album\'s genres and styles', async () => {
    const read = async (view: string) => (await fetch(`${base}/genres/${view}`)).json();
    const albums = await read('albums');
    const named = (data: any, id: string) => (data.members[id] ?? []).map((at: number) => data.keys[at].key).sort();
    expect(named(albums, ids.Discovery)).toEqual(['Electronic', 'Electronic---French House']);
    expect(albums.keys.find((k: any) => k.key === 'Electronic---French House')).toEqual({ key: 'Electronic---French House', genre: 'Electronic', style: 'French House' });
    // Under a fifth of it doesn't count.
    expect(named(albums, ids['The Heist'])).toEqual(['Hip Hop']);
    const artists = await read('artists');
    expect(named(artists, ids['Daft Punk'])).toContain('Electronic');
    expect((await fetch(`${base}/genres/tracks`)).status).toBe(404);
  });

  it('suggests each field\'s values, most used first', async () => {
    const values = async (view: string, field: string) => (await (await fetch(`${base}/values/${view}/${field}`)).json()).values;
    expect(await values('albums', 'style')).toEqual([{ value: 'French House', count: 1 }]);
    expect(await values('albums', 'label')).toEqual([{ value: 'Macklemore LLC', count: 1 }, { value: 'Virgin', count: 1 }]);
    expect(await values('albums', 'release_country')).toEqual([{ value: 'GB', count: 1 }, { value: 'US', count: 1 }]);
    expect((await values('artists', 'genre')).map((v: { value: string }) => v.value)).toEqual(['Electronic', 'Hip Hop']);
    expect(await values('artists', 'community_tags')).toEqual([
      { value: 'electronic', count: 1 }, { value: 'french house', count: 1 }, { value: 'hip-hop', count: 1 }, { value: 'name', count: 1 },
    ]);
    expect((await fetch(`${base}/values/albums/constructor`)).status).toBe(404);
    expect((await fetch(`${base}/values/songs/style`)).status).toBe(404);
  });

  it('keeps the catalog revision over a restart, and still corrects a wrong Various Artists flag', async () => {
    const { recomputeIsVaPseudo } = await import('../index');
    const { getCatalogRevision } = await import('../../services/apiV1Dto.service');
    const flagged = async () => (await pool.query('SELECT name FROM artists WHERE is_va_pseudo ORDER BY name')).rows.map(row => row.name);
    await pool.query(`INSERT INTO artists (name, is_va_pseudo) VALUES ('Various Artists', FALSE)`);
    await pool.query(`UPDATE artists SET is_va_pseudo = TRUE WHERE name = 'Macklemore'`);
    await pool.query(`UPDATE artists SET is_va_pseudo = NULL WHERE name = 'Ryan Lewis'`);

    await recomputeIsVaPseudo();
    expect(await flagged()).toEqual(['Various Artists']);
    expect((await pool.query('SELECT 1 FROM artists WHERE is_va_pseudo IS NULL')).rowCount).toBe(0);

    // Every start runs it: with nothing to correct, clients keep their saved catalog.
    const revision = await getCatalogRevision();
    await recomputeIsVaPseudo();
    expect(await getCatalogRevision()).toBe(revision);
  });
});
