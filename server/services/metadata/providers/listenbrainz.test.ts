/** @jest-environment node */
jest.mock('../rateLimiter', () => ({
  listenBrainzThrottle: { run: (fn: () => Promise<unknown>) => fn() },
  fetchWithRetry: (url: string, options?: RequestInit) => fetch(url, options),
}));

import { lbRecordingPopularity } from './listenbrainz';
import { ProviderError, RateLimitError } from '../errors';

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => jest.spyOn(globalThis, 'fetch')
  .mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } }));
const MBID = '9E2AD5BC-C6F9-40D2-A36F-3122EE2072A3';

afterEach(() => jest.restoreAllMocks());

describe('lbRecordingPopularity', () => {
  it('posts the recordings and reads the counts, unknown ones as null', async () => {
    const fetchMock = reply(200, [
      { recording_mbid: MBID.toLowerCase(), total_listen_count: 3932905, total_user_count: 287007 },
      { recording_mbid: '012e70cd-4ef6-37bf-8ebf-02d318fe5151', total_listen_count: null, total_user_count: null },
    ]);
    const rows = await lbRecordingPopularity([MBID, '012e70cd-4ef6-37bf-8ebf-02d318fe5151']);
    expect(rows).toEqual([
      { recordingMbid: MBID.toLowerCase(), listens: 3932905, listeners: 287007 },
      { recordingMbid: '012e70cd-4ef6-37bf-8ebf-02d318fe5151', listens: null, listeners: null },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.listenbrainz.org/1/popularity/recording');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ recording_mbids: [MBID, '012e70cd-4ef6-37bf-8ebf-02d318fe5151'] });
  });

  it('asks nothing for no recordings and refuses more than ListenBrainz takes', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(lbRecordingPopularity([])).resolves.toEqual([]);
    await expect(lbRecordingPopularity(Array(1001).fill(MBID))).rejects.toThrow('At most 1000');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws RateLimitError on 429 and ProviderError on other failures', async () => {
    reply(429, {}, { 'X-RateLimit-Reset-In': '8' });
    await expect(lbRecordingPopularity([MBID])).rejects.toBeInstanceOf(RateLimitError);
    reply(400, { code: 400, error: 'Maximum number of recording_mbids that can be fetched at once is 1000' });
    await expect(lbRecordingPopularity([MBID])).rejects.toMatchObject({ message: 'Maximum number of recording_mbids that can be fetched at once is 1000' });
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(lbRecordingPopularity([MBID])).rejects.toBeInstanceOf(ProviderError);
  });
});
