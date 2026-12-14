/** @jest-environment node */
let libraryRows: Array<{ title: string; mb_recording_id: string | null }> = [];
let cacheRows: Array<{ recording_mbid: string; listens: string | null; listeners: number | null; fresh: boolean }> = [];
let artistRows: Array<{ artist_mbid: string; listeners: number | null; fresh: boolean }> = [];
const inserts: unknown[][] = [];
const query = jest.fn(async (sql: string, params: unknown[]) => {
  if (sql.includes('FROM tracks t')) return { rows: libraryRows };
  if (sql.includes('FROM recording_popularity')) return { rows: cacheRows.filter((r) => (params[0] as string[]).includes(r.recording_mbid)) };
  if (sql.includes('INSERT INTO recording_popularity')) { inserts.push(params); return { rows: [] }; }
  if (sql.includes('FROM artist_popularity')) return { rows: artistRows.filter((r) => (params[0] as string[]).includes(r.artist_mbid)) };
  if (sql.includes('INSERT INTO artist_popularity')) { inserts.push(params); return { rows: [] }; }
  throw new Error(`unexpected query ${sql}`);
});

jest.mock('../database', () => ({ initDB: jest.fn(async () => ({ query })) }));
jest.mock('../database/labels', () => ({ getLabelPopularCandidates: jest.fn() }));
jest.mock('./metadata', () => ({ getArtistTopTracks: jest.fn() }));
jest.mock('./metadata/providerPriority', () => ({ getMetadataProviderPriority: jest.fn() }));
jest.mock('./lastfmPlan.service', () => ({ lastFmProFeaturesAvailable: jest.fn() }));
jest.mock('./metadata/providers/listenbrainz', () => ({ lbRecordingPopularity: jest.fn(), lbArtistPopularity: jest.fn(async () => []), LB_POPULARITY_BATCH: 1000 }));

import { getLabelPopularTracks, getPopularTracks } from './popularTracks.service';
import { getLabelPopularCandidates } from '../database/labels';
import { getArtistTopTracks } from './metadata';
import { getMetadataProviderPriority } from './metadata/providerPriority';
import { lastFmProFeaturesAvailable } from './lastfmPlan.service';
import { lbArtistPopularity, lbRecordingPopularity } from './metadata/providers/listenbrainz';
import { DEFAULT_METADATA_PROVIDER_PRIORITY } from '../../shared/metadataProviders';
import { RateLimitError } from './metadata/errors';

const REC = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const order = (popularTracks: Array<'lastfm' | 'listenbrainz'>) =>
  jest.mocked(getMetadataProviderPriority).mockResolvedValue({ ...DEFAULT_METADATA_PROVIDER_PRIORITY, popularTracks });
const counts = (rows: Array<[number, number | null, number | null]>) =>
  jest.mocked(lbRecordingPopularity).mockResolvedValue(rows.map(([n, listens, listeners]) => ({ recordingMbid: REC(n), listens, listeners })));

beforeEach(() => {
  jest.clearAllMocks();
  inserts.length = 0;
  cacheRows = [];
  artistRows = [];
  jest.mocked(lbArtistPopularity).mockResolvedValue([]);
  libraryRows = [
    { title: 'Karma Police', mb_recording_id: REC(1) },
    { title: 'Creep', mb_recording_id: REC(2) },
    { title: 'Creep (Remastered)', mb_recording_id: REC(3) },
    { title: 'Nude', mb_recording_id: REC(4) },
    { title: 'Untagged Demo', mb_recording_id: null },
  ];
  order(['lastfm', 'listenbrainz']);
  jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(true);
  jest.mocked(getArtistTopTracks).mockResolvedValue([]);
});

describe('popular tracks', () => {
  it('takes Last.fm first while its key has Pro and one of its songs is in the library', async () => {
    jest.mocked(getArtistTopTracks).mockResolvedValue([{ name: 'Creep', playcount: '64485198' }]);
    const result = await getPopularTracks('Radiohead', { limit: 10 });
    expect(result).toEqual({ source: 'lastfm', tracks: [{ name: 'Creep', playcount: '64485198' }] });
    expect(lbRecordingPopularity).not.toHaveBeenCalled();
  });

  it('goes to ListenBrainz when Last.fm is on Free, without asking Last.fm', async () => {
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    counts([[1, 3932905, 287007], [2, 2829991, 226709], [3, 87, 5], [4, null, null]]);
    const result = await getPopularTracks('Radiohead', { limit: 10 });
    expect(getArtistTopTracks).not.toHaveBeenCalled();
    expect(result.source).toBe('listenbrainz');
    // One entry per song (the recording with the most listens); songs without listens left out.
    expect(result.tracks).toEqual([
      { name: 'Karma Police', playcount: '3932905', listeners: '287007', mbid: REC(1) },
      { name: 'Creep', playcount: '2829991', listeners: '226709', mbid: REC(2) },
    ]);
  });

  it('goes to ListenBrainz when none of Last.fm’s songs is in the library', async () => {
    jest.mocked(getArtistTopTracks).mockResolvedValue([{ name: 'Fake Plastic Trees', playcount: '1' }]);
    counts([[1, 10, 2]]);
    expect((await getPopularTracks('Radiohead')).source).toBe('listenbrainz');
  });

  it('follows the admin’s order', async () => {
    order(['listenbrainz', 'lastfm']);
    counts([[1, 10, 2]]);
    jest.mocked(getArtistTopTracks).mockResolvedValue([{ name: 'Creep' }]);
    expect((await getPopularTracks('Radiohead')).source).toBe('listenbrainz');
    expect(getArtistTopTracks).not.toHaveBeenCalled();
  });

  it('asks ListenBrainz only for recordings not stored in the last 30 days, and stores the answers', async () => {
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    cacheRows = [
      { recording_mbid: REC(1), listens: '500', listeners: 50, fresh: true },
      { recording_mbid: REC(2), listens: '400', listeners: 40, fresh: false },
    ];
    counts([[2, 450, 45], [3, 20, 2]]);
    const result = await getPopularTracks('Radiohead');
    expect(lbRecordingPopularity).toHaveBeenCalledWith([REC(3), REC(4), REC(2)]);
    expect(inserts).toHaveLength(1);
    // Asked but unknown to ListenBrainz: stored as no listens, so it is not asked again for 30 days.
    expect(inserts[0]).toEqual([[REC(3), REC(4), REC(2)], [20, null, 450], [2, null, 45]]);
    expect(result.tracks.map((t) => [t.name, t.playcount])).toEqual([['Karma Police', '500'], ['Creep', '450']]);
  });

  it('makes no request when every recording is stored and fresh', async () => {
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    cacheRows = [1, 2, 3, 4].map((n) => ({ recording_mbid: REC(n), listens: String(n), listeners: 1, fresh: true }));
    await getPopularTracks('Radiohead');
    expect(lbRecordingPopularity).not.toHaveBeenCalled();
  });

  it('keeps stored counts when ListenBrainz fails', async () => {
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    cacheRows = [{ recording_mbid: REC(1), listens: '500', listeners: 50, fresh: false }];
    jest.mocked(lbRecordingPopularity).mockRejectedValue(new RateLimitError('listenbrainz'));
    expect((await getPopularTracks('Radiohead')).tracks.map((t) => t.name)).toEqual(['Karma Police']);
  });

  it('reports the failure when no provider could answer', async () => {
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    jest.mocked(lbRecordingPopularity).mockRejectedValue(new RateLimitError('listenbrainz'));
    await expect(getPopularTracks('Radiohead')).rejects.toBeInstanceOf(RateLimitError);
  });

  it('answers nothing when no provider has the artist', async () => {
    counts([]);
    expect(await getPopularTracks('Radiohead')).toEqual({ source: null, tracks: [] });
  });

  it('answers nothing with an empty list', async () => {
    order([]);
    expect(await getPopularTracks('Radiohead')).toEqual({ source: null, tracks: [] });
    expect(query).not.toHaveBeenCalled();
  });

  it('looks the artist up by id when given one, else by name; a bad id counts as none', async () => {
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    counts([]);
    await getPopularTracks('Radiohead', { artistId: 'a74b1b7f-71a5-4011-9441-d0b5e4122711' });
    expect(query.mock.calls[0][1]).toEqual(['a74b1b7f-71a5-4011-9441-d0b5e4122711', 'Radiohead', '%Radiohead%']);
    query.mockClear();
    await getPopularTracks('100%_Pure', { artistId: "1; DROP TABLE" });
    expect(query.mock.calls[0][1]).toEqual([null, '100%_Pure', '%100\\%\\_Pure%']);
  });
});

describe('popular tracks on a label page', () => {
  const ARTIST = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const candidate = (trackId: string, title: string, artistId: string, n: number | null, extra: Partial<{ artistName: string; artistListeners: number }> = {}) => ({
    trackId, title, artistId, recordingMbid: n === null ? null : REC(n),
    artistName: extra.artistName ?? `Artist ${artistId}`, artistMbid: ARTIST(Number(artistId.slice(1))), artistListeners: extra.artistListeners ?? null,
  });

  beforeEach(() => order(['listenbrainz']));

  it('ranks by the share of each artist\'s listeners, weighted by the artist\'s size: a smaller artist\'s hit stands out', async () => {
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([
      candidate('big-album', 'Afterglow', 'a1', 1),
      candidate('big-comp', 'Afterglow', 'a1', 1),
      candidate('small-hit', 'Rain', 'a2', 2),
      candidate('silent', 'Demo', 'a1', null),
    ]);
    counts([[1, 50_000, 5_000], [2, 9_000, 1_500]]);
    // 5,000 of the big artist's 100,000 listeners; 1,500 of the small one's 2,000.
    jest.mocked(lbArtistPopularity).mockResolvedValue([
      { artistMbid: ARTIST(1), listens: 9_000_000, listeners: 100_000 },
      { artistMbid: ARTIST(2), listens: 40_000, listeners: 2_000 },
    ]);
    const result = await getLabelPopularTracks('label', { limit: 10 });
    expect(result).toEqual({ source: 'listenbrainz', tracks: [
      { trackId: 'small-hit', listens: 9_000, listeners: 1_500 },
      // One version of each song: the preferred one.
      { trackId: 'big-album', listens: 50_000, listeners: 5_000 },
    ] });
    expect(lbArtistPopularity).toHaveBeenCalledWith([ARTIST(1), ARTIST(2)]);
    expect(getArtistTopTracks).not.toHaveBeenCalled();
  });

  it('puts songs with too few listeners to tell after the rest, and an artist\'s audience counts at least a floor', async () => {
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([
      candidate('tiny', 'Only Song', 'a3', 3),
      candidate('steady', 'Known', 'a1', 1),
    ]);
    // 6 listeners would be all of a 6-listener artist: too few to say.
    counts([[3, 20, 6], [1, 4_000, 300]]);
    jest.mocked(lbArtistPopularity).mockResolvedValue([
      { artistMbid: ARTIST(3), listens: 20, listeners: 6 },
      { artistMbid: ARTIST(1), listens: 2_000_000, listeners: 90_000 },
    ]);
    const result = await getLabelPopularTracks('label');
    expect(result.tracks.map((t) => t.trackId)).toEqual(['steady', 'tiny']);
  });

  it('keeps to three songs per artist while other artists have songs, and fills up when they don\'t', async () => {
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([
      ...[1, 2, 3, 4, 5].map((n) => candidate(`big${n}`, `Big ${n}`, 'a1', n)),
      candidate('other', 'Other', 'a2', 6),
    ]);
    counts([[1, 900, 900], [2, 800, 800], [3, 700, 700], [4, 600, 600], [5, 500, 500], [6, 10, 10]]);
    jest.mocked(lbArtistPopularity).mockResolvedValue([{ artistMbid: ARTIST(1), listens: 0, listeners: 1_000 }, { artistMbid: ARTIST(2), listens: 0, listeners: 1_000 }]);
    expect((await getLabelPopularTracks('label', { limit: 4 })).tracks.map((t) => t.trackId)).toEqual(['big1', 'big2', 'big3', 'other']);
    expect((await getLabelPopularTracks('label', { limit: 10 })).tracks.map((t) => t.trackId)).toEqual(['big1', 'big2', 'big3', 'big4', 'big5', 'other']);
    // Each artist's fourth song comes before anyone's fifth.
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([
      ...[1, 2, 3, 4, 5].map((n) => candidate(`big${n}`, `Big ${n}`, 'a1', n)),
      ...[6, 7, 8, 9].map((n) => candidate(`two${n}`, `Two ${n}`, 'a2', n)),
    ]);
    counts([[1, 900, 900], [2, 800, 800], [3, 700, 700], [4, 600, 600], [5, 500, 500], [6, 90, 90], [7, 80, 80], [8, 70, 70], [9, 60, 60]]);
    expect((await getLabelPopularTracks('label', { limit: 8 })).tracks.map((t) => t.trackId))
      .toEqual(['big1', 'big2', 'big3', 'big4', 'two6', 'two7', 'two8', 'two9']);
  });

  it('asks ListenBrainz in batches of 1,000, three at most', async () => {
    jest.mocked(getLabelPopularCandidates).mockResolvedValue(
      Array.from({ length: 3500 }, (_, i) => candidate(`t${i}`, `Song ${i}`, 'a1', i + 1)));
    jest.mocked(lbRecordingPopularity).mockResolvedValue([]);
    await getLabelPopularTracks('label');
    expect(jest.mocked(lbRecordingPopularity).mock.calls.map(([batch]) => batch.length)).toEqual([1000, 1000, 1000]);
  });

  it('follows the admin\'s order: Last.fm first, asked per artist, counts kept 30 days', async () => {
    order(['lastfm', 'listenbrainz']);
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([
      candidate('maduk', 'Ghost Assassin', 'a1', 1, { artistName: 'Maduk', artistListeners: 80_000 }),
      candidate('maduk-2', 'Transformations', 'a1', 2, { artistName: 'Maduk', artistListeners: 80_000 }),
      candidate('small', 'Everything (Remastered)', 'a2', 3, { artistName: 'Small Act', artistListeners: 6_000 }),
    ]);
    jest.mocked(getArtistTopTracks).mockImplementation(async (name: string) => name === 'Maduk'
      ? [{ name: 'Ghost Assassin', playcount: '300000', listeners: '20000' }, { name: 'Transformations', playcount: '90000', listeners: '9000' }]
      : [{ name: 'Everything', playcount: '50000', listeners: '5000' }]);
    const result = await getLabelPopularTracks('label');
    expect(result).toEqual({ source: 'lastfm', tracks: [
      { trackId: 'small', listens: 50_000, listeners: 5_000 },
      { trackId: 'maduk', listens: 300_000, listeners: 20_000 },
      { trackId: 'maduk-2', listens: 90_000, listeners: 9_000 },
    ] });
    expect(jest.mocked(getArtistTopTracks).mock.calls).toEqual([
      ['Maduk', 50, { maxAgeMs: 30 * 24 * 3_600_000 }],
      ['Small Act', 50, { maxAgeMs: 30 * 24 * 3_600_000 }],
    ]);
    expect(lbRecordingPopularity).not.toHaveBeenCalled();
  });

  it('asks Last.fm about the 30 artists with the most tracks on the label', async () => {
    order(['lastfm']);
    jest.mocked(getLabelPopularCandidates).mockResolvedValue(
      Array.from({ length: 40 }, (_, i) => Array.from({ length: 40 - i }, (_, k) => candidate(`t${i}-${k}`, `Song ${k}`, `a${i + 1}`, null))).flat());
    await getLabelPopularTracks('label');
    expect(getArtistTopTracks).toHaveBeenCalledTimes(30);
    expect(jest.mocked(getArtistTopTracks).mock.calls[0][0]).toBe('Artist a1');
  });

  it('goes on to ListenBrainz when Last.fm is on Free or has none of the songs', async () => {
    order(['lastfm', 'listenbrainz']);
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([candidate('one', 'Afterglow', 'a1', 1)]);
    counts([[1, 500, 40]]);
    expect((await getLabelPopularTracks('label')).source).toBe('listenbrainz');
    jest.mocked(lastFmProFeaturesAvailable).mockResolvedValue(false);
    jest.mocked(getArtistTopTracks).mockClear();
    expect((await getLabelPopularTracks('label')).source).toBe('listenbrainz');
    expect(getArtistTopTracks).not.toHaveBeenCalled();
  });

  it('reports a failure only when every provider failed', async () => {
    order(['lastfm', 'listenbrainz']);
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([candidate('one', 'Afterglow', 'a1', 1)]);
    jest.mocked(getArtistTopTracks).mockRejectedValue(new RateLimitError('lastfm', 60));
    counts([[1, 500, 40]]);
    expect((await getLabelPopularTracks('label')).source).toBe('listenbrainz');
    jest.mocked(lbRecordingPopularity).mockRejectedValue(new RateLimitError('listenbrainz', 60));
    await expect(getLabelPopularTracks('label')).rejects.toBeInstanceOf(RateLimitError);
  });
});
