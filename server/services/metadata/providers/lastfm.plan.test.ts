/** @jest-environment node */
jest.mock('../../lastfmPlan.service', () => ({ noteLastFmProRequired: jest.fn(async () => {}) }));
jest.mock('../rateLimiter', () => ({
  lastFmThrottle: { run: (fn: () => Promise<unknown>) => fn() },
  fetchWithRetry: (url: string, options?: RequestInit) => fetch(url, options),
}));

import { lastFmArtistTopTracks, lastFmArtistInfo, lastFmPlanProbe } from './lastfm';
import { LastFmProRequiredError, ProviderError, RateLimitError } from '../errors';
import { noteLastFmProRequired } from '../../lastfmPlan.service';

const reply = (status: number, body: unknown) => jest.spyOn(globalThis, 'fetch')
  .mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const PRO_REQUIRED = { error: 33, message: 'Pro Required - The owner of this API key must have an active Pro subscription to call this method' };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('Last.fm "Pro Required" (error 33, sent with HTTP 403)', () => {
  it('throws LastFmProRequiredError and marks the key free', async () => {
    reply(403, PRO_REQUIRED);
    await expect(lastFmArtistTopTracks('Radiohead', 'key-1')).rejects.toBeInstanceOf(LastFmProRequiredError);
    expect(noteLastFmProRequired).toHaveBeenCalledWith('key-1');
  });

  it('is a ProviderError, so callers that handle provider failures carry on', async () => {
    reply(403, PRO_REQUIRED);
    await expect(lastFmArtistInfo('Radiohead', 'key-1')).rejects.toBeInstanceOf(ProviderError);
  });

  it('keeps other answers as before: not found, rate limit, server error', async () => {
    reply(200, { error: 6, message: 'The artist you supplied could not be found' });
    await expect(lastFmArtistTopTracks('Nobody', 'key-1')).resolves.toEqual([]);
    reply(200, { error: 29, message: 'Rate limit exceeded' });
    await expect(lastFmArtistTopTracks('Radiohead', 'key-1')).rejects.toBeInstanceOf(RateLimitError);
    reply(503, {});
    await expect(lastFmArtistTopTracks('Radiohead', 'key-1')).rejects.toMatchObject({ message: 'HTTP 503' });
    expect(noteLastFmProRequired).not.toHaveBeenCalled();
  });

  it('returns the top tracks on Pro', async () => {
    reply(200, { toptracks: { track: [{ name: 'Creep', playcount: '64485198' }] } });
    await expect(lastFmArtistTopTracks('Radiohead', 'key-1')).resolves.toEqual([{ name: 'Creep', playcount: '64485198' }]);
  });
});

describe('lastFmPlanProbe', () => {
  it.each([
    ['pro', 200, { artists: { artist: [{ name: 'Taylor Swift' }] } }],
    ['free', 403, PRO_REQUIRED],
    ['invalid', 403, { error: 10, message: 'Invalid API key - You must be granted a valid key by last.fm' }],
    ['invalid', 403, { error: 26, message: 'Suspended API key' }],
    ['unknown', 503, {}],
  ])('answers %s', async (plan, status, body) => {
    reply(status, body);
    await expect(lastFmPlanProbe('key-1')).resolves.toBe(plan);
  });

  it('answers unknown when Last.fm cannot be reached', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(lastFmPlanProbe('key-1')).resolves.toBe('unknown');
  });
});
