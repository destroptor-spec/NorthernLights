import { isOutageStatus, noteProviderTrouble, providerStatus, resetProviderHealth, PROVIDER_TROUBLE_WINDOW_MS } from './providerHealth';
import { LastFmProRequiredError, ProviderError, RateLimitError } from './metadata/errors';

describe('provider health', () => {
  beforeEach(() => resetProviderHealth());

  it('counts network failures, 5xx and 429 as outages, not a 404, a wrong key or "Pro required"', () => {
    expect(isOutageStatus('genius', undefined)).toBe(true);
    expect(isOutageStatus('genius', 502)).toBe(true);
    expect(isOutageStatus('fanarttv', 429)).toBe(true);
    expect(isOutageStatus('theaudiodb', 404)).toBe(false);
    expect(isOutageStatus('fanarttv', 401)).toBe(false);
    expect(isOutageStatus('lastfm', 403)).toBe(false);
  });

  it("reads Last.fm's own error codes: only the try-again-later ones are outages", () => {
    expect(isOutageStatus('lastfm', 16)).toBe(true);
    expect(isOutageStatus('lastfm', 29)).toBe(true);
    expect(isOutageStatus('lastfm', 6)).toBe(false); // not found
    expect(isOutageStatus('lastfm', 10)).toBe(false); // invalid key
  });

  it('notes trouble when a provider client throws, and forgets it after the window', () => {
    new ProviderError('genius', 'fetch failed (cause: ETIMEDOUT)');
    new RateLimitError('musicbrainz', 2);
    new ProviderError('theaudiodb', 'HTTP 404', 404);
    new LastFmProRequiredError();
    expect(providerStatus('genius')).toEqual({ status: 'failing', lastFailureAt: expect.any(String) });
    expect(providerStatus('musicbrainz').status).toBe('rate-limited');
    expect(providerStatus('theaudiodb')).toEqual({ status: 'ok' });
    expect(providerStatus('lastfm')).toEqual({ status: 'ok' });

    noteProviderTrouble('fanarttv', 'failing', 1_000);
    expect(providerStatus('fanarttv', 1_000 + PROVIDER_TROUBLE_WINDOW_MS - 1).status).toBe('failing');
    expect(providerStatus('fanarttv', 1_000 + PROVIDER_TROUBLE_WINDOW_MS)).toEqual({ status: 'ok' });
  });
});
