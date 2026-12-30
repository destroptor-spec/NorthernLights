// Connecting MusicBrainz and Last.fm sends the browser to their site and back
// to a callback that carries no session. Two rules keep that safe:
// - a callback counts only with the one-time state its connection started with
//   (MusicBrainz: here; Last.fm: the user's own lastFmPendingState), and
// - the browser goes back only to an address this server is set up for.
import { randomBytes, timingSafeEqual } from 'crypto';
import { getConfiguredAllowedOrigins, normalizeAllowedOrigins, parseBareOrigin } from '../utils/corsOrigin';

/**
 * Where to send the browser after a callback: the app's origin when it is one
 * of ALLOWED_ORIGINS (in development the app runs on another port), else '' —
 * a path on the address the callback itself came in on, which serves the app
 * too. Never the address as given, nor one built from the request's Host.
 */
export function returnBaseFor(origin: unknown): string {
  const wanted = typeof origin === 'string' ? parseBareOrigin(origin.trim())?.origin : undefined;
  if (!wanted) return '';
  const allowed = normalizeAllowedOrigins(getConfiguredAllowedOrigins(process.env.ALLOWED_ORIGINS, process.env.PORT || 3001));
  return [...allowed].find(candidate => candidate === wanted) ?? '';
}

export function sameState(expected: unknown, given: unknown): boolean {
  if (typeof expected !== 'string' || typeof given !== 'string' || !expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PENDING_MS = 10 * 60 * 1000;
const MAX_PENDING = 20;
/** MusicBrainz connections under way: state → where the admin's app runs. In memory only; a restart means starting again. */
const pending = new Map<string, { returnBase: string; expiresAt: number }>();

export function startMusicBrainzSignIn(origin: unknown, now = Date.now()): string {
  for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
  const state = randomBytes(32).toString('hex');
  pending.set(state, { returnBase: returnBaseFor(origin), expiresAt: now + PENDING_MS });
  return state;
}

/** The connection a callback belongs to, once; null when it wasn't started here, was used already or is too old. */
export function takeMusicBrainzSignIn(state: unknown, now = Date.now()): { returnBase: string } | null {
  if (typeof state !== 'string') return null;
  const entry = pending.get(state);
  if (!entry) return null;
  pending.delete(state);
  return entry.expiresAt > now ? { returnBase: entry.returnBase } : null;
}
