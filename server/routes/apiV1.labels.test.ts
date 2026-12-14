/** @jest-environment node */
jest.mock('music-metadata', () => ({}), { virtual: true });
jest.mock('../database', () => ({
  initDB: jest.fn(async () => ({})),
  getAlbumCardsByIds: jest.fn(async (ids: string[]) => ids.map(id => ({ id, title: `Album ${id}`, artist_name: 'Someone', track_count: 10, path: 'secret' }))),
  getArtistCardsByIds: jest.fn(async (ids: string[]) => ids.map(id => ({ id, name: `Artist ${id}` }))),
  getLabelSummary: jest.fn(),
  getLabelTrackIds: jest.fn(),
  getLabelQueueTrackIds: jest.fn(),
  listLabelReleaseRows: jest.fn(),
  listLabelArtistRows: jest.fn(),
  resolveLabelFilter: jest.fn(),
  getArtistById: jest.fn(async (id: string) => (id === 'ar1' ? { id: 'ar1', name: 'Kygo' } : null)),
}));
jest.mock('../services/browse.service', () => ({
  ...jest.requireActual('../services/browse.service'),
  getLabelStyleProfile: jest.fn(async () => ({ entries: [] })),
}));
jest.mock('../services/popularTracks.service', () => ({ getLabelPopularTracks: jest.fn() }));
jest.mock('../services/labelEnrichment.service', () => ({ getLabelAbout: jest.fn() }));
jest.mock('../services/artistLabels.service', () => ({ getArtistLabels: jest.fn() }));
jest.mock('../services/labelRadio.service', () => ({
  ...jest.requireActual('../services/labelRadio.service'),
  labelRadioGate: jest.fn(),
  labelRadioTrackIds: jest.fn(),
}));
jest.mock('../services/apiV1Dto.service', () => ({
  ...jest.requireActual('../services/apiV1Dto.service'),
  getApiV1TracksByIds: jest.fn(),
}));
import type { Request, Response } from 'express';
import router from './apiV1.routes';
import { getLabelQueueTrackIds, getLabelSummary, getLabelTrackIds, listLabelArtistRows, listLabelReleaseRows, resolveLabelFilter } from '../database';
import { labelRadioGate, labelRadioTrackIds } from '../services/labelRadio.service';
import { getLabelPopularTracks } from '../services/popularTracks.service';
import { getLabelAbout } from '../services/labelEnrichment.service';
import { getArtistLabels } from '../services/artistLabels.service';
import { getApiV1TracksByIds, mapTrackV1 } from '../services/apiV1Dto.service';
import { RateLimitError } from '../services/metadata/errors';
import {
  labelArtistSchema, labelDetailSchema, labelRadioSchema, labelPopularTracksSchema, labelReleaseSchema, labelAboutSchema, artistLabelsSchema, trackSchema,
} from '../../shared/api/v1';

async function call(method: 'get' | 'post', path: string, query: Record<string, string> = {}, id = 'l1') {
  const layer = router.stack.find((l) => l.route?.path === path && l.route.stack.some((h) => h.method === method))!;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), set: jest.fn().mockReturnThis(), setHeader: jest.fn() };
  await layer.route!.stack[0].handle({ params: { id }, query, apiV1: { userId: 'listener' }, requestId: 'r1' } as unknown as Request, res as unknown as Response, jest.fn());
  return res;
}
const get = (path: string, query: Record<string, string> = {}, id = 'l1') => call('get', path, query, id);
const post = (path: string, query: Record<string, string> = {}, id = 'l1') => call('post', path, query, id);
const body = (res: { json: jest.Mock }) => res.json.mock.calls[0][0];

const LABEL = { id: 'l1', name: 'Liquicity', tracks: 297, releases: 22, artists: 40, artworkId: 'h1' };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getLabelSummary).mockImplementation(async (id: string) => (id === 'l1' ? LABEL : null));
  jest.mocked(labelRadioGate).mockResolvedValue({ available: true, analysed: 297, spread: 0.15 });
  jest.mocked(resolveLabelFilter).mockImplementation(async (filter) => (
    filter.styleId === 58 ? { genre: 'Electronic', styleId: 58, style: 'Drum n Bass' }
      : filter.genre === 'Electronic' ? { genre: 'Electronic', styleId: null, style: null } : null));
  jest.mocked(getApiV1TracksByIds).mockImplementation(async (_u, ids) => ids.map((id) => mapTrackV1({ id, title: `Track ${id}`, path: 'secret' })) as never);
});

describe('label routes', () => {
  it('GET /labels/:id answers with the label and its counts', async () => {
    const res = await get('/labels/:id');
    expect(body(res).data).toEqual({
      label: { id: 'l1', name: 'Liquicity' }, trackCount: 297, releaseCount: 22, artistCount: 40, artworkId: 'h1',
      filter: null, radioAvailable: true,
    });
    expect(labelDetailSchema.safeParse(body(res).data).success).toBe(true);
  });

  it('narrows to a genre or style from Genre Browse (a style wins), and 400s one that does not exist', async () => {
    const styled = await get('/labels/:id', { genre: 'Rock', style: '58' });
    expect(getLabelSummary).toHaveBeenLastCalledWith('l1', { styleId: 58 });
    expect(labelRadioGate).toHaveBeenLastCalledWith('l1', { styleId: 58 });
    expect(body(styled).data.filter).toEqual({ genre: 'Electronic', styleId: 58, style: 'Drum n Bass' });
    expect(labelDetailSchema.safeParse(body(styled).data).success).toBe(true);

    jest.mocked(listLabelReleaseRows).mockResolvedValue({ rows: [], hasMore: false });
    jest.mocked(getLabelQueueTrackIds).mockResolvedValue([]);
    await get('/labels/:id/releases', { genre: 'Electronic', limit: '2' });
    expect(listLabelReleaseRows).toHaveBeenLastCalledWith('l1', 0, 2, { genre: 'Electronic' });
    await get('/labels/:id/play', { style: '58', shuffle: 'true' });
    expect(getLabelQueueTrackIds).toHaveBeenLastCalledWith('l1', true, 500, { styleId: 58 });

    for (const query of [{ genre: 'Nonsense' }, { style: '9999' }, { style: 'abc' }, { genre: '' }] as Array<Record<string, string>>) {
      const res = await get('/labels/:id', query);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(body(res).error.code).toBe('INVALID_LABEL_FILTER');
    }
  });

  it('says radioAvailable false when the gate fails, and the radio route then answers 409', async () => {
    jest.mocked(labelRadioGate).mockResolvedValue({ available: false, analysed: 1939, spread: 0.346 });
    expect(body(await get('/labels/:id')).data.radioAvailable).toBe(false);
    const res = await post('/labels/:id/radio');
    expect(res.status).toHaveBeenCalledWith(409);
    expect(body(res).error.code).toBe('LABEL_RADIO_UNAVAILABLE');
    expect(labelRadioTrackIds).not.toHaveBeenCalled();
  });

  it('plays Label Radio as full tracks, titled after the label and any filter', async () => {
    jest.mocked(labelRadioTrackIds).mockResolvedValue(['t1', 't7']);
    const res = body(await post('/labels/:id/radio'));
    expect(res.data.title).toBe('Liquicity Radio');
    expect(res.data.tracks.map((t: any) => t.id)).toEqual(['t1', 't7']);
    expect(labelRadioSchema.safeParse(res.data).success).toBe(true);
    expect(labelRadioTrackIds).toHaveBeenLastCalledWith('listener', 'l1', 'Liquicity', null);

    const styled = body(await post('/labels/:id/radio', { style: '58' }));
    expect(styled.data.title).toBe('Liquicity · Drum n Bass Radio');
    expect(labelRadioTrackIds).toHaveBeenLastCalledWith('listener', 'l1', 'Liquicity', { styleId: 58 });

    const missing = await post('/labels/:id/radio', {}, 'nope');
    expect(missing.status).toHaveBeenCalledWith(404);
  });

  it('404s an unknown label on every route', async () => {
    for (const path of ['/labels/:id', '/labels/:id/releases', '/labels/:id/artists', '/labels/:id/tracks', '/labels/:id/play', '/labels/:id/popular', '/labels/:id/styles', '/labels/:id/about']) {
      const res = await get(path, {}, 'nope');
      expect(res.status).toHaveBeenCalledWith(404);
      expect(body(res).error.code).toBe('LABEL_NOT_FOUND');
    }
  });

  it('pages releases with an offset cursor, as Browse does', async () => {
    jest.mocked(listLabelReleaseRows).mockResolvedValue({ rows: [{ albumId: 'a2', tracks: 3 }, { albumId: 'a1', tracks: 10 }], hasMore: true });
    const first = await get('/labels/:id/releases', { limit: '2' });
    expect(listLabelReleaseRows).toHaveBeenCalledWith('l1', 0, 2, null);
    const page = body(first);
    expect(page.data.map((r: any) => [r.album.id, r.trackCount])).toEqual([['a2', 3], ['a1', 10]]);
    for (const row of page.data) expect(labelReleaseSchema.safeParse(row).success).toBe(true);
    expect(JSON.stringify(page)).not.toContain('secret');

    await get('/labels/:id/releases', { cursor: page.page.nextCursor });
    expect(listLabelReleaseRows).toHaveBeenLastCalledWith('l1', 2, 24, null);
    expect((await get('/labels/:id/releases', { cursor: 'junk' })).status).toHaveBeenCalledWith(400);
  });

  it('lists the artists with their release counts', async () => {
    jest.mocked(listLabelArtistRows).mockResolvedValue({ rows: [{ artistId: 'ar1', releases: 5, tracks: 12 }], hasMore: false });
    const res = body(await get('/labels/:id/artists'));
    expect(res.data).toEqual([expect.objectContaining({ releaseCount: 5, trackCount: 12 })]);
    expect(labelArtistSchema.safeParse(res.data[0]).success).toBe(true);
    expect(res.page.nextCursor).toBeNull();
  });

  it('pages tracks in catalogue order', async () => {
    jest.mocked(getLabelTrackIds).mockResolvedValue(['t1', 't2', 't3']);
    const res = body(await get('/labels/:id/tracks', { limit: '2' }));
    expect(res.data.map((t: any) => t.id)).toEqual(['t1', 't2']);
    expect(res.page.nextCursor).not.toBeNull();
    expect(trackSchema.safeParse(res.data[0]).success).toBe(true);
  });

  it('queues the catalogue, or a shuffled sample of it, at most 500', async () => {
    jest.mocked(getLabelQueueTrackIds).mockResolvedValue(['t2', 't1']);
    expect(body(await get('/labels/:id/play')).data.map((t: any) => t.id)).toEqual(['t2', 't1']);
    expect(getLabelQueueTrackIds).toHaveBeenLastCalledWith('l1', false, 500, null);
    await get('/labels/:id/play', { shuffle: 'true' });
    expect(getLabelQueueTrackIds).toHaveBeenLastCalledWith('l1', true, 500, null);
  });

  it('answers popular tracks with full tracks, and 503 when ListenBrainz is not answering', async () => {
    jest.mocked(getLabelPopularTracks).mockResolvedValue({ source: 'listenbrainz', tracks: [{ trackId: 't9', listens: 1200, listeners: 80 }] });
    const res = body(await get('/labels/:id/popular'));
    expect(res.data.tracks[0]).toMatchObject({ track: { id: 't9' }, listens: 1200, listeners: 80 });
    expect(labelPopularTracksSchema.safeParse(res.data).success).toBe(true);

    jest.mocked(getLabelPopularTracks).mockRejectedValue(new RateLimitError('listenbrainz'));
    const failed = await get('/labels/:id/popular');
    expect(failed.status).toHaveBeenCalledWith(503);
    expect(body(failed).error.code).toBe('POPULAR_TRACKS_UNAVAILABLE');
  });

  it('answers what the providers say about the label', async () => {
    const about = {
      movedTo: null, musicBrainzId: '4fcdf709-d710-4524-ae76-0d1c19c77d42',
      logo: { url: 'https://assets.fanart.tv/x.png', monochrome: true, width: 400, height: 270, provider: 'fanarttv' as const },
      type: 'Original Production', area: 'United Kingdom', founded: '2000-04-01', dissolved: null, labelCode: null,
      description: { text: 'A label.', source: 'wikipedia' as const, url: 'https://en.wikipedia.org/wiki/Anjunabeats' },
      links: [{ url: 'https://anjunabeats.com/', type: 'official site' }],
      partOf: [{ name: 'Involved Group', labelId: null }], formerly: [], renamedTo: [],
      imprints: [{ name: 'Anjunadeep', labelId: 'l2' }], founders: [{ name: 'Above & Beyond', artistId: 'ar1' }],
      signedArtists: [{ name: 'Above & Beyond', artistId: 'ar1', from: '2000', to: null }],
    };
    jest.mocked(getLabelAbout).mockResolvedValue(about);
    const res = body(await get('/labels/:id/about'));
    expect(res.data).toEqual(about);
    expect(labelAboutSchema.safeParse(res.data).success).toBe(true);
    expect(getLabelAbout).toHaveBeenLastCalledWith('l1');
  });

  it("answers an artist's labels, and 404s an unknown artist", async () => {
    const labels = { labels: [{ labelId: 'l1', name: 'Liquicity', releases: 3, relations: [{ kind: 'founder' as const, from: null, to: null }], names: ['Liquicity', 'Liquicity Records'] }] };
    jest.mocked(getArtistLabels).mockResolvedValue(labels);
    const res = body(await get('/artists/:id/labels', {}, 'ar1'));
    expect(res.data).toEqual(labels);
    expect(artistLabelsSchema.safeParse(res.data).success).toBe(true);
    expect(getArtistLabels).toHaveBeenLastCalledWith('ar1');

    const missing = await get('/artists/:id/labels', {}, 'nope');
    expect(missing.status).toHaveBeenCalledWith(404);
    expect(body(missing).error.code).toBe('ARTIST_NOT_FOUND');
  });
});
