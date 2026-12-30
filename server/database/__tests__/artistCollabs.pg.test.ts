/**
 * @jest-environment node
 *
 * Collaborations (database/artistCollabs.ts): "Macklemore & Ryan Lewis" keeps
 * its page and is credited to its people. The review's "Collaboration of A
 * and B" answer with its preview and undo, the question for credits merged
 * away before that answer existed, MusicBrainz's collaboration relation, and
 * links following a merge. The real schema; MusicBrainz isn't asked.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;

describeDb('artist collaborations', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_artist_collabs_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let collabs: typeof import('../artistCollabs');
  let enrichment: typeof import('../../services/artistCollabEnrichment.service');
  let pool: Pool;
  let trackNo = 0;

  const artist = (name: string, mbid: string | null = null) => db.getOrCreateArtist(name, mbid);
  const album = async (title: string, owner: string) =>
    (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $2) RETURNING id', [title, owner])).rows[0].id as string;
  const track = async (artistId: string, credit: string, albumId: string, albumTitle: string) => {
    const id = `Y29sbGFi${trackNo++}`;
    await pool.query(
      `INSERT INTO tracks (id, title, artist, album_artist, album, path, artist_id, album_id, duration, artists)
       VALUES ($1, 'Track', $2, $2, $3, $1, $4, $5, 180, $6)`,
      [id, credit, albumTitle, artistId, albumId, JSON.stringify([credit])],
    );
    return id;
  };
  const idOf = async (name: string) => (await pool.query('SELECT id FROM artists WHERE name = $1', [name])).rows[0]?.id as string | undefined;
  const entryFor = async (subject: string) => (await db.getArtistReviewEntries()).find(e => e.subject === subject);
  const names = (list: Array<{ name: string }>) => list.map(item => item.name);

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    collabs = await import('../artistCollabs');
    enrichment = await import('../../services/artistCollabEnrichment.service');
    pool = await db.initDB();
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('offers "Collaboration of A and B" on a credit row, previews it, applies it and undoes it', async () => {
    const mack = await artist('Macklemore');
    const gemini = await album('Gemini', 'Macklemore');
    await track(mack, 'Macklemore', gemini, 'Gemini');
    const duo = await artist('Macklemore & Ryan Lewis');
    const heist = await album('The Heist', 'Macklemore & Ryan Lewis');
    await track(duo, 'Macklemore & Ryan Lewis', heist, 'The Heist');
    await track(duo, 'Macklemore & Ryan Lewis', heist, 'The Heist');

    const asked = (await entryFor('Macklemore & Ryan Lewis'))!;
    expect(asked).toMatchObject({ kind: 'compound-credit', collabMembers: ['Macklemore', 'Ryan Lewis'] });
    expect(asked.outcomes.map(o => o.id)).toEqual([`merge:${mack}`, `merge:${duo}`, 'collab', 'keep-apart']);
    expect(asked.outcomes.find(o => o.id === 'collab')!.label).toBe('Collaboration of Macklemore and Ryan Lewis');

    const preview = (await db.getArtistReviewPreview(asked.key))!;
    const pages = Object.fromEntries(preview.outcomes.find(o => o.id === 'collab')!.pages.map(p => [p.name, p]));
    expect(pages['Macklemore & Ryan Lewis'].status).toBe('unchanged');
    expect(pages.Macklemore).toMatchObject({ status: 'changed', ownTracks: 1, ownTracksBefore: 1 });
    expect(pages.Macklemore.releases.find(r => r.title === 'The Heist')).toMatchObject({ tracks: 2, change: 'added' });
    expect(pages['Ryan Lewis']).toMatchObject({ artistId: null, status: 'changed' });
    expect(pages['Ryan Lewis'].releases).toEqual([expect.objectContaining({ title: 'The Heist', change: 'added' })]);
    // The other answers don't show a page for someone without one.
    expect(preview.outcomes.find(o => o.id === 'keep-apart')!.pages.map(p => p.name)).not.toContain('Ryan Lewis');

    await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'collab' });
    const lewis = (await idOf('Ryan Lewis'))!;
    expect(lewis).toBeDefined();
    expect(names(await collabs.getCollabMembers(pool, duo))).toEqual(['Macklemore', 'Ryan Lewis']);
    expect(await collabs.listCollaborations(pool)).toEqual([
      { id: duo, name: 'Macklemore & Ryan Lewis', members: [{ id: mack, name: 'Macklemore' }, { id: lewis, name: 'Ryan Lewis' }] },
    ]);
    expect(await entryFor('Macklemore & Ryan Lewis')).toBeUndefined();

    // Ryan Lewis has no tracks of his own, yet stays: his page shows the collaboration.
    await db.purgeOrphanedEntities();
    expect(await idOf('Ryan Lewis')).toBe(lewis);
    const theirs = await collabs.getMemberCollabs(pool, lewis);
    expect(theirs).toEqual([expect.objectContaining({ id: duo, name: 'Macklemore & Ryan Lewis' })]);
    expect(names(theirs[0].members)).toEqual(['Macklemore', 'Ryan Lewis']);
    expect((await db.getArtistLibraryRoles()).inLibrary.has(lewis)).toBe(true);
    // "Popular in your library" ranks the collaboration's songs for each member.
    const { artistLibraryTracks } = await import('../../services/popularTracks.service');
    expect(await artistLibraryTracks('Ryan Lewis', lewis)).toHaveLength(1);
    expect((await collabs.getCollabLinkedArtistIds(pool, mack)).sort()).toEqual([duo, lewis].sort());
    expect((await db.wholeActNames(pool, ['macklemore & ryan lewis'])).has('macklemore & ryan lewis')).toBe(true);

    const decision = (await db.getRecentArtistReviewDecisions()).find(d => d.key === asked.key)!;
    expect(decision).toMatchObject({ decision: 'collab', names: ['Macklemore & Ryan Lewis', 'Macklemore', 'Ryan Lewis'] });

    await db.undoArtistReviewDecision(decision.id);
    expect(await collabs.getCollabMembers(pool, duo)).toEqual([]);
    expect(await idOf('Ryan Lewis')).toBeUndefined();
    expect((await entryFor('Macklemore & Ryan Lewis'))?.kind).toBe('compound-credit');
  });

  it('offers it on a joined name too, and keeps the name whole', async () => {
    await track(await artist('Jay Z'), 'Jay Z', await album('Blueprint', 'Jay Z'), 'Blueprint');
    await track(await artist('Kanye West'), 'Kanye West', await album('Graduation', 'Kanye West'), 'Graduation');
    const throne = await artist('Kanye West and Jay Z');
    await track(throne, 'Kanye West and Jay Z', await album('Watch the Throne', 'Kanye West and Jay Z'), 'Watch the Throne');

    const asked = (await entryFor('Kanye West and Jay Z'))!;
    expect(asked).toMatchObject({ kind: 'joined-credit', collabMembers: ['Kanye West', 'Jay Z'] });
    expect(asked.outcomes.map(o => o.id)).toEqual(['keep-together', 'collab', 'split']);
    await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'collab' });
    await db.runArtistCreditSplitInBackground();

    expect(names(await collabs.getCollabMembers(pool, throne))).toEqual(['Kanye West', 'Jay Z']);
    expect((await pool.query('SELECT artist_id FROM tracks WHERE album = $1', ['Watch the Throne'])).rows[0].artist_id).toBe(throne);
    expect(await entryFor('Kanye West and Jay Z')).toBeUndefined();
  });

  it('asks once about a credit merged away before the answer existed, and gives it its page back', async () => {
    const zed = await artist('Zed');
    await track(zed, 'Zed', await album('Solo', 'Zed'), 'Solo');
    const zedBo = await artist('Zed & Bo');
    const together = await album('Together', 'Zed & Bo');
    const lead = [await track(zed, 'Zed & Bo', together, 'Together'), await track(zed, 'Zed & Bo', together, 'Together')];
    // An old merge: the row only redirects, the tracks are Zed's.
    await pool.query('UPDATE artists SET merged_into = $2 WHERE id = $1', [zedBo, zed]);
    db.clearEntityCaches();

    // One merged after the answer existed was a choice: not asked.
    const kay = await artist('Kay');
    await track(kay, 'Kay', await album('Kay One', 'Kay'), 'Kay One');
    const kayLu = await artist('Kay & Lu');
    await track(kay, 'Kay & Lu', await album('Kay Two', 'Kay & Lu'), 'Kay Two');
    await db.mergeArtistsManually({ canonicalArtistId: kay, duplicateArtistIds: [kayLu], userId: null });
    // Nor a merge into a different spelling of the whole name.
    const sg = await artist('Simon and Garfunkel');
    await track(sg, 'Simon & Garfunkel', await album('Bookends', 'Simon & Garfunkel'), 'Bookends');
    const sgAmp = await artist('Simon & Garfunkel');
    await pool.query('UPDATE artists SET merged_into = $2 WHERE id = $1', [sgAmp, sg]);

    const merged = (await db.getArtistReviewEntries()).filter(e => e.kind === 'merged-collab');
    expect(merged.map(e => e.subject)).toEqual(['Zed & Bo']);
    const asked = merged[0];
    expect(asked).toMatchObject({ totalTracks: 2, collabMembers: ['Zed', 'Bo'] });
    expect(asked.outcomes.map(o => o.label)).toEqual(['Collaboration of Zed and Bo', 'Split into Zed and Bo', 'Keep it merged into "Zed"']);

    const preview = (await db.getArtistReviewPreview(asked.key))!;
    const pages = Object.fromEntries(preview.outcomes.find(o => o.id === 'collab')!.pages.map(p => [p.name, p]));
    expect(pages.Zed).toMatchObject({ ownTracks: 1, ownTracksBefore: 3 });
    expect(pages['Zed & Bo']).toMatchObject({ ownTracks: 2, ownTracksBefore: 0 });
    expect(pages.Zed.releases.find(r => r.title === 'Together')).toMatchObject({ tracks: 2, change: null });

    const { trackIdsToReread } = await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'collab' });
    expect([...trackIdsToReread].sort()).toEqual([...lead].sort());
    expect((await pool.query('SELECT merged_into FROM artists WHERE id = $1', [zedBo])).rows[0].merged_into).toBeNull();
    expect(names(await collabs.getCollabMembers(pool, zedBo))).toEqual(['Zed', 'Bo']);
    // The files, read again, find the row again.
    expect(await db.getOrCreateArtist('Zed & Bo')).toBe(zedBo);
    expect((await db.getArtistReviewEntries()).filter(e => e.kind === 'merged-collab')).toEqual([]);

    // Undone: merged back, and asked again.
    const decision = (await db.getRecentArtistReviewDecisions()).find(d => d.key === asked.key)!;
    const undone = await db.undoArtistReviewDecision(decision.id);
    expect([...undone.trackIdsToReread].sort()).toEqual([...lead].sort());
    expect((await pool.query('SELECT merged_into FROM artists WHERE id = $1', [zedBo])).rows[0].merged_into).toBe(zed);
    expect((await db.getArtistReviewEntries()).filter(e => e.kind === 'merged-collab').map(e => e.subject)).toEqual(['Zed & Bo']);

    // Keeping the merge is remembered and reads as the merge.
    const again = (await entryFor('Zed & Bo'))!;
    await db.decideArtistReview({ key: again.key, signature: again.signature, outcomeId: 'keep-merged' });
    expect(await entryFor('Zed & Bo')).toBeUndefined();
    expect((await db.getRecentArtistReviewDecisions()).find(d => d.key === again.key))
      .toMatchObject({ decision: 'merged', names: ['Zed', 'Zed & Bo'] });
  });

  it('splits a credit merged away before: both artists credited on its tracks, undone by re-reading', async () => {
    // "Martin Garrix & Dua Lipa": the files gave the joined credit Garrix's id, so it went into his row.
    const mg = await artist('Mag Garr', 'aaaaaaaa-0000-4000-8000-000000000001');
    await track(mg, 'Mag Garr', await album('Animals', 'Mag Garr'), 'Animals');
    const dua = await artist('Dua Lee');
    await track(dua, 'Dua Lee', await album('Future', 'Dua Lee'), 'Future');
    const joint = await artist('Mag Garr & Dua Lee');
    const single = await album('Scared', 'Mag Garr & Dua Lee');
    const lead = [await track(mg, 'Mag Garr & Dua Lee', single, 'Scared'), await track(mg, 'Mag Garr & Dua Lee', single, 'Scared')];
    await pool.query('UPDATE artists SET merged_into = $2 WHERE id = $1', [joint, mg]);
    db.clearEntityCaches();

    const asked = (await entryFor('Mag Garr & Dua Lee'))!;
    expect(asked.kind).toBe('merged-collab');
    // Dua Lee is in the library, so she has a card.
    expect(names(asked.artists)).toEqual(['Mag Garr & Dua Lee', 'Mag Garr', 'Dua Lee']);
    expect(asked.outcomes.map(o => o.id)).toEqual(['collab', 'split', 'keep-merged']);

    // The preview: the tracks stay on Mag Garr's page, and Dua Lee gains the single.
    const preview = (await db.getArtistReviewPreview(asked.key))!;
    const pages = Object.fromEntries(preview.outcomes.find(o => o.id === 'split')!.pages.map(p => [p.name, p]));
    expect(pages['Mag Garr']).toMatchObject({ ownTracks: 3, ownTracksBefore: 3 });
    expect(pages['Dua Lee'].releases.concat(pages['Dua Lee'].appearances).map(r => r.title)).toContain('Scared');
    expect(pages['Mag Garr & Dua Lee']).toMatchObject({ ownTracks: 0 });

    const { trackIdsToReread } = await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'split' });
    expect(trackIdsToReread).toEqual([]);
    await db.splitJoinedArtistCredits();
    for (const id of lead) {
      const row = (await pool.query('SELECT artists, artist_id FROM tracks WHERE id = $1', [id])).rows[0];
      expect(JSON.parse(row.artists)).toEqual(['Mag Garr', 'Dua Lee']);
      expect(row.artist_id).toBe(mg);
    }
    expect(await entryFor('Mag Garr & Dua Lee')).toBeUndefined();
    const decision = (await db.getRecentArtistReviewDecisions()).find(d => d.key === asked.key)!;
    expect(decision).toMatchObject({ decision: 'split', names: ['Mag Garr & Dua Lee', 'Mag Garr', 'Dua Lee'] });

    // A rescan writes the file's credit again; the answer splits it again.
    await pool.query('UPDATE tracks SET artists = $2 WHERE id = ANY($1::text[])', [lead, JSON.stringify(['Mag Garr & Dua Lee'])]);
    await db.splitJoinedArtistCredits();
    expect(JSON.parse((await pool.query('SELECT artists FROM tracks WHERE id = $1', [lead[0]])).rows[0].artists)).toEqual(['Mag Garr', 'Dua Lee']);

    // Undone: the tracks are re-read, and the question is asked again.
    const undone = await db.undoArtistReviewDecision(decision.id);
    expect([...undone.trackIdsToReread].sort()).toEqual([...lead].sort());
    expect((await entryFor('Mag Garr & Dua Lee'))?.kind).toBe('merged-collab');
  });

  it("links a collaboration MusicBrainz names when all its people are in the library, unless it was answered", async () => {
    const ann = await artist('Ann');
    const ben = await artist('Ben', 'bbbbbbbb-0000-4000-8000-000000000002');
    await track(ann, 'Ann', await album('Ann Alone', 'Ann'), 'Ann Alone');
    await track(ben, 'Ben', await album('Ben Alone', 'Ben'), 'Ben Alone');
    const annBen = await artist('Ann + Ben', 'abababab-0000-4000-8000-000000000003');
    await track(annBen, 'Ann + Ben', await album('Duets', 'Ann + Ben'), 'Duets');
    const rel = (name: string, id: string | null, direction = 'backward') =>
      ({ 'target-type': 'artist', type: 'collaboration', direction, artist: { id, name } });

    // Ben first on MusicBrainz, Ann first in the name: the name's order wins.
    const relations = [rel('Ben', 'bbbbbbbb-0000-4000-8000-000000000002'), rel('Ann', null), rel('Someone', null, 'forward')];
    expect(enrichment.collabRelationMembers(relations).map(m => m.name)).toEqual(['Ben', 'Ann']);
    expect(await enrichment.noteArtistCollaborations(annBen, [rel('Ann', null), rel('Nobody Here', null)])).toBe(false);
    expect(await enrichment.noteArtistCollaborations(annBen, relations)).toBe(true);
    expect(names(await collabs.getCollabMembers(pool, annBen))).toEqual(['Ann', 'Ben']);
    expect((await pool.query('SELECT DISTINCT source FROM artist_collab_members WHERE collab_id = $1', [annBen])).rows)
      .toEqual([{ source: 'musicbrainz' }]);
    expect(await entryFor('Ann + Ben')).toBeUndefined();

    // A credit the owner answered ("keep together") is theirs to decide.
    const cid = await artist('Cid');
    const dee = await artist('Dee');
    await track(cid, 'Cid', await album('Cid Alone', 'Cid'), 'Cid Alone');
    await track(dee, 'Dee', await album('Dee Alone', 'Dee'), 'Dee Alone');
    const cidDee = await artist('Cid & Dee');
    await track(cidDee, 'Cid & Dee', await album('Cid Dee', 'Cid & Dee'), 'Cid Dee');
    const asked = (await entryFor('Cid & Dee'))!;
    await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'keep-together' });
    expect(await enrichment.noteArtistCollaborations(cidDee, [rel('Cid', null), rel('Dee', null)])).toBe(false);
  });

  it('moves links with a merge', async () => {
    const one = await artist('Eve');
    const two = await artist('Fay');
    const pair = await artist('Eve & Fay');
    await collabs.linkCollabMembers(pool, pair, [one, two], 'review');
    const spelling = await artist('The Eve Fay Duo');
    await collabs.moveCollabLinks(pool, pair, spelling);
    expect(names(await collabs.getCollabMembers(pool, spelling))).toEqual(['Eve', 'Fay']);
    expect(await collabs.getCollabMembers(pool, pair)).toEqual([]);
    // Folding a member into the collaboration drops the self-link.
    await collabs.moveCollabLinks(pool, one, spelling);
    expect(names(await collabs.getCollabMembers(pool, spelling))).toEqual(['Fay']);
  });
});
