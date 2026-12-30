/**
 * @jest-environment node
 *
 * The label review queue (docs/record-labels.md, step 6): questions the
 * files leave open, previews from the sync's own plan, answers that hold
 * across rescans, and undo. Against the real schema.
 *
 * Gated on NORSONA_DB_TESTS=1 like the other *.pg tests.
 */
import { Pool } from 'pg';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };
const suffix = `${process.pid}_${Date.now().toString(36)}`;
const ATLANTIC = '4fcdf709-d710-4524-ae76-0d1c19c77d42';
const ELEKTRA = 'c595c289-47ce-4fba-b999-b87503e8cb71';

describeDb('the label review queue', () => {
  jest.setTimeout(120_000);
  const DB_NAME = `norsona_label_review_test_${suffix}`;
  let admin: Pool;
  let db: typeof import('../index');
  let catalogue: typeof import('../../services/labelCatalogue.service');
  let review: typeof import('../../services/labelReview.service');
  let pool: Pool;

  const releases = async (name: string) => (await pool.query(`
    SELECT count(DISTINCT t.album_id)::int AS n FROM labels l
    JOIN track_label_credits c ON c.label_id = l.id JOIN tracks t ON t.id = c.track_id WHERE l.name = $1`, [name])).rows[0].n as number;
  const labelNames = async () => (await pool.query('SELECT name FROM labels ORDER BY name')).rows.map((row) => row.name as string);
  const entry = async (key: string) => (await review.getLabelReviewEntries(pool)).find((e) => e.key === key);
  const decide = async (key: string, outcomeId: string) => {
    const found = await entry(key);
    if (!found) throw new Error(`no entry ${key}`);
    return (await review.decideLabelReview(pool, { key, signature: found.signature, outcomeId, userId: null })).decisionId;
  };

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    catalogue = await import('../../services/labelCatalogue.service');
    review = await import('../../services/labelReview.service');
    pool = await db.initDB();
    const add = async (id: string, album: string, labels: string[]) => {
      const albumId = (await pool.query(
        `INSERT INTO albums (title, artist_name) VALUES ($1, 'Someone') ON CONFLICT (title, artist_name) DO UPDATE SET title = EXCLUDED.title RETURNING id`,
        [album])).rows[0].id;
      await pool.query(`INSERT INTO tracks (id, title, path, album_id, labels, track_number) VALUES ($1, $1, $1, $2, $3, 1)`, [id, albumId, labels]);
    };
    await add('col-legacy', 'Legacy Box', ['Columbia,Legacy']);
    await add('col', 'Kind of Blue', ['Columbia']);
    await add('legacy', 'Legacy Hits', ['Legacy']);
    await add('yoyo-1', 'Yo One', ['YoYo Records']);
    await add('yoyo-2', 'Yo Two', ['YoYo Records']);
    await add('yo-yo', 'Yo Three', ['Yo-Yo Records']);
    await add('atlantic', 'US Album', ['Atlantic']);
    await add('atlantic-uk', 'UK Single', ['Atlantic Records UK']);
    await add('elektra-uk', 'Elektra Single', ['Elektra Records UK']);
    await add('knife', 'Knife', ['Knife Label', 'Sentric Music']);
    await add('kobalt', "Cryin' to You", ['Kobalt Music Services Ltd.']);
    await catalogue.syncLabelCredits(pool);
    await pool.query(`UPDATE labels SET mbid = $1, mbid_source = 'search' WHERE name = 'Atlantic'`, [ATLANTIC]);
    const id = async (name: string) => (await pool.query('SELECT id FROM labels WHERE name = $1', [name])).rows[0].id as string;
    await db.setLabelMbSuggestion(await id('Atlantic Records UK'), { mbid: ATLANTIC, name: 'Atlantic', releaseMbid: ELEKTRA });
    await db.setLabelMbSuggestion(await id('Elektra Records UK'), { mbid: ELEKTRA, name: 'Elektra', releaseMbid: ATLANTIC });
  });
  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('asks the questions the files leave open, once each', async () => {
    const entries = await review.getLabelReviewEntries(pool);
    expect(entries.map((e) => [e.key, e.outcomes.map((o) => o.id)])).toEqual([
      ['split:columbialegacy', ['split', 'keep']],
      ['musicbrainz-name:atlantic records uk:' + ATLANTIC, ['merge', 'keep']],
      ['musicbrainz-name:elektra records uk:' + ELEKTRA, ['identify', 'keep']],
      // Atlantic Records UK / Atlantic is asked once, as MusicBrainz's name.
      ['merge:yo yo>yoyo', ['merge', 'keep']],
      ['publisher:knife label', ['publisher', 'keep']],
      ['label:kobalt music services', ['label', 'keep']],
    ]);
    expect(entries[0]).toMatchObject({ subject: 'Columbia,Legacy', splitInto: ['Columbia', 'Legacy'], totalTracks: 1 });
    expect(entries[4].reason).toBe('Every track also credits a publisher');
  });

  it('previews the label pages each answer makes', async () => {
    const preview = await review.getLabelReviewPreview(pool, 'split:columbialegacy');
    const split = preview!.outcomes.find((o) => o.id === 'split')!.pages;
    expect(split.map((p) => [p.name, p.status, p.releasesBefore, p.releases])).toEqual([
      ['Columbia,Legacy', 'removed', 1, 0],
      ['Columbia', 'changed', 1, 2],
      ['Legacy', 'changed', 1, 2],
    ]);
    expect(split[1].added).toEqual(['Legacy Box']);
    expect(preview!.outcomes.find((o) => o.id === 'keep')!.pages).toEqual([]);

    const kobalt = await review.getLabelReviewPreview(pool, 'label:kobalt music services');
    expect(kobalt!.outcomes[0].pages).toEqual([
      { labelId: null, name: 'Kobalt Music Services Ltd.', status: 'new', releasesBefore: 0, releases: 1, added: ["Cryin' to You"], removed: [] },
    ]);
  });

  it('refuses an answer to a question that changed', async () => {
    await expect(review.decideLabelReview(pool, { key: 'split:columbialegacy', signature: 'old', outcomeId: 'split', userId: null }))
      .rejects.toMatchObject({ code: 'STALE' });
    await expect(decide('split:columbialegacy', 'nonsense')).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });
  });

  it('splits a joined name, and keeps the split across rescans', async () => {
    await decide('split:columbialegacy', 'split');
    expect(await labelNames()).not.toContain('Columbia,Legacy');
    expect([await releases('Columbia'), await releases('Legacy')]).toEqual([2, 2]);
    expect(await entry('split:columbialegacy')).toBeUndefined();

    // A rescan rebuilds every track's credits: the answer stands.
    await pool.query('UPDATE tracks SET label_credits_version = NULL');
    await catalogue.syncLabelCredits(pool);
    expect([await releases('Columbia'), await releases('Legacy')]).toEqual([2, 2]);
    const credits = (await pool.query(`SELECT part, rule FROM track_label_credits WHERE track_id = 'col-legacy' ORDER BY position`)).rows;
    expect(credits).toEqual([{ part: 'Columbia', rule: 'review' }, { part: 'Legacy', rule: 'review' }]);
  });

  it('merges two spellings under the plainer name, and undoes it', async () => {
    const id = await decide('merge:yo yo>yoyo', 'merge');
    expect(await labelNames()).not.toContain('Yo-Yo Records');
    expect(await releases('YoYo Records')).toBe(3);

    // A later answer about the same names has to be undone first.
    await pool.query(`INSERT INTO label_review_decisions (entry_key, kind, decision, signature, names, changes, created_at)
      VALUES ('later', 'publisher', 'publisher', 's', '{YoYo Records}', '{"before":{"yo yo":null},"after":{},"trackIds":[]}', NOW() + interval '1 second')`);
    await expect(review.undoLabelReviewDecision(pool, id)).rejects.toMatchObject({ code: 'LATER_DECISION' });
    await pool.query(`DELETE FROM label_review_decisions WHERE entry_key = 'later'`);

    await review.undoLabelReviewDecision(pool, id);
    expect([await releases('YoYo Records'), await releases('Yo-Yo Records')]).toEqual([2, 1]);
    expect(await entry('merge:yo yo>yoyo')).toBeDefined();
  });

  it('folds a label into the one MusicBrainz names, keeping that one\'s name', async () => {
    await decide(`musicbrainz-name:atlantic records uk:${ATLANTIC}`, 'merge');
    expect(await labelNames()).not.toContain('Atlantic Records UK');
    expect(await releases('Atlantic')).toBe(2);
  });

  it('gives a label MusicBrainz\'s id, and takes it back on undo', async () => {
    const id = await decide(`musicbrainz-name:elektra records uk:${ELEKTRA}`, 'identify');
    const label = async () => (await pool.query(`SELECT mbid::text, mbid_source FROM labels WHERE name = 'Elektra Records UK'`)).rows[0];
    expect(await label()).toEqual({ mbid: ELEKTRA, mbid_source: 'review' });
    await review.undoLabelReviewDecision(pool, id);
    expect(await label()).toEqual({ mbid: null, mbid_source: null });
  });

  it('calls a label a publisher and a publisher a label', async () => {
    const publisher = await decide('publisher:knife label', 'publisher');
    expect(await labelNames()).not.toContain('Knife Label');
    expect((await pool.query(`SELECT outcome, rule FROM track_label_credits WHERE track_id = 'knife' AND part = 'Knife Label'`)).rows)
      .toEqual([{ outcome: 'publisher', rule: 'review' }]);
    await review.undoLabelReviewDecision(pool, publisher);
    expect(await labelNames()).toContain('Knife Label');

    await decide('label:kobalt music services', 'label');
    expect(await releases('Kobalt Music Services Ltd.')).toBe(1);
  });

  it('previews and keeps a joined credit stored whole before the library knew its parts', async () => {
    const add = async (id: string, album: string, labels: string[]) => {
      const albumId = (await pool.query(`INSERT INTO albums (title, artist_name) VALUES ($1, 'Someone') RETURNING id`, [album])).rows[0].id;
      await pool.query(`INSERT INTO tracks (id, title, path, album_id, labels, track_number) VALUES ($1, $1, $1, $2, $3, 1)`, [id, albumId, labels]);
    };
    // Stored whole: neither part was a label yet. Then both turn up on their own.
    await add('dfbr', 'Rough Water', ['Decaydance - Fueled By Ramen']);
    await catalogue.syncLabelCredits(pool);
    await add('decay', 'Panic Album', ['Decaydance']);
    await add('fbr', 'Ramen Album', ['Fueled by Ramen']);
    await catalogue.syncLabelCredits(pool);
    expect(await releases('Decaydance - Fueled By Ramen')).toBe(1);
    expect(await entry('split:decaydance fueled by ramen')).toMatchObject({ splitInto: ['Decaydance', 'Fueled By Ramen'] });

    // The pages as they are now, not as today's parser would read the credit.
    const preview = await review.getLabelReviewPreview(pool, 'split:decaydance fueled by ramen');
    expect(preview!.outcomes.find((o) => o.id === 'split')!.pages.map((p) => [p.name, p.status, p.releasesBefore, p.releases])).toEqual([
      ['Decaydance - Fueled By Ramen', 'removed', 1, 0],
      ['Decaydance', 'changed', 1, 2],
      ['Fueled by Ramen', 'changed', 1, 2],
    ]);
    expect(preview!.outcomes.find((o) => o.id === 'keep')!.pages).toEqual([]);

    // One label holds across a rebuild, though the parser alone would now split it; undo lets it split.
    const decisionId = await decide('split:decaydance fueled by ramen', 'keep');
    await pool.query('UPDATE tracks SET label_credits_version = NULL');
    await catalogue.syncLabelCredits(pool);
    expect(await releases('Decaydance - Fueled By Ramen')).toBe(1);
    expect(await releases('Decaydance')).toBe(1);
    await review.undoLabelReviewDecision(pool, decisionId);
    await pool.query('UPDATE tracks SET label_credits_version = NULL');
    await catalogue.syncLabelCredits(pool);
    expect(await labelNames()).not.toContain('Decaydance - Fueled By Ramen');
    expect(await releases('Decaydance')).toBe(2);
  });

  it('logs an answer that changes nothing, so the question isn\'t asked again', async () => {
    await decide('merge:yo yo>yoyo', 'keep');
    expect(await entry('merge:yo yo>yoyo')).toBeUndefined();
    expect(await releases('Yo-Yo Records')).toBe(1);
    const decisions = await review.getRecentLabelReviewDecisions(pool);
    expect(decisions[0]).toMatchObject({ key: 'merge:yo yo>yoyo', decision: 'dismissed', names: ['Yo-Yo Records', 'YoYo Records'] });
    await review.undoLabelReviewDecision(pool, decisions[0].id);
    expect(await entry('merge:yo yo>yoyo')).toBeDefined();
  });

  it("gives Analyze with AI the labels' facts, relations and releases", async () => {
    const analysis = await import('../../services/reviewAnalysis.service');
    const atlantic = (await pool.query(`SELECT id FROM labels WHERE name = 'Atlantic'`)).rows[0].id as string;
    await pool.query(`UPDATE labels SET area = 'United States', begin_date = '1947', label_code = 121 WHERE id = $1`, [atlantic]);
    await pool.query(`INSERT INTO label_relations (label_id, kind, target_mbid, target_name) VALUES ($1, 'owned-by', $2, 'Warner Music Group')`,
      [atlantic, ELEKTRA]);
    const facts = await analysis.loadLabelFacts([atlantic]);
    expect(facts).toEqual([{
      id: atlantic, area: 'United States', begin: '1947', end: null, labelCode: 121,
      // The UK single joined Atlantic when an earlier test folded Atlantic Records UK into it.
      relations: ['owned by Warner Music Group'], releases: ['UK Single (Someone)', 'US Album (Someone)'],
    }]);
    await expect(analysis.loadLabelFacts([])).resolves.toEqual([]);
  });
});
