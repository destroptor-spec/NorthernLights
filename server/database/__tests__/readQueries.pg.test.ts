/**
 * @jest-environment node
 *
 * Every SQL statement in this repo is only exercised at runtime. On 2026-09-02
 * that let a parse-time type error reach production and take the library down:
 *
 *     /api/v1/albums 500 — operator does not exist: uuid > text   (SQLSTATE 42883)
 *
 * Three keyset queries compared `(title, id) > ($1::text, $2::text)` against a
 * `uuid` primary key. Postgres rejects that when it *parses* the statement, so
 * even the first unpaginated page failed — and no test could see it, because
 * nothing in the suite touches a database.
 *
 * This builds a throwaway database, applies the real schema via initDB(), and
 * calls the actual exported read functions. The assertion is deliberately about
 * a *class* of Postgres error rather than specific values: a query whose text is
 * wrong fails at parse time whatever arguments it receives, which is precisely
 * why the outage was reachable on page one.
 *
 * Gated on NORSONA_DB_TESTS=1 so `npm test` stays runnable without Postgres.
 * When the gate is on and the database is unreachable, these FAIL rather than
 * skip — a silently-skipped guard is worse than none.
 */
import { Pool } from 'pg';
import { AUDIO_FEATURE_VERSION } from '../../services/audioFeatureVersion';

const ENABLED = process.env.NORSONA_DB_TESTS === '1';
const describeDb = ENABLED ? describe : describe.skip;

// Postgres codes meaning "this statement is wrong regardless of its arguments".
// These are the outage class. Anything else — a not-null violation, a malformed
// uuid literal — comes from the arguments this sweep guessed, not from the SQL.
const SQL_DEFECT_CODES: Record<string, string> = {
  '42601': 'syntax_error',
  '42703': 'undefined_column',
  '42883': 'undefined_function_or_operator',
  '42P01': 'undefined_table',
  '42804': 'datatype_mismatch',
  '42P18': 'indeterminate_datatype',
  '42846': 'cannot_coerce',
  '42P10': 'invalid_column_reference',
};

const DB_NAME = `norsona_test_${process.pid}_${Date.now().toString(36)}`;
const ADMIN = { user: process.env.DB_USER || 'musicuser', password: process.env.DB_PASSWORD || 'musicpass', host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432) };

const USER_ID = '11111111-1111-4111-8111-111111111111';
const TRACK_ID = 'dGVzdC90cmFjay5mbGFj';

let admin: Pool;
let db: typeof import('../index');
let pool: Pool;
let seeded: { artistId: string; albumId: string; genreId: string };

describeDb('database read queries', () => {
  jest.setTimeout(120_000);

  beforeAll(async () => {
    admin = new Pool({ ...ADMIN, database: 'postgres', connectionTimeoutMillis: 5000 });
    await admin.query(`CREATE DATABASE ${DB_NAME}`);

    // initDB() reads env when first called and memoises the pool, so the target
    // must be set before the module is imported.
    process.env.DB_NAME = DB_NAME;
    db = await import('../index');
    pool = await db.initDB();

    const artist = await pool.query("INSERT INTO artists (name) VALUES ('Test Artist') RETURNING id");
    const album = await pool.query("INSERT INTO albums (title) VALUES ('Test Album') RETURNING id");
    const genre = await pool.query("INSERT INTO genres (name) VALUES ('Test Genre') RETURNING id");
    seeded = { artistId: artist.rows[0].id, albumId: album.rows[0].id, genreId: genre.rows[0].id };

    await pool.query(
      `INSERT INTO users (id, username, password_hash, role) VALUES ($1, 'tester', 'x', 'admin')
       ON CONFLICT DO NOTHING`, [USER_ID]).catch(() => { /* shape may differ; user-scoped reads then report as needing args */ });

    for (let i = 0; i < 3; i++) {
      await pool.query(
        `INSERT INTO tracks (id, title, artist, album, path, artist_id, album_id, duration)
         VALUES ($1, $2, 'Test Artist', 'Test Album', $3, $4, $5, 180)`,
        [`${TRACK_ID}${i}`, `Test Track ${i}`, `dGVzdC90cmFjaw==${i}`, seeded.artistId, seeded.albumId],
      );
    }
  });

  afterAll(async () => {
    try { if (pool) await pool.end(); } catch { /* already closed */ }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
  });

  it('selects legacy feature versions for reanalysis and preserves loudness on feature writes', async () => {
    const legacyId = `${TRACK_ID}0`;
    const currentId = `${TRACK_ID}1`;
    const simulatedId = `${TRACK_ID}2`;
    const features = { bpm: 120, acoustic_vector: Array(8).fill(0.5), embedding_vector: [1, ...Array(1279).fill(0)] };
    try {
      await db.addTrackFeatures(legacyId, features);
      await db.setTrackLoudness(currentId, -12, -1);
      await db.addTrackFeatures(currentId, { ...features, feature_version: AUDIO_FEATURE_VERSION });
      await db.addTrackFeatures(simulatedId, { ...features, is_simulated: true, feature_version: AUDIO_FEATURE_VERSION });
      expect((await db.getTracksWithoutFeatures()).map(row => row.id)).toEqual([legacyId]);
      await db.addTrackFeatures(legacyId, { ...features, feature_version: AUDIO_FEATURE_VERSION });
      expect(await db.getTracksWithoutFeatures()).toEqual([]);
      const row = (await pool.query('SELECT feature_version, loudness_lufs FROM track_features WHERE track_id = $1', [currentId])).rows[0];
      expect(row).toMatchObject({ feature_version: AUDIO_FEATURE_VERSION, loudness_lufs: -12 });
      expect((await db.getTracksWithSimulatedFeatures()).map(row => row.id)).toEqual([simulatedId]);
    } finally {
      await pool.query('DELETE FROM track_features WHERE track_id = ANY($1::text[])', [[legacyId, currentId, simulatedId]]);
    }
  });

  it('stores a measured length and keeps it while the file header claims the same wrong one', async () => {
    // Tracks keep their path base64-encoded, and their id is that, encoded again.
    const filePath = Buffer.from('/music/T.I. - Paper Trail/06 - Whatever You Like.mp3').toString('base64');
    const id = Buffer.from(filePath).toString('base64');
    const features = { bpm: 120, acoustic_vector: Array(8).fill(0.5), embedding_vector: [1, ...Array(1279).fill(0)], feature_version: AUDIO_FEATURE_VERSION };
    const lengthOf = async () => (await pool.query('SELECT duration, header_duration FROM tracks WHERE id = $1', [id])).rows[0];
    try {
      await db.addTrack({ path: filePath, title: 'Whatever You Like', artist: 'T.I.', duration: 1214.5 } as never);
      // A normal analysis (nothing measured) leaves the length alone.
      expect(await db.addTrackFeatures(id, features)).toEqual({ correctedDuration: null });
      expect(await lengthOf()).toEqual({ duration: 1214.5, header_duration: null });

      expect(await db.addTrackFeatures(id, { ...features, measured_duration: 249.783 }))
        .toEqual({ correctedDuration: { from: 1214.5, to: 249.783 } });
      expect(await lengthOf()).toMatchObject({ header_duration: 1214.5 });
      expect((await lengthOf()).duration).toBeCloseTo(249.783, 2);
      // Measured again (re-analysis): already right, the header's claim kept.
      expect(await db.addTrackFeatures(id, { ...features, measured_duration: 249.8 })).toEqual({ correctedDuration: null });
      expect(await lengthOf()).toMatchObject({ header_duration: 1214.5 });

      // A rescan reading the same claim keeps the measured length…
      await db.addTrack({ path: filePath, title: 'Whatever You Like (retagged)', artist: 'T.I.', duration: 1214.5 } as never);
      expect((await lengthOf()).duration).toBeCloseTo(249.783, 2);
      // …and a new claim (the file was replaced) is taken as it is.
      await db.addTrack({ path: filePath, title: 'Whatever You Like', artist: 'T.I.', duration: 250.1 } as never);
      expect(await lengthOf()).toEqual({ duration: 250.1, header_duration: null });

      // Simulated features never touch the length.
      expect(await db.addTrackFeatures(id, { ...features, is_simulated: true, measured_duration: 100 })).toEqual({ correctedDuration: null });
      expect((await lengthOf()).duration).toBe(250.1);
    } finally {
      await pool.query('DELETE FROM tracks WHERE id = $1', [id]);
    }
  });

  it('matches across fields, escapes literal symbols and keeps bounded fuzzy hits below direct matches', async () => {
    const ids = ['search-creep', 'search-combined', 'search-symbols'];
    await pool.query(`INSERT INTO tracks (id, artist, title, album) VALUES
      ($1, 'Radiohead', 'Creep', 'Pablo Honey'),
      ($2, 'Someone Else', 'Radiohead Creep', 'Cover'),
      ($3, 'Percent', $4, 'Symbols')`, [...ids, '100%_done\\take']);
    try {
      const both = async (q: string) => {
        const grouped = (await db.searchLibrary(q, USER_ID)).tracks.map(row => row.id);
        const ranked = (await db.searchLibraryRanked(q, USER_ID)).results.filter(row => row.type === 'track');
        expect(grouped).toEqual(ranked.map(row => row.item.id));
        return grouped;
      };
      expect((await both('Radiohead Creep')).slice(0, 2)).toEqual([ids[1], ids[0]]);
      expect(await both('honey creep radiohead')).toContain(ids[0]);
      expect(await both('Crepe')).toContain(ids[0]);
      for (const q of ['%', '_', '\\']) expect(await both(q)).toEqual([ids[2]]);
      await pool.query(`INSERT INTO tracks (id, title) SELECT 'suggestion-' || i, 'Crepe ' || i FROM generate_series(1,5) i`);
      expect(await both('Crepe')).not.toContain(ids[0]);
    } finally {
      await pool.query("DELETE FROM tracks WHERE id = ANY($1) OR id LIKE 'suggestion-%'", [ids]);
    }
  });

  it('returns 100 ranked hits on request and resumes through tied labels without repeats', async () => {
    await pool.query(`INSERT INTO tracks (id, title)
      SELECT 'page-check-' || i, 'Pagination fixture' FROM generate_series(1,105) i`);
    try {
      const first = await db.searchLibraryRanked('Pagination fixture', USER_ID, { limit: 100 });
      expect(first.results).toHaveLength(100);
      expect(first.nextCursor).toBeTruthy();
      const last = await db.searchLibraryRanked('Pagination fixture', USER_ID, { limit: 100, cursor: first.nextCursor! });
      expect(last.results).toHaveLength(5);
      expect(last.nextCursor).toBeNull();
      expect(new Set([...first.results, ...last.results].map(row => row.item.id)).size).toBe(105);
    } finally {
      await pool.query("DELETE FROM tracks WHERE id LIKE 'page-check-%'");
    }
  });

  it('returns stored artist artwork in Jump back in without waiting for client entity pages', async () => {
    const { computeJumpBackIn } = await import('../../services/smartHub.service');
    await pool.query(`INSERT INTO user_playback_stats (user_id, track_id, play_count, last_played_at)
      VALUES ($1, $2, 1, NOW()) ON CONFLICT (user_id, track_id)
      DO UPDATE SET last_played_at = NOW()`, [USER_ID, `${TRACK_ID}0`]);
    try {
      for (const [image, artwork, expected] of [
        [null, '/artwork.jpg', '/artwork.jpg'],
        ['', '/artwork.jpg', '/artwork.jpg'],
        ['/portrait.jpg', '/artwork.jpg', '/portrait.jpg'],
        [null, null, null],
      ]) {
        await pool.query('UPDATE artists SET image_url = $1, artwork_url = $2 WHERE id = $3', [image, artwork, seeded.artistId]);
        const tile = (await computeJumpBackIn(USER_ID)).find(t => t.type === 'artist' && t.id === seeded.artistId);
        expect(tile).toMatchObject({ title: 'Test Artist', imageUrl: expected });
      }
    } finally {
      await pool.query('UPDATE artists SET image_url = NULL, artwork_url = NULL WHERE id = $1', [seeded.artistId]);
      await pool.query('DELETE FROM user_playback_stats WHERE user_id = $1 AND track_id = $2', [USER_ID, `${TRACK_ID}0`]);
    }
  });

  it('returns stored artist artwork for similar artists when the primary image is missing', async () => {
    const neighbour = (await pool.query("INSERT INTO artists (name) VALUES ('Neighbour Artist') RETURNING id")).rows[0].id;
    const ownIds = [`${TRACK_ID}0`, `${TRACK_ID}1`];
    const neighbourIds = ['bmVpZ2hib3VyMA==', 'bmVpZ2hib3VyMQ=='];
    const features = { bpm: 120, acoustic_vector: Array(8).fill(0.5), embedding_vector: [1, ...Array(1279).fill(0)], feature_version: AUDIO_FEATURE_VERSION };
    try {
      for (const [i, id] of neighbourIds.entries()) {
        await pool.query(
          `INSERT INTO tracks (id, title, artist, album, path, artist_id, album_id, duration)
           VALUES ($1, $2, 'Neighbour Artist', 'Test Album', $3, $4, $5, 180)`,
          [id, `Neighbour Track ${i}`, `bmVpZ2hib3Vy${i}`, neighbour, seeded.albumId],
        );
      }
      for (const id of [...ownIds, ...neighbourIds]) await db.addTrackFeatures(id, features);
      await db.refreshArtistAudioProfiles();
      for (const [image, artwork, expected] of [
        [null, '/artwork.jpg', '/artwork.jpg'],
        ['', '/artwork.jpg', '/artwork.jpg'],
        ['/portrait.jpg', '/artwork.jpg', '/portrait.jpg'],
        [null, null, undefined],
      ]) {
        await pool.query('UPDATE artists SET image_url = $1, artwork_url = $2 WHERE id = $3', [image, artwork, neighbour]);
        const similar = (await db.getSimilarArtistsByAudioProfile(seeded.artistId)).find(a => a.id === neighbour);
        expect(similar).toMatchObject({ name: 'Neighbour Artist', imageUrl: expected });
      }
    } finally {
      await pool.query('DELETE FROM track_features WHERE track_id = ANY($1::text[])', [[...ownIds, ...neighbourIds]]);
      await pool.query('DELETE FROM tracks WHERE id = ANY($1::text[])', [neighbourIds]);
      await pool.query('DELETE FROM artists WHERE id = $1', [neighbour]);
      await db.refreshArtistAudioProfiles();
    }
  });

  it('leaves tracks with stand-in features out of similar artists, on both sides', async () => {
    const real = (await pool.query("INSERT INTO artists (name) VALUES ('Real Neighbour') RETURNING id")).rows[0].id;
    const standIn = (await pool.query("INSERT INTO artists (name) VALUES ('Stand-in Neighbour') RETURNING id")).rows[0].id;
    const ownIds = [`${TRACK_ID}0`, `${TRACK_ID}1`, `${TRACK_ID}2`];
    const realIds = ['cmVhbDA=', 'cmVhbDE='];
    const standInIds = ['c3RhbmRpbjA=', 'c3RhbmRpbjE='];
    const sound = (value: number, axis: number) => ({
      bpm: 120,
      acoustic_vector: Array(8).fill(value),
      embedding_vector: Array.from({ length: 1280 }, (_, i) => (i === axis ? 1 : 0)),
      feature_version: AUDIO_FEATURE_VERSION,
    });
    try {
      for (const [artistId, ids] of [[real, realIds], [standIn, standInIds]] as const) {
        for (const [i, id] of ids.entries()) {
          await pool.query(
            `INSERT INTO tracks (id, title, artist, album, path, artist_id, album_id, duration)
             VALUES ($1, $2, 'Neighbour', 'Test Album', $3, $4, $5, 180)`,
            [id, `Neighbour Track ${id}`, `${id}path`, artistId, seeded.albumId],
          );
        }
      }
      // The artist's two real tracks and the real neighbour share a sound; the
      // artist's third track is a stand-in at the centre of the space.
      await db.addTrackFeatures(ownIds[0], sound(0.9, 0));
      await db.addTrackFeatures(ownIds[1], sound(0.9, 0));
      await db.addTrackFeatures(ownIds[2], { ...sound(0.5, 1), is_simulated: true });
      for (const id of realIds) await db.addTrackFeatures(id, sound(0.9, 0));
      for (const id of standInIds) await db.addTrackFeatures(id, { ...sound(0.5, 1), is_simulated: true });
      await db.refreshArtistAudioProfiles();

      const similar = await db.getSimilarArtistsByAudioProfile(seeded.artistId);
      expect(similar.map(a => a.id)).not.toContain(standIn);
      const match = similar.find(a => a.id === real);
      // Without the stand-in in the target, the two profiles are identical.
      expect(match?.matchScore).toBe(100);

      // A collaboration and its members are linked in About instead, both ways.
      const duo = (await pool.query("INSERT INTO artists (name) VALUES ('Test Artist & Real Neighbour') RETURNING id")).rows[0].id;
      try {
        await db.linkCollabMembers(pool, duo, [seeded.artistId, real], 'review');
        expect((await db.getSimilarArtistsByAudioProfile(seeded.artistId)).map(a => a.id)).not.toContain(real);
        expect((await db.getSimilarArtistsByAudioProfile(real)).map(a => a.id)).not.toContain(seeded.artistId);
      } finally {
        await pool.query('DELETE FROM artists WHERE id = $1', [duo]);
      }
      const profiled = await pool.query('SELECT artist_id FROM artist_audio_profiles WHERE artist_id = $1', [standIn]);
      expect(profiled.rowCount).toBe(0);
    } finally {
      await pool.query('DELETE FROM track_features WHERE track_id = ANY($1::text[])', [[...ownIds, ...realIds, ...standInIds]]);
      await pool.query('DELETE FROM tracks WHERE id = ANY($1::text[])', [[...realIds, ...standInIds]]);
      await pool.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [[real, standIn]]);
      await db.refreshArtistAudioProfiles();
    }
  });

  it('returns stored artist artwork in search, subscriptions, auto-add and concerts', async () => {
    const trackId = `${TRACK_ID}0`;
    const artistId = seeded.artistId;
    await pool.query(`INSERT INTO user_playback_stats (user_id, track_id, play_count, last_played_at)
      VALUES ($1, $2, 3, NOW()) ON CONFLICT (user_id, track_id)
      DO UPDATE SET play_count = 3, last_played_at = NOW()`, [USER_ID, trackId]);
    await pool.query(`INSERT INTO concert_events (jambase_event_id, artist_id, event_date)
      VALUES ('artwork-test', $1, CURRENT_DATE + 7)`, [artistId]);
    const images = async () => {
      const ranked = (await db.searchLibraryRanked('Test Artist', USER_ID)).results
        .find(r => r.type === 'artist' && (r.item as any).id === artistId)?.item as any;
      const autoAdd = (await db.getAutoAddCandidates(USER_ID)).find((a: any) => a.id === artistId);
      await db.addArtistSubscription(USER_ID, artistId);
      const subscribed = (await db.getArtistSubscriptions(USER_ID)).find((a: any) => a.id === artistId);
      const event = (await db.getHubEventsForUser(USER_ID)).find((e: any) => e.artist_id === artistId);
      await db.removeArtistSubscription(USER_ID, artistId);
      await db.dismissAutoArtist(USER_ID, artistId);
      const dismissed = (await db.getDismissedAutoArtists(USER_ID)).find((a: any) => a.id === artistId);
      await db.undismissAutoArtist(USER_ID, artistId);
      return {
        ranked: ranked?.image_url,
        autoAdd: autoAdd?.image_url,
        topArtists: (await db.getUserTopArtists(USER_ID)).find((a: any) => a.id === artistId)?.image_url,
        librarySearch: (await db.searchLibraryArtists(USER_ID, 'Test Artist')).find((a: any) => a.id === artistId)?.image_url,
        subscribed: subscribed?.image_url,
        event: event?.artist_image_url,
        dismissed: dismissed?.image_url,
      };
    };
    const every = (url: string) => ({ ranked: url, autoAdd: url, topArtists: url, librarySearch: url, subscribed: url, event: url, dismissed: url });
    try {
      for (const [image, artwork, expected] of [
        [null, '/artwork.jpg', '/artwork.jpg'],
        ['', '/artwork.jpg', '/artwork.jpg'],
        ['/portrait.jpg', '/artwork.jpg', '/portrait.jpg'],
      ] as const) {
        await pool.query('UPDATE artists SET image_url = $1, artwork_url = $2 WHERE id = $3', [image, artwork, artistId]);
        expect(await images()).toEqual(every(expected));
      }
    } finally {
      await pool.query('UPDATE artists SET image_url = NULL, artwork_url = NULL WHERE id = $1', [artistId]);
      await pool.query("DELETE FROM concert_events WHERE jambase_event_id = 'artwork-test'");
      await pool.query('DELETE FROM user_artist_subscriptions WHERE user_id = $1', [USER_ID]);
      await pool.query('DELETE FROM user_dismissed_auto_artists WHERE user_id = $1', [USER_ID]);
      await pool.query('DELETE FROM user_playback_stats WHERE user_id = $1 AND track_id = $2', [USER_ID, trackId]);
    }
  });

  it('selects never-fetched artists first, then imageless library artists past the cache TTL', async () => {
    const day = 86400;
    const now = Math.floor(Date.now() / 1000);
    const rows: Array<[string, string | null, number, boolean]> = [
      ['Stale Imageless', null, now - 40 * day, true],
      ['Recent Imageless', null, now - 5 * day, true],
      ['Stale With Image', '/portrait.jpg', now - 40 * day, true],
      ['Never Fetched', null, 0, true],
      ['Stale Credit Only', null, now - 40 * day, false],
      ['Never Fetched Credit Only', null, 0, false],
    ];
    const ids: string[] = [];
    try {
      for (const [i, [name, image, lastUpdated, hasTracks]] of rows.entries()) {
        const id = (await pool.query('INSERT INTO artists (name, image_url, last_updated) VALUES ($1, $2, $3) RETURNING id', [name, image, lastUpdated])).rows[0].id;
        ids.push(id);
        if (!hasTracks) continue;
        await pool.query(
          `INSERT INTO tracks (id, title, artist, album, path, artist_id, album_id, duration)
           VALUES ($1, 'Track', $2, 'Test Album', $3, $4, $5, 180)`,
          [`c2VsZWN0b3I=${i}`, name, `c2VsZWN0b3I=${i}`, id, seeded.albumId],
        );
      }
      const selected = (await db.getArtistsNeedingImage(50)).map(a => a.name).filter(name => rows.some(r => r[0] === name));
      expect(selected).toEqual(['Never Fetched', 'Never Fetched Credit Only', 'Stale Imageless']);
    } finally {
      await pool.query('DELETE FROM tracks WHERE artist_id = ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [ids]);
    }
  });

  describe('artist MusicBrainz ids come from the files', () => {
    const TONY = '00000000-0000-4000-8000-0000000000a1';
    const DIANA = '00000000-0000-4000-8000-0000000000a2';
    const OTHER = '00000000-0000-4000-8000-0000000000a3';
    const NOT_FIRST = '00000000-0000-4000-8000-0000000000a4';
    const ALONE = '00000000-0000-4000-8000-0000000000a5';
    const ids: string[] = [];
    let trackNo = 0;
    const artistRow = async (name: string, mbid: string | null) => {
      const id = (await pool.query('INSERT INTO artists (name, mbid) VALUES ($1, $2) RETURNING id', [name, mbid])).rows[0].id;
      ids.push(id);
      return id;
    };
    const track = async (artistId: string, artists: string[], mbArtistId: string | null) => {
      const id = `bWJpZA==${trackNo++}`;
      await pool.query(
        `INSERT INTO tracks (id, title, artist, album, path, artist_id, album_id, duration, artists, mb_artist_id)
         VALUES ($1, 'Track', $2, 'Test Album', $1, $3, $4, 180, $5, $6)`,
        [id, artists.join(' & '), artistId, seeded.albumId, JSON.stringify(artists), mbArtistId],
      );
    };
    const mbidOf = async (id: string) => (await pool.query('SELECT mbid FROM artists WHERE id = $1', [id])).rows[0].mbid;

    afterAll(async () => {
      await pool.query('DELETE FROM tracks WHERE artist_id = ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [ids]);
    });

    it('lets an artist page fill an empty id but never replace one', async () => {
      const { upsertArtistCache } = await import('../../services/metadata/cache');
      const kept = await artistRow('ZZ Keeps Id', TONY);
      const filled = await artistRow('ZZ Gets Id', null);
      await upsertArtistCache('ZZ Keeps Id', null, null, DIANA);
      await upsertArtistCache('ZZ Gets Id', null, null, DIANA, false);
      expect(await mbidOf(kept)).toBe(TONY);
      expect(await mbidOf(filled)).toBe(DIANA);
    });

    it("takes the id the artist's own tracks agree on when none of them carry the stored one", async () => {
      const tony = await artistRow('ZZ Tiësto "Tony"', DIANA);
      await track(tony, ['ZZ Tiësto "Tony"', 'ZZ Diana'], TONY);
      await track(tony, ['ZZ Tiësto "Tony"'], TONY);

      const backed = await artistRow('ZZ Backed', DIANA);
      await track(backed, ['ZZ Backed'], DIANA);
      await track(backed, ['ZZ Backed'], TONY);

      const disagreeing = await artistRow('ZZ Disagreeing', DIANA);
      await track(disagreeing, ['ZZ Disagreeing'], TONY);
      await track(disagreeing, ['ZZ Disagreeing'], OTHER);

      const notFirst = await artistRow('ZZ Not First', NOT_FIRST);
      await track(notFirst, ['ZZ Someone Else', 'ZZ Not First'], TONY);

      const missing = await artistRow('ZZ Missing Id', DIANA);
      await track(missing, ['ZZ Missing Id'], TONY);
      await track(missing, ['ZZ Missing Id'], null);

      const changed = await db.alignArtistMbidsWithTracks();

      expect(changed.filter(c => c.name.startsWith('ZZ '))).toEqual([{ name: 'ZZ Tiësto "Tony"', from: DIANA, to: TONY }]);
      expect(await mbidOf(tony)).toBe(TONY);
      for (const id of [backed, disagreeing, missing]) expect(await mbidOf(id)).toBe(DIANA);
      expect(await mbidOf(notFirst)).toBe(NOT_FIRST);
    });

    it("takes the file's id for a person whose row holds another artist's id", async () => {
      const shm = await artistRow('ZZ Swedish House Mafia', TONY);
      const connie = await artistRow('ZZ Connie', TONY);
      // Two spellings of one artist share the id; neither is changed by a file giving it.
      const spelling = await artistRow('ZZ Swedish House Mafia (spelling)', TONY);
      // An id no other row holds stays, whatever a file says.
      const alone = await artistRow('ZZ Alone', ALONE);

      expect(await db.getOrCreateArtist('ZZ Connie', DIANA)).toBe(connie);
      expect(await db.getOrCreateArtist('ZZ Swedish House Mafia (spelling)', TONY)).toBe(spelling);
      expect(await db.getOrCreateArtist('ZZ Alone', OTHER)).toBe(alone);

      expect(await mbidOf(connie)).toBe(DIANA);
      for (const id of [shm, spelling]) expect(await mbidOf(id)).toBe(TONY);
      expect(await mbidOf(alone)).toBe(ALONE);
    });
  });

  describe('artist names follow the files, merges hold', () => {
    const SABRINA_MBID = '00000000-0000-4000-8000-00000000aaaa';
    const KANJI_MBID = '00000000-0000-4000-8000-00000000bbbb';
    const GLUED_MBID = '00000000-0000-4000-8000-00000000cccc';
    const created = new Set<string>();
    const artist = async (name: string, mbid: string | null) => {
      const id = await db.getOrCreateArtist(name, mbid);
      created.add(id);
      return id;
    };
    const row = async (id: string) => (await pool.query('SELECT name, mbid, merged_into FROM artists WHERE id = $1', [id])).rows[0];
    const mbidCandidate = async (mbid: string) =>
      (await db.getArtistDuplicateCandidates()).find(c => c.candidateKey === `artist-mbid:${mbid}`);

    afterAll(async () => {
      await pool.query("DELETE FROM artist_duplicate_reviews WHERE candidate_key LIKE 'artist-mbid:00000000-%' OR artist_ids::text LIKE ANY($1)",
        [[...created].map(id => `%${id}%`)]);
      await pool.query('UPDATE artists SET merged_into = NULL WHERE id = ANY($1::uuid[])', [[...created]]);
      await pool.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [[...created]]);
    });

    it('gives a different spelling of the same MusicBrainz artist its own row, and reuses the row for the same spelling', async () => {
      const salerno = await artist('ZZ Sabrina Salerno', SABRINA_MBID);
      const sabrina = await artist('ZZ Sabrina', SABRINA_MBID);

      expect(sabrina).not.toBe(salerno);
      expect(await row(sabrina)).toMatchObject({ name: 'ZZ Sabrina', mbid: SABRINA_MBID });
      expect(await artist('zz sabrina', SABRINA_MBID)).toBe(sabrina);
      expect(await artist('ZZ Sabrina Salerno', SABRINA_MBID)).toBe(salerno);
    });

    it('applies the same rule to names without Latin letters', async () => {
      const kanji = await artist('植松伸夫', KANJI_MBID);
      expect(await artist('植松伸夫', KANJI_MBID)).toBe(kanji);
      expect(await artist('ZZ Nobuo Uematsu', KANJI_MBID)).not.toBe(kanji);
    });

    it('lists the spellings for review, hides them once kept apart, and keeps a fold after it', async () => {
      const salerno = await artist('ZZ Sabrina Salerno', SABRINA_MBID);
      const sabrina = await artist('ZZ Sabrina', SABRINA_MBID);
      const candidate = await mbidCandidate(SABRINA_MBID);
      expect(candidate?.artists.map(a => a.id).sort()).toEqual([salerno, sabrina].sort());

      await db.dismissArtistDuplicateCandidate({ candidateKey: candidate!.candidateKey, signature: candidate!.signature, artistIds: [salerno, sabrina] });
      expect(await mbidCandidate(SABRINA_MBID)).toBeUndefined();

      await db.mergeArtistsManually({ canonicalArtistId: salerno, duplicateArtistIds: [sabrina] });
      expect(await artist('ZZ Sabrina', SABRINA_MBID)).toBe(salerno);
      expect(await artist('ZZ Sabrina', null)).toBe(salerno);
      expect((await row(sabrina)).merged_into).toBe(salerno);
    });

    it('counts a merged row\'s MusicBrainz id for the artist it was folded into', async () => {
      const glued = await artist('ZZ CleanZZ CleanZZ Other', GLUED_MBID);
      const clean = await artist('ZZ Clean', null);
      await db.mergeArtistsManually({ canonicalArtistId: clean, duplicateArtistIds: [glued] });

      // The fold holds for the clean spelling, found through the merged row's MBID.
      expect(await artist('ZZ Clean', GLUED_MBID)).toBe(clean);
      // A new spelling of that MusicBrainz artist gets its own row and is listed next to it.
      const duo = await artist('ZZ Clean vs. ZZ Other', GLUED_MBID);
      expect(duo).not.toBe(clean);
      const candidate = await mbidCandidate(GLUED_MBID);
      expect(candidate?.artists.map(a => a.id).sort()).toEqual([clean, duo].sort());
    });
  });

  describe('joined credits of two library artists count for both', () => {
    const DUO_MBID = '00000000-0000-4000-8000-00000000dddd';
    const artistIds = new Set<string>();
    const albumIds: string[] = [];
    let trackNo = 0;
    const artist = async (name: string, mbid: string | null = null) => {
      const id = await db.getOrCreateArtist(name, mbid);
      artistIds.add(id);
      return id;
    };
    const album = async (title: string, owner: string) => {
      const id = (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $2) RETURNING id', [title, owner])).rows[0].id;
      albumIds.push(id);
      return id;
    };
    const track = async (artistId: string, artists: string[], albumId = seeded.albumId, albumArtist: string | null = null) => {
      const id = `am9pbmVk${trackNo++}`;
      await pool.query(
        `INSERT INTO tracks (id, title, artist, album_artist, album, path, artist_id, album_id, duration, artists)
         VALUES ($1, 'Track', $2, $3, 'Album', $1, $4, $5, 180, $6)`,
        [id, artists[0], albumArtist, artistId, albumId, JSON.stringify(artists)],
      );
      return id;
    };
    const trackRow = async (id: string) => (await pool.query('SELECT artists, artist_id FROM tracks WHERE id = $1', [id])).rows[0];

    afterAll(async () => {
      await pool.query("DELETE FROM tracks WHERE id LIKE 'am9pbmVk%'");
      await pool.query('DELETE FROM albums WHERE id = ANY($1::uuid[])', [albumIds]);
      await pool.query("UPDATE artists SET merged_into = NULL WHERE name LIKE 'ZZ %'");
      await pool.query("DELETE FROM artists WHERE name LIKE 'ZZ %'");
    });

    it('splits a joined guest credit when each name is credited on its own, and leaves the rest whole', async () => {
      const jt = await artist('ZZ JT');
      const timba = await artist('ZZ Timba');
      const fifty = await artist('ZZ Fifty');
      await track(jt, ['ZZ JT']);
      await track(timba, ['ZZ Timba']);
      await track(await artist('ZZ Matrix'), ['ZZ Matrix']);
      await track(await artist('ZZ Nik'), ['ZZ Nik']);
      await track(await artist('ZZ Jay'), ['ZZ Jay']);

      const guest = await track(fifty, ['ZZ Fifty', 'ZZ Timba and ZZ JT']);
      // The scanner gives every credited name a row.
      const guestRow = await artist('ZZ Timba and ZZ JT');
      // Leads a track of its own: an act or a collaboration, which only the user can tell.
      const lead = await artist('ZZ JT & ZZ Timba');
      const owned = await track(lead, ['ZZ JT & ZZ Timba']);
      const leadAsGuest = await track(fifty, ['ZZ Fifty', 'ZZ JT & ZZ Timba']);
      // The files give the joined name a MusicBrainz id: one act.
      await artist('ZZ Matrix & ZZ Timba', DUO_MBID);
      const duo = await track(fifty, ['ZZ Fifty', 'ZZ Matrix & ZZ Timba']);
      // Only one half is an artist of its own.
      const simon = await track(fifty, ['ZZ Fifty', 'ZZ JT & ZZ Garfunkel']);
      // The user merged another row into the joined one.
      const kept = await artist('ZZ Nik & ZZ Jay');
      await db.mergeArtistsManually({ canonicalArtistId: kept, duplicateArtistIds: [await artist('ZZ Nik und Jay (old tag)')] });
      const merged = await track(fifty, ['ZZ Fifty', 'ZZ Nik & ZZ Jay']);

      await db.runArtistCreditSplitInBackground();

      expect(await trackRow(guest)).toEqual({ artists: JSON.stringify(['ZZ Fifty', 'ZZ Timba', 'ZZ JT']), artist_id: fifty });
      expect(await trackRow(owned)).toEqual({ artists: JSON.stringify(['ZZ JT & ZZ Timba']), artist_id: lead });
      for (const id of [leadAsGuest, duo, simon, merged]) {
        expect(JSON.parse((await trackRow(id)).artists)).toHaveLength(2);
      }
      // The emptied guest row is purged.
      expect((await pool.query('SELECT 1 FROM artists WHERE id = $1', [guestRow])).rows).toHaveLength(0);
      expect((await db.getArtistAppearsOnTracks(timba, 'ZZ Timba')).map(t => t.id)).toEqual([guest]);
    });

    it('splits a guest comma list stored as one name when each name is credited on its own', async () => {
      const fifty = await artist('ZZ Fifty');
      await track(await artist('ZZ Ed'), ['ZZ Ed']);
      await track(await artist('ZZ Taylor'), ['ZZ Taylor']);
      await track(await artist('ZZ Tyler'), ['ZZ Tyler']);
      const list = await track(fifty, ['ZZ Fifty', 'ZZ Ed, ZZ Taylor']);
      await artist('ZZ Ed, ZZ Taylor');
      // A name whose parts aren't all artists stays whole.
      const tyler = await track(fifty, ['ZZ Fifty', 'ZZ Tyler, the ZZ Creator']);

      await db.runArtistCreditSplitInBackground();

      expect(await trackRow(list)).toEqual({ artists: JSON.stringify(['ZZ Fifty', 'ZZ Ed', 'ZZ Taylor']), artist_id: fifty });
      expect(JSON.parse((await trackRow(tyler)).artists)).toEqual(['ZZ Fifty', 'ZZ Tyler, the ZZ Creator']);
    });

    it("lists an album credited to two library artists among each one's own releases", async () => {
      const jt = await artist('ZZ JT');
      const timba = await artist('ZZ Timba');
      const other = await artist('ZZ Other');
      const joint = await album('ZZ Joint Album', 'ZZ JT + ZZ Timba');
      const byOther = await track(other, ['ZZ Other'], joint, 'ZZ JT + ZZ Timba');
      const withTimba = await track(other, ['ZZ Other', 'ZZ Timba'], joint, 'ZZ JT + ZZ Timba');
      // "ZZ JT & ZZ Timba" leads a track of its own (previous test): its album waits for review.
      const leadAlbum = await album('ZZ Lead Album', 'ZZ JT & ZZ Timba');
      const onLeadAlbum = await track(other, ['ZZ Other'], leadAlbum, 'ZZ JT & ZZ Timba');
      const duoAlbum = await album('ZZ Duo Album', 'ZZ Timba & ZZ Garfunkel');
      const onDuoAlbum = await track(other, ['ZZ Other', 'ZZ Timba'], duoAlbum, 'ZZ Timba & ZZ Garfunkel');
      // An act with its own MusicBrainz id owns its album alone.
      await artist('ZZ JT & The ZZ Timbas', DUO_MBID.replace('dddd', 'eeee'));
      await track(timba, ['The ZZ Timbas']);
      const actAlbum = await album('ZZ Act Album', 'ZZ JT & The ZZ Timbas');
      const onActAlbum = await track(other, ['ZZ Other'], actAlbum, 'ZZ JT & The ZZ Timbas');

      const ownedIds = async (id: string, name: string) => (await db.getUncreditedTracksOnOwnedAlbums(id, name)).map(t => t.id).sort();
      expect(await ownedIds(jt, 'ZZ JT')).toEqual([byOther, withTimba].sort());
      expect(await ownedIds(timba, 'ZZ Timba')).toEqual([byOther, withTimba].sort());
      // Its own release, not an appearance; the duo album (Garfunkel isn't an artist of their own) is one.
      const appearances = (await db.getArtistAppearsOnTracks(timba, 'ZZ Timba')).map(t => t.id);
      expect(appearances).not.toContain(withTimba);
      expect(appearances).toContain(onDuoAlbum);
      expect(await ownedIds(timba, 'ZZ Timba')).not.toContain(onDuoAlbum);
      expect(await ownedIds(jt, 'ZZ JT')).not.toContain(onActAlbum);
      expect(await ownedIds(jt, 'ZZ JT')).not.toContain(onLeadAlbum);
    });
  });

  describe('artist review queue', () => {
    let trackNo = 0;
    const artist = (name: string, mbid: string | null = null) => db.getOrCreateArtist(name, mbid);
    const album = async (title: string, owner: string) =>
      (await pool.query('INSERT INTO albums (title, artist_name) VALUES ($1, $2) RETURNING id', [title, owner])).rows[0].id;
    const track = async (artistId: string, artists: string[], albumId = seeded.albumId, albumTitle = 'Album') => {
      const id = `cmV2aWV3${trackNo++}`;
      await pool.query(
        `INSERT INTO tracks (id, title, artist, album, path, artist_id, album_id, duration, artists)
         VALUES ($1, 'Track', $2, $3, $1, $4, $5, 180, $6)`,
        [id, artists.join(' feat. '), albumTitle, artistId, albumId, JSON.stringify(artists)],
      );
      return id;
    };
    const entry = async (key: string) => (await db.getArtistReviewEntries()).find(e => e.key === key);

    afterAll(async () => {
      await pool.query("DELETE FROM tracks WHERE id LIKE 'cmV2aWV3%'");
      await pool.query("DELETE FROM albums WHERE title LIKE 'YY %'");
      await pool.query("DELETE FROM artist_duplicate_reviews WHERE candidate_key LIKE '%yy%'");
      await pool.query("UPDATE artists SET merged_into = NULL WHERE name LIKE 'YY %'");
      await pool.query("DELETE FROM artists WHERE name LIKE 'YY %'");
    });

    it('asks about a joined name that leads tracks, previews both answers, and applies and undoes a split', async () => {
      const flash = await artist('YY Flash');
      await track(flash, ['YY Flash']);
      await track(await artist('YY Five'), ['YY Five']);
      const joined = await artist('YY Flash & YY Five');
      const message = await album('YY The Message', 'YY Flash & YY Five');
      const lead = [await track(joined, ['YY Flash & YY Five'], message, 'YY The Message'), await track(joined, ['YY Flash & YY Five'], message, 'YY The Message')];

      const key = (await db.getArtistReviewEntries()).find(e => e.subject === 'YY Flash & YY Five')?.key;
      expect(key).toBeDefined();
      const asked = (await entry(key!))!;
      expect(asked).toMatchObject({ kind: 'joined-credit', splitInto: ['YY Flash', 'YY Five'], totalTracks: 2 });
      expect(asked.outcomes.map(o => o.id)).toEqual(['keep-together', 'collab', 'split']);

      const preview = (await db.getArtistReviewPreview(key!))!;
      const pages = (id: string) => Object.fromEntries(preview.outcomes.find(o => o.id === id)!.pages.map(p => [p.name, p]));
      expect(Object.values(pages('keep-together')).map(p => p.status)).toEqual(['unchanged', 'unchanged', 'unchanged']);
      const split = pages('split');
      expect(split['YY Flash & YY Five'].status).toBe('removed');
      expect(split['YY Flash']).toMatchObject({ status: 'changed', ownTracks: 3, ownTracksBefore: 1 });
      expect(split['YY Five'].releases.find(r => r.title === 'YY The Message')).toMatchObject({ tracks: 2, change: 'added' });

      await db.decideArtistReview({ key: key!, signature: asked.signature, outcomeId: 'split' });
      expect(await entry(key!)).toBeUndefined();
      for (const id of lead) {
        expect((await pool.query('SELECT artists, artist_id FROM tracks WHERE id = $1', [id])).rows[0])
          .toEqual({ artists: JSON.stringify(['YY Flash', 'YY Five']), artist_id: flash });
      }
      expect((await db.getAlbumCoOwners(pool, ['YY Flash & YY Five'])).get('yy flash & yy five')).toEqual(['YY Flash', 'YY Five']);

      const decision = (await db.getRecentArtistReviewDecisions()).find(d => d.key === key);
      expect(decision).toMatchObject({ decision: 'split', names: ['YY Flash & YY Five', 'YY Flash', 'YY Five'] });
      const undone = await db.undoArtistReviewDecision(decision!.id);
      expect(undone.trackIdsToReread.sort()).toEqual([...lead].sort());
      expect((await db.getRecentArtistReviewDecisions()).find(d => d.key === key)).toBeUndefined();
    });

    it('keeps a joined name together, guest credits included', async () => {
      const fifty = await artist('YY Fifty');
      await track(fifty, ['YY Fifty']);
      await track(await artist('YY Nik'), ['YY Nik']);
      await track(await artist('YY Jay'), ['YY Jay']);
      await track(await artist('YY Nik & YY Jay'), ['YY Nik & YY Jay']);
      const asked = (await db.getArtistReviewEntries()).find(e => e.subject === 'YY Nik & YY Jay')!;
      await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'keep-together' });

      const guest = await track(fifty, ['YY Fifty', 'YY Nik & YY Jay']);
      await db.runArtistCreditSplitInBackground();
      expect(await entry(asked.key)).toBeUndefined();
      expect((await pool.query('SELECT artists FROM tracks WHERE id = $1', [guest])).rows[0].artists)
        .toBe(JSON.stringify(['YY Fifty', 'YY Nik & YY Jay']));
    });

    it('asks whether a comma list leading tracks is one artist or several people, and splits it', async () => {
      // Prod's Hampenberg shape: the files give the list the duo's id, which the
      // first person's row also holds.
      const DUO = '00000000-0000-4000-8000-00000000aaaa';
      const ACT = '00000000-0000-4000-8000-00000000bbbb';
      const morten = await artist('YY Morten', DUO);
      const brown = await artist('YY Brown');
      await track(morten, ['YY Morten']);
      await track(brown, ['YY Brown']);
      await track(await artist('YY Yepha'), ['YY Yepha']);
      const people = await artist('YY Morten, YY Brown', DUO);
      expect(people).not.toBe(morten);
      const chart = await album('YY Dance Chart', 'YY Various');
      const klovn = await track(people, ['YY Morten, YY Brown', 'YY Yepha'], chart, 'YY Dance Chart');
      // A scan can also give the list to another row through an id.
      const act = await artist('YY Morten & YY Brown', ACT);
      await track(act, ['YY Morten & YY Brown']);
      const viaId = await track(act, ['YY Morten, YY Brown']);

      const asked = (await db.getArtistReviewEntries()).find(e => e.subject === 'YY Morten, YY Brown')!;
      expect(asked).toMatchObject({ kind: 'people-credit', splitInto: ['YY Morten', 'YY Brown'], totalTracks: 1 });
      expect(asked.outcomes.map(o => o.label)).toEqual(['Keep as one artist', 'Collaboration of YY Morten and YY Brown', 'Split into YY Morten and YY Brown']);
      // Asked once, not also as a spelling of the artist whose id it carries.
      expect(await entry(`artist-mbid:${DUO}`)).toBeUndefined();
      // Left whole until answered.
      await db.runArtistCreditSplitInBackground();
      expect((await pool.query('SELECT artists FROM tracks WHERE id = $1', [klovn])).rows[0].artists)
        .toBe(JSON.stringify(['YY Morten, YY Brown', 'YY Yepha']));

      const split = (await db.getArtistReviewPreview(asked.key))!.outcomes.find(o => o.id === 'split')!;
      expect(split.pages.find(p => p.name === 'YY Morten, YY Brown')?.status).toBe('removed');
      const brownPage = split.pages.find(p => p.name === 'YY Brown')!;
      expect(brownPage.status).toBe('changed');
      expect(brownPage.appearances.find(r => r.title === 'YY Dance Chart')).toMatchObject({ change: 'added' });

      await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'split' });
      const row = async (id: string) => (await pool.query('SELECT artists, artist_id FROM tracks WHERE id = $1', [id])).rows[0];
      expect(await row(klovn)).toEqual({ artists: JSON.stringify(['YY Morten', 'YY Brown', 'YY Yepha']), artist_id: morten });
      expect(await row(viaId)).toEqual({ artists: JSON.stringify(['YY Morten', 'YY Brown']), artist_id: morten });
      expect((await pool.query('SELECT 1 FROM artists WHERE id = $1', [people])).rows).toHaveLength(0);

      const decision = (await db.getRecentArtistReviewDecisions()).find(d => d.key === asked.key)!;
      expect(decision).toMatchObject({ decision: 'split', names: ['YY Morten, YY Brown', 'YY Morten', 'YY Brown'] });
      expect((await db.undoArtistReviewDecision(decision.id)).trackIdsToReread.sort()).toEqual([klovn, viaId].sort());
    });

    it('splits a list whose last name is a joined guest in turn', async () => {
      for (const name of ['YY Jeezy', 'YY Slick', 'YY Blood']) await track(await artist(name), [name]);
      await track(await artist('YY Guru'), ['YY Guru', 'YY Slick and YY Blood']);
      const lead = await artist('YY Jeezy, YY Slick and YY Blood');
      const owned = await track(lead, ['YY Jeezy, YY Slick and YY Blood']);
      const asked = (await db.getArtistReviewEntries()).find(e => e.subject === 'YY Jeezy, YY Slick and YY Blood')!;
      expect(asked).toMatchObject({ kind: 'people-credit', splitInto: ['YY Jeezy', 'YY Slick and YY Blood'] });

      await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'split' });
      expect((await pool.query('SELECT artists FROM tracks WHERE id = $1', [owned])).rows[0].artists)
        .toBe(JSON.stringify(['YY Jeezy', 'YY Slick', 'YY Blood']));
    });

    it('asks about a comma list without an id whose people the library does not know yet', async () => {
      const lead = await artist('YY Dominion, YY Zumaeta (NZ)');
      const owned = await track(lead, ['YY Dominion, YY Zumaeta (NZ)']);
      // A name with a comma that is one artist carries an id; a suffix isn't a person.
      await track(await artist('YY Tyler, the Creator', '00000000-0000-4000-8000-00000000cccc'), ['YY Tyler, the Creator']);
      await track(await artist('YY Odom, Jr.'), ['YY Odom, Jr.']);

      const entries = await db.getArtistReviewEntries();
      expect(entries.find(e => e.subject === 'YY Tyler, the Creator')).toBeUndefined();
      expect(entries.find(e => e.subject === 'YY Odom, Jr.')).toBeUndefined();
      const asked = entries.find(e => e.subject === 'YY Dominion, YY Zumaeta (NZ)')!;
      expect(asked).toMatchObject({ kind: 'people-credit', splitInto: ['YY Dominion', 'YY Zumaeta (NZ)'] });

      await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: 'split' });
      const row = (await pool.query('SELECT artists, artist_id FROM tracks WHERE id = $1', [owned])).rows[0];
      expect(row.artists).toBe(JSON.stringify(['YY Dominion', 'YY Zumaeta (NZ)']));
      expect((await pool.query('SELECT name FROM artists WHERE id = $1', [row.artist_id])).rows[0].name).toBe('YY Dominion');
    });

    it('merges two spellings from the queue and undoes the merge', async () => {
      const MBID = '00000000-0000-4000-8000-00000000ffff';
      const salerno = await artist('YY Sabrina Salerno', MBID);
      const sabrina = await artist('YY Sabrina', MBID);
      const salernoTrack = await track(salerno, ['YY Sabrina Salerno']);
      const sabrinaTrack = await track(sabrina, ['YY Sabrina']);
      const asked = (await entry(`artist-mbid:${MBID}`))!;
      expect(asked.kind).toBe('same-musicbrainz');

      const preview = (await db.getArtistReviewPreview(asked.key))!;
      const keepSalerno = preview.outcomes.find(o => o.id === `merge:${salerno}`)!;
      expect(keepSalerno.pages.find(p => p.name === 'YY Sabrina')?.status).toBe('removed');
      expect(keepSalerno.pages.find(p => p.name === 'YY Sabrina Salerno')).toMatchObject({ ownTracks: 2, ownTracksBefore: 1 });

      const { decisionId } = await db.decideArtistReview({ key: asked.key, signature: asked.signature, outcomeId: `merge:${salerno}` });
      expect((await pool.query('SELECT merged_into FROM artists WHERE id = $1', [sabrina])).rows[0].merged_into).toBe(salerno);

      const decision = (await db.getRecentArtistReviewDecisions()).find(d => d.key === asked.key)!;
      expect(decision.id).toBe(decisionId);
      expect(decision).toMatchObject({ decision: 'merged', names: ['YY Sabrina Salerno', 'YY Sabrina'] });
      const undone = await db.undoArtistReviewDecision(decision.id);
      expect((await pool.query('SELECT merged_into FROM artists WHERE id = $1', [sabrina])).rows[0].merged_into).toBeNull();
      expect(undone.trackIdsToReread.sort()).toEqual([salernoTrack, sabrinaTrack].sort());
    });

    it('refuses to undo a decision older than 30 days', async () => {
      const id = (await pool.query(`
        INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, created_at)
        VALUES ('artist-normalized:yy old', 'x', 'dismissed', NOW() - interval '31 days') RETURNING id`)).rows[0].id;
      await expect(db.undoArtistReviewDecision(id)).rejects.toThrow('30 days');
    });
  });

  it('keeps a mapped folder\'s name, and its own name when none is given', async () => {
    const named = "/folders/Blå — O'Brien";
    const plain = '/folders/plain';
    try {
      expect(await db.addDirectory(named, '  Vinyl rips  ')).toMatchObject({ name: 'Vinyl rips' });
      await db.addDirectory(plain);
      // Mapping again without a name keeps the name it has.
      await db.addDirectory(named);
      let entries = (await db.getDirectoryEntries()).filter(entry => entry.path.startsWith('/folders/'));
      expect(entries).toEqual([{ path: plain, name: null }, { path: named, name: 'Vinyl rips' }]);
      expect(await db.getDirectories()).toEqual(expect.arrayContaining([named, plain]));

      expect(await db.renameDirectory(plain, 'Main library')).toBe(true);
      expect(await db.renameDirectory(named, '   ')).toBe(true);
      expect(await db.renameDirectory('/folders/not-mapped', 'x')).toBe(false);
      entries = (await db.getDirectoryEntries()).filter(entry => entry.path.startsWith('/folders/'));
      expect(entries).toEqual([{ path: named, name: null }, { path: plain, name: 'Main library' }]);
    } finally {
      await db.removeDirectory(named);
      await db.removeDirectory(plain);
    }
  });

  it('reports the same missing and outdated backlog that incremental analysis selects', async () => {
    const directory = "/coverage/Blå — O'Brien";
    const ids = ['missing', 'loudness', 'embedding-only', 'legacy', 'current', 'future', 'simulated']
      .map(name => `coverage-${name}`);
    const features = { bpm: 120, acoustic_vector: Array(8).fill(0.5), embedding_vector: [1, ...Array(1279).fill(0)] };
    try {
      await db.addDirectory(directory);
      for (const id of ids) {
        await pool.query('INSERT INTO tracks (id, title, path) VALUES ($1, $1, $2)',
          [id, Buffer.from(`${directory}/${id}.flac`).toString('base64')]);
      }
      await db.setTrackLoudness(ids[1], -12, -1);
      await db.addTrackFeatures(ids[2], { ...features, feature_version: AUDIO_FEATURE_VERSION });
      await pool.query('UPDATE track_features SET acoustic_vector_8d = NULL WHERE track_id = $1', [ids[2]]);
      await db.addTrackFeatures(ids[3], { ...features, feature_version: 1 });
      await db.addTrackFeatures(ids[4], { ...features, feature_version: AUDIO_FEATURE_VERSION });
      await db.addTrackFeatures(ids[5], { bpm: 120, acoustic_vector: features.acoustic_vector, feature_version: 3 });
      await db.addTrackFeatures(ids[6], { ...features, feature_version: AUDIO_FEATURE_VERSION, is_simulated: true });
      const stats = (await db.getLibraryDirectoryStats()).find(row => row.path === directory)!;
      expect(stats).toEqual({ path: directory, totalTracks: 7, withMetadata: 0, analyzed: 3, missingAnalysis: 3, outdatedAnalysis: 1 });
      const pending = (await db.getTracksWithoutFeatures()).filter(row => ids.includes(row.id));
      expect(pending.map(row => row.id).sort()).toEqual(ids.slice(0, 4).sort());
      expect(pending).toHaveLength(stats.missingAnalysis + stats.outdatedAnalysis);
      // Completing the backlog changes coverage and eligibility together.
      for (const track of pending) await db.addTrackFeatures(track.id, { ...features, feature_version: AUDIO_FEATURE_VERSION });
      expect((await db.getLibraryDirectoryStats()).find(row => row.path === directory))
        .toMatchObject({ analyzed: 7, missingAnalysis: 0, outdatedAnalysis: 0 });
      expect((await db.getTracksWithoutFeatures()).filter(row => ids.includes(row.id))).toEqual([]);
    } finally {
      await pool.query('DELETE FROM tracks WHERE id = ANY($1::text[])', [ids]);
      await db.removeDirectory(directory);
    }
  });

  it('stores style scores with the features and drops them when a track falls back to simulated', async () => {
    const id = `${TRACK_ID}0`;
    const scores = Array.from({ length: 400 }, (_, i) => (i % 10) / 10);
    const features = { bpm: 120, acoustic_vector: Array(8).fill(0.5), embedding_vector: [1, ...Array(1279).fill(0)], feature_version: AUDIO_FEATURE_VERSION };
    const read = async () => (await pool.query(
      'SELECT cardinality(scores) AS n, scores[2] AS second, model, windows, genre_version FROM track_style_scores WHERE track_id = $1', [id])).rows[0];
    try {
      await db.addTrackFeatures(id, { ...features, style_scores: scores, analysis_windows: '3x15s@20/50/80%' });
      expect(await read()).toMatchObject({ n: 400, model: 'genre_discogs400-discogs-effnet-1', windows: '3x15s@20/50/80%', genre_version: 1 });
      expect((await read()).second).toBeCloseTo(0.1, 5);
      // A later simulated fallback must not leave scores from the real analysis behind.
      await db.addTrackFeatures(id, { ...features, is_simulated: true, style_scores: scores });
      expect(await read()).toBeUndefined();
      // The CHECK rejects anything but 400 values, even if a caller skips validation.
      await expect(pool.query(`INSERT INTO track_style_scores (track_id, scores, model, windows, genre_version)
        VALUES ($1, $2::real[], 'm', 'w', 1)`, [id, [0.1, 0.2]])).rejects.toThrow(/check/i);
    } finally {
      await pool.query('DELETE FROM track_features WHERE track_id = $1', [id]);
      await pool.query('DELETE FROM track_style_scores WHERE track_id = $1', [id]);
    }
  });

  it.each([true, false])('Infinity reads stored vectors by version and never repeats excluded tracks (embedding=%s)', async withEmbedding => {
    const ids = [0, 1, 2].map(index => `${TRACK_ID}${index}`);
    const features = { bpm: 120, acoustic_vector: [0.7, 0.1, 0.1, 0.5, 0.1, 0.1, 0.1, 0.6], embedding_vector: withEmbedding ? [1, ...Array(1279).fill(0)] : undefined };
    try {
      await db.addTrackFeatures(ids[0], { ...features, feature_version: AUDIO_FEATURE_VERSION });
      await db.addTrackFeatures(ids[1], { ...features, feature_version: 1 });
      await db.addTrackFeatures(ids[2], { ...features, acoustic_vector: [0.71, ...features.acoustic_vector.slice(1)], feature_version: AUDIO_FEATURE_VERSION });
      const { calculateNextInfinityTrack } = await import('../../services/recommendation.service');
      const next = await calculateNextInfinityTrack([ids[0]], { discoveryLevel: 0 });
      // The old-version row is closer numerically, but has different semantics.
      expect(next?.id).toBe(ids[2]);
      await expect(calculateNextInfinityTrack([ids[0], ids[2]], { artistAmnesiaLimit: 0 }, { excludeTrackIds: [ids[1]] })).resolves.toBeUndefined();
    } finally {
      await pool.query('DELETE FROM track_features WHERE track_id = ANY($1::text[])', [ids]);
    }
  });

  // The outage itself. First page alone would have caught it, but the cursor
  // page is what the ORDER BY cast guarantees, so both are asserted.
  describe('keyset pagination (the 2026-09-02 outage)', () => {
    const cases: Array<[string, 'title' | 'name']> = [
      ['getAlbumsPage', 'title'],
      ['getArtistsPage', 'name'],
      ['getGenresPage', 'name'],
    ];

    it.each(cases)('%s returns a first page against uuid ids', async (name) => {
      const fn = (db as unknown as Record<string, (o: unknown) => Promise<unknown[]>>)[name];
      await expect(fn({ limit: 5 })).resolves.toBeInstanceOf(Array);
    });

    it.each(cases)('%s pages by cursor without repeating a row', async (name, sortKey) => {
      const fn = (db as unknown as Record<string, (o: unknown) => Promise<Array<Record<string, unknown>>>>)[name];
      const first = await fn({ limit: 1 });
      if (first.length === 0) return; // nothing seeded for this entity
      const last = first[first.length - 1];
      const second = await fn({ limit: 5, after: { sort: String(last[sortKey] ?? ''), id: String(last.id) } });
      const firstIds = new Set(first.map((r) => String(r.id)));
      expect(second.filter((r) => firstIds.has(String(r.id)))).toHaveLength(0);
    });
  });

  // The broad guard. Calls every exported read-shaped function and fails only on
  // the error class that means the statement itself is malformed.
  describe('every exported read query parses', () => {
    it('no exported read function raises a SQL-defect error', async () => {
      const READ_SHAPED = /^(get|list|search|find|count|has)[A-Z]/;
      const argsFor = (): Record<string, unknown[]> => ({
        getTrackById: [`${TRACK_ID}0`],
        getAlbumById: [seeded.albumId],
        getArtistById: [seeded.artistId],
        getArtistHeroImageSource: [seeded.artistId],
        getSoundMapPoints: [10],
        getSoundMapLabels: [1],
        getSoundMapPositions: [[`${TRACK_ID}0`]],
        getEmbeddingSample: [5],
        getAlbumArtworkImageSource: [seeded.albumId],
        getAlbumCardsByIds: [[seeded.albumId]],
        getArtistCardsByIds: [[seeded.artistId]],
        getGenreById: [seeded.genreId],
        getTracksByAlbum: [seeded.albumId, USER_ID],
        getTracksByArtist: [seeded.artistId, USER_ID],
        getAlbumsPage: [{ limit: 5 }],
        getArtistsPage: [{ limit: 5 }],
        getGenresPage: [{ limit: 5 }],
        getUserSetting: [USER_ID, 'discoveryLevel'],
        getUserTokenCutoffs: [USER_ID],
        getSystemSetting: ['turnstileEnabled'],
        searchLibrary: ['test'],
        searchLibraryRanked: ['test'],
        getUserRecentTracks: [USER_ID, 5],
        getTrackLoudnessByIds: [[`${TRACK_ID}0`]],
        getArtworkInfoForPath: ['dGVzdC90cmFjaw==0'],
        getPlaylists: [USER_ID],
        getPlaylistSummaries: [USER_ID, 'own'],
        getFirstCovers: [[USER_ID], ['none']],
        getPathsForDirectory: ['/test'],
        getPrimaryArtistName: ['Test Artist', 'Test Artist'],
        searchLibraryArtists: [USER_ID, 'test'],
        getAlbumCoOwners: [pool, ['Test Artist & Test Artist Two']],
        getCreditedArtistNames: [pool],
        getJoinedCreditDecisions: [pool],
        getTrackPathsByIds: [[`${TRACK_ID}0`]],
        getTracksForMoveMatching: [["eC5mbGFj"]],
        getLabelSummary: [USER_ID],
        resolveLabelFilter: [{ genre: 'Rock' }],
        getAlbumLabels: [USER_ID],
        listLabelReleaseRows: [USER_ID, 0, 24],
        listLabelArtistRows: [USER_ID, 0, 24],
        getLabelQueueTrackIds: [USER_ID, true, 500],
        getLabelPopularCandidates: [USER_ID, 3000],
        getLabelIdentity: [USER_ID],
        getLabelReleaseMbids: [USER_ID, 2],
        getLabelSpellings: [USER_ID],
        getAlbumLabelIdentities: ['1'],
        getReleaseLabelIdentities: [USER_ID],
        findLabelByMbid: [USER_ID, USER_ID],
        countLabelReleases: [USER_ID],
        listLabelsAwaitingMbid: [2, 90, 50],
        getLabelRelationTargets: [USER_ID],
        findLibraryArtistsNamed: ['Kygo'],
        getArtistLabelState: [USER_ID],
        getArtistCatalogueLabels: [USER_ID],
        getArtistLibraryLabelRelations: [USER_ID],
        getLabelSpellingsFor: [[USER_ID]],
        getLabelArtistRelations: [USER_ID],
        getLabelTrackIds: [USER_ID],
        getTrackLabels: [[TRACK_ID]],
        getArtistReviewPreview: ['artist-joined:none'],
        getArtistImageStates: [['Test Artist']],
        getCollabMembers: [pool, seeded.artistId],
        getMemberCollabs: [pool, seeded.artistId],
        getCollabLinkedArtistIds: [pool, seeded.artistId],
        listCollaborations: [pool],
      });

      const args = argsFor();
      const defects: string[] = [];
      const needArgs: string[] = [];
      let exercised = 0;

      for (const [name, value] of Object.entries(db as Record<string, unknown>)) {
        if (typeof value !== 'function' || !READ_SHAPED.test(name)) continue;
        if (name === 'getPoolStats' || name === 'getDatabaseStats') continue; // no SQL / very slow
        try {
          await (value as (...a: unknown[]) => Promise<unknown>)(...(args[name] ?? []));
          exercised++;
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code && SQL_DEFECT_CODES[code]) {
            defects.push(`${name}: ${SQL_DEFECT_CODES[code]} (${code}) — ${(error as Error).message}`);
          } else {
            needArgs.push(name);
          }
        }
      }

      // The defect list is the point of the test.
      expect(defects).toEqual([]);

      // Coverage is enforced rather than reported. A new exported read query
      // with arguments this sweep cannot guess fails here, which is the prompt
      // to add an entry above — otherwise the sweep quietly narrows over time
      // and stops protecting the thing it was written for.
      expect({ needArgs: needArgs.sort() }).toEqual({ needArgs: [] });
      expect(exercised).toBeGreaterThanOrEqual(90);
    });
  });
});
