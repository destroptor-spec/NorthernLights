import { lastFmThrottle, fetchWithRetry } from '../rateLimiter';
import { RateLimitError, ProviderError, LastFmProRequiredError, messageWithCause } from '../errors';
import { LASTFM_PRO_REQUIRED_ERROR } from '../../../../shared/lastfmPlan';
import { noteLastFmProRequired } from '../../lastfmPlan.service';

const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/';
// "The artist you supplied could not be found" / "Album not found": Last.fm
// has no such entry. A normal miss, not a failure: a failure keeps the artist
// unstamped and stops the image backfill (it stopped after ~100 artists).
const LASTFM_NOT_FOUND = 6;

export interface LastFmArtistInfo {
  name: string;
  /** Its page on Last.fm. */
  url?: string;
  bio?: { summary?: string; content?: string };
  image?: Array<{ size: string; '#text': string }>;
  tags?: { tag: Array<{ name: string; count?: number | string }> };
  stats?: { listeners?: string; plays?: string };
}

export interface LastFmAlbumInfo {
  name: string;
  artist?: string;
  image?: Array<{ size: string; '#text': string }>;
  tags?: { tag: Array<{ name: string }> };
  wiki?: { summary?: string; content?: string };
  listeners?: string;
  playcount?: string;
}

export interface LastFmTagAlbums {
  album?: Array<{ name: string; image: Array<{ size: string; '#text': string }> }>;
}

export interface LastFmTagInfo {
  name: string;
  wiki?: { summary?: string; content?: string };
}

export interface LastFmTopTags {
  tag?: Array<{ name: string; count?: number | string }>;
}

export interface LastFmArtistTopTrack {
  name: string;
  playcount?: string;
  listeners?: string;
  mbid?: string;
  url?: string;
}

export interface LastFmArtistTopTracks {
  track?: LastFmArtistTopTrack | LastFmArtistTopTrack[];
}



export function extractLastFmImage(images: any[]): string | undefined {
  if (!Array.isArray(images)) return undefined;
  const largeImg = images.find(
    (i: any) => i.size === 'mega' || i.size === 'extralarge' || i.size === 'large'
  );
  if (
    largeImg &&
    largeImg['#text'] &&
    !largeImg['#text'].includes('2a96cbd8b46e442fc41c2b86b821562f')
  ) {
    return largeImg['#text'];
  }
  return undefined;
}

/** Last.fm's answer to a read, with its JSON error code (0 when none). */
interface LastFmReply { status: number; json: any; code: number }

/**
 * GET a Last.fm method. Rate limits throw RateLimitError; "Pro Required"
 * (error 33) marks the key free (lastfmPlan.service) and throws
 * LastFmProRequiredError, whatever the HTTP status (Last.fm sends it with 403).
 */
async function lastFmRead(url: string, apiKey: string): Promise<LastFmReply> {
  const res = await fetchWithRetry(url);
  const json: any = await res.json().catch(() => null);
  const code = Number(json?.error) || 0;
  if (res.status === 429 || code === 29) throw new RateLimitError('lastfm');
  if (code === LASTFM_PRO_REQUIRED_ERROR) {
    await noteLastFmProRequired(apiKey).catch(() => {});
    throw new LastFmProRequiredError();
  }
  if (!res.ok) throw new ProviderError('lastfm', `HTTP ${res.status}`, res.status);
  return { status: res.status, json: json ?? {}, code };
}

function asProviderError(err: any): never {
  if (err instanceof RateLimitError || err instanceof ProviderError) throw err;
  throw new ProviderError('lastfm', messageWithCause(err));
}

export async function lastFmArtistInfo(
  artist: string,
  apiKey: string,
  /** autocorrect=0: this exact name, not what Last.fm thinks was meant (record labels). */
  options: { exactName?: boolean } = {},
): Promise<LastFmArtistInfo | null> {
  return lastFmThrottle.run(async () => {
    let reply: LastFmReply;
    try {
      reply = await lastFmRead(
        `${LASTFM_API}?method=artist.getinfo&artist=${encodeURIComponent(artist)}${options.exactName ? '&autocorrect=0' : ''}&api_key=${apiKey}&format=json`, apiKey);
    } catch (err) {
      if (err instanceof ProviderError && !(err instanceof LastFmProRequiredError)) {
        console.warn(`[Last.fm] artist.getinfo failed for "${artist}": ${err.message}`);
      }
      throw err;
    }
    const { json, code } = reply;
    if (code) {
      if (code === LASTFM_NOT_FOUND) return null;
      console.warn(`[Last.fm] API error for "${artist}": ${json.message} (code ${code})`);
      throw new ProviderError('lastfm', json.message, code);
    }
    return json.artist || null;
  }).catch((err: any) => {
    if (!(err instanceof RateLimitError || err instanceof ProviderError)) console.error(`[Last.fm] fetch error for "${artist}": ${err.message}`);
    return asProviderError(err);
  });
}

export async function lastFmAlbumInfo(
  album: string,
  artist: string,
  apiKey: string
): Promise<LastFmAlbumInfo | null> {
  return lastFmThrottle.run(async () => {
    const { json, code } = await lastFmRead(
      `${LASTFM_API}?method=album.getinfo&api_key=${apiKey}&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}&format=json`, apiKey);
    if (code === LASTFM_NOT_FOUND) return null;
    if (code) throw new ProviderError('lastfm', json.message, code);
    return json.album || null;
  }).catch(asProviderError);
}

export async function lastFmArtistTopTags(
  artist: string,
  apiKey: string
): Promise<LastFmTopTags | null> {
  return lastFmThrottle.run(async () => {
    const { json, code } = await lastFmRead(
      `${LASTFM_API}?method=artist.gettoptags&artist=${encodeURIComponent(artist)}&api_key=${apiKey}&format=json`, apiKey);
    if (code === LASTFM_NOT_FOUND) return null;
    if (code) throw new ProviderError('lastfm', json.message, code);
    return json.toptags || null;
  }).catch(asProviderError);
}

export async function lastFmArtistTopTracks(
  artist: string,
  apiKey: string,
  limit: number = 25
): Promise<LastFmArtistTopTrack[]> {
  return lastFmThrottle.run(async () => {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const { json, code } = await lastFmRead(
      `${LASTFM_API}?method=artist.gettoptracks&artist=${encodeURIComponent(artist)}&api_key=${apiKey}&format=json&limit=${safeLimit}`, apiKey);
    if (code === LASTFM_NOT_FOUND) return [];
    if (code) throw new ProviderError('lastfm', json.message, code);
    const rawTracks = (json.toptracks as LastFmArtistTopTracks | undefined)?.track;
    if (!rawTracks) return [];
    return Array.isArray(rawTracks) ? rawTracks : [rawTracks];
  }).catch(asProviderError);
}

export async function lastFmTagTopAlbums(
  tag: string,
  apiKey: string
): Promise<LastFmTagAlbums | null> {
  return lastFmThrottle.run(async () => {
    const { json, code } = await lastFmRead(
      `${LASTFM_API}?method=tag.gettopalbums&tag=${encodeURIComponent(tag)}&api_key=${apiKey}&format=json&limit=1`, apiKey);
    if (code) throw new ProviderError('lastfm', json.message, code);
    return json.albums || null;
  }).catch(asProviderError);
}

export async function lastFmTagInfo(
  tag: string,
  apiKey: string
): Promise<LastFmTagInfo | null> {
  return lastFmThrottle.run(async () => {
    const { json, code } = await lastFmRead(
      `${LASTFM_API}?method=tag.getinfo&tag=${encodeURIComponent(tag)}&api_key=${apiKey}&format=json`, apiKey);
    if (code) throw new ProviderError('lastfm', json.message, code);
    return json.tag || null;
  }).catch(asProviderError);
}

/**
 * Which plan the key is on, by calling one method that needs Pro (one chart
 * entry). 'unknown' when Last.fm could not be reached or answered oddly.
 */
export async function lastFmPlanProbe(apiKey: string): Promise<'free' | 'pro' | 'invalid' | 'unknown'> {
  return lastFmThrottle.run(async () => {
    const res = await fetchWithRetry(
      `${LASTFM_API}?method=chart.gettopartists&limit=1&api_key=${encodeURIComponent(apiKey)}&format=json`,
      { signal: AbortSignal.timeout(8000) });
    const json: any = await res.json().catch(() => null);
    const code = Number(json?.error) || 0;
    if (code === LASTFM_PRO_REQUIRED_ERROR) return 'free' as const;
    if (code === 10 || code === 26) return 'invalid' as const;
    if (res.ok && json && !code) return 'pro' as const;
    return 'unknown' as const;
  }).catch(() => 'unknown' as const);
}

import { createHash } from 'crypto';

function buildTestSignature(params: Record<string, string>, secret: string): string {
  const filtered = Object.entries(params)
    .filter(([key]) => key !== 'format' && key !== 'callback')
    .sort(([a], [b]) => a.localeCompare(b));

  let sigString = '';
  for (const [key, value] of filtered) {
    sigString += key + value;
  }
  sigString += secret;

  return createHash('md5').update(sigString, 'utf8').digest('hex');
}

export async function testLastFm(apiKey: string, sharedSecret: string): Promise<{ status: string; error?: string }> {
  if (!apiKey) return { status: 'error', error: 'No API key configured' };
  if (!sharedSecret) return { status: 'error', error: 'No Shared Secret configured' };

  try {
    // Step 1: Validate API Key and fetch an unauthorized token
    const tokenParams: Record<string, string> = {
      method: 'auth.getToken',
      api_key: apiKey.trim(),
      format: 'json'
    };
    tokenParams.api_sig = buildTestSignature(tokenParams, sharedSecret.trim());

    const tokenRes = await fetchWithRetry(LASTFM_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(tokenParams).toString()
    });
    
    let tokenJson = await tokenRes.json().catch(() => ({}));

    if (tokenJson.error) {
      return { status: 'error', error: tokenJson.message || `API error ${tokenJson.error}` };
    }
    
    const token = tokenJson.token;
    if (!token) return { status: 'error', error: 'Unexpected response from Last.fm' };

    // Step 2: Validate Shared Secret by generating a signature for auth.getSession
    const sessionParams: Record<string, string> = {
      method: 'auth.getSession',
      api_key: apiKey.trim(),
      token: token
    };
    sessionParams.api_sig = buildTestSignature(sessionParams, sharedSecret.trim());

    // Send as query parameters alongside format=json
    const sessionUrl = `${LASTFM_API}?method=auth.getSession&api_key=${encodeURIComponent(sessionParams.api_key)}&token=${encodeURIComponent(sessionParams.token)}&api_sig=${encodeURIComponent(sessionParams.api_sig)}&format=json`;

    const sessionRes = await fetchWithRetry(sessionUrl);
    let sessionJson = await sessionRes.json().catch(() => ({}));

    // Error 14 is "Unauthorized Token", which GUARANTEES the signature (and thus the Secret) was Valid!
    if (sessionJson.error === 14) {
      return { status: 'ok' };
    }

    // Error 13 is "Invalid signature", indicating wrong secretly
    if (sessionJson.error === 13) {
      return { status: 'error', error: 'Invalid Shared Secret (Signature Mismatch)' };
    }

    if (sessionJson.error) {
       return { status: 'error', error: sessionJson.message || `API error ${sessionJson.error}` };
    }

    // If it somehow succeeds completely (highly unlikely without browser auth)
    return { status: 'ok' };
  } catch (err: any) {
    return { status: 'error', error: err.message || 'Network error' };
  }
}
