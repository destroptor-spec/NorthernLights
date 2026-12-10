/**
 * Recent metadata provider trouble, for /api/version (PKG-08: a provider
 * outage must show, but never makes the server "not ready").
 *
 * Every provider client reports failure by throwing RateLimitError or
 * ProviderError (metadata/errors.ts), so those constructors note it here.
 * Only outages count: a rate limit, a network failure, an unexpected answer or
 * a 5xx. A 404, a wrong key or Last.fm's "Pro required" is not an outage.
 * Successes aren't counted, so a provider shows trouble for
 * PROVIDER_TROUBLE_WINDOW_MS after its last failure.
 */
export const PROVIDER_TROUBLE_WINDOW_MS = 15 * 60_000;

export type ProviderTrouble = 'rate-limited' | 'failing';

interface Noted { kind: ProviderTrouble; at: number }

const noted = new Map<string, Noted>();

/** Last.fm's own error codes for "try again later" (service offline, temporary error, rate limit). */
const LASTFM_TRANSIENT_CODES = new Set([11, 16, 29]);

/** Whether a ProviderError's status means the provider itself is in trouble. */
export function isOutageStatus(provider: string, statusCode: number | undefined): boolean {
  if (statusCode === undefined) return true; // network failure or an answer we couldn't read
  if (provider === 'lastfm' && statusCode < 100) return LASTFM_TRANSIENT_CODES.has(statusCode);
  return statusCode === 429 || statusCode >= 500;
}

export function noteProviderTrouble(provider: string, kind: ProviderTrouble, now = Date.now()): void {
  noted.set(provider, { kind, at: now });
}

export interface ProviderStatus {
  status: 'ok' | ProviderTrouble;
  /** The latest failure (ISO), while it still counts. */
  lastFailureAt?: string;
}

export function providerStatus(provider: string, now = Date.now()): ProviderStatus {
  const entry = noted.get(provider);
  if (!entry || now - entry.at >= PROVIDER_TROUBLE_WINDOW_MS) return { status: 'ok' };
  return { status: entry.kind, lastFailureAt: new Date(entry.at).toISOString() };
}

/** For tests. */
export function resetProviderHealth(): void {
  noted.clear();
}
