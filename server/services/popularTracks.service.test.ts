/** @jest-environment node */
let libraryRows: Array<{ title: string; mb_recording_id: string | null }> = [];
let cacheRows: Array<{ recording_mbid: string; listens: string | null; listeners: number | null; fresh: boolean }> = [];
const inserts: unknown[][] = [];
const query = jest.fn(async (sql: string, params: unknown[]) => {
  if (sql.includes('FROM tracks t')) return { rows: libraryRows };
  if (sql.includes('FROM recording_popularity')) return { rows: cacheRows.filter((r) => (params[0] as string[]).includes(r.recording_mbid)) };
  if (sql.includes('INSERT INTO recording_popularity')) { inserts.push(params); return { rows: [] }; }
  throw new Error(`unexpected query ${sql}`);
});

jest.mock('../database', () => ({ initDB: jest.fn(async () => ({ query })) }));
jest.mock('../database/labels', () => ({ getLabelPopularCandidates: jest.fn() }));
jest.mock('./metadata', () => ({ getArtistTopTracks: jest.fn() }));
jest.mock('./metadata/providerPriority', () => ({ getMetadataProviderPriority: jest.fn() }));
jest.mock('./lastfmPlan.service', () => ({ lastFmProFeaturesAvailable: jest.fn() }));
jest.mock('./metadata/providers/listenbrainz', () => ({ lbRecordingPopularity: jest.fn(), LB_POPULARITY_BATCH: 1000 }));

import { getLabelPopularTracks, getPopularTracks } from './popularTracks.service';
import { getLabelPopularCandidates } from '../database/labels';
import { getArtistTopTracks } from './metadata';
import { getMetadataProviderPriority } from './metadata/providerPriority';
import { lastFmProFeaturesAvailable } from './lastfmPlan.service';
import { lbRecordingPopularity } from './metadata/providers/listenbrainz';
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
  const candidate = (trackId: string, title: string, artistId: string, n: number | null) =>
    ({ trackId, title, artistId, recordingMbid: n === null ? null : REC(n) });

  it('ranks the label\'s songs by ListenBrainz listens, one version of each, the preferred one kept', async () => {
    jest.mocked(getLabelPopularCandidates).mockResolvedValue([
      candidate('album-version', 'Afterglow', 'a1', 1),
      candidate('comp-version', 'Afterglow', 'a1', 1),
      candidate('other', 'Afterglow', 'a2', 2),
      candidate('quiet', 'Rain', 'a1', 3),
      candidate('untagged', 'Demo', 'a1', null),
    ]);
    counts([[1, 5000, 300], [2, 900, 40], [3, null, null]]);
    const result = await getLabelPopularTracks('label', { limit: 10 });
    // Same title by another artist is another song; a song without listens is left out.
    expect(result).toEqual({ source: 'listenbrainz', tracks: [
      { trackId: 'album-version', listens: 5000, listeners: 300 },
      { trackId: 'other', listens: 900, listeners: 40 },
    ] });
    expect(getArtistTopTracks).not.toHaveBeenCalled();
  });

  it('asks ListenBrainz in batches of 1,000, three at most', async () => {
    jest.mocked(getLabelPopularCandidates).mockResolvedValue(
      Array.from({ length: 3500 }, (_, i) => candidate(`t${i}`, `Song ${i}`, 'a1', i + 1)));
    jest.mocked(lbRecordingPopularity).mockResolvedValue([]);
    await getLabelPopularTracks('label');
    expect(jest.mocked(lbRecordingPopularity).mock.calls.map(([batch]) => batch.length)).toEqual([1000, 1000, 1000]);
  });

  it('never asks Last.fm: with only Last.fm on the list there is nothing to show', async () => {
    order(['lastfm']);
    expect(await getLabelPopularTracks('label')).toEqual({ source: null, tracks: [] });
    expect(getLabelPopularCandidates).not.toHaveBeenCalled();
    expect(getArtistTopTracks).not.toHaveBeenCalled();
  });
});
