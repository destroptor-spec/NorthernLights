import { getUserTokenCutoffs, type UserTokenCutoffs } from '../database';

/**
 * Signing an account out everywhere. Norsona's tokens are stateless JWTs, so
 * nothing can be deleted; instead each account carries the moment its tokens
 * start counting again (`users.sessions_valid_after`, and for playback
 * credentials `users.playback_tokens_valid_after`), and a token issued before
 * it is refused. Tokens of an account that no longer exists are refused too.
 *
 * Every JWT check goes through here (`verifyToken`, `verifyScopedToken`), and
 * media segments are many, so the cut-offs are kept in memory for a short
 * while and dropped at once whenever this server changes them.
 */

const CACHE_MS = 30_000;

/** Scopes that only carry playback: a password change leaves them alone, a reset does not. */
const PLAYBACK_SCOPES = new Set(['media', 'receiver', 'output']);

interface CachedCutoffs {
  /** null: no such account. */
  value: UserTokenCutoffs | null;
  loadedAt: number;
}

const cache = new Map<string, CachedCutoffs>();
const inFlight = new Map<string, Promise<UserTokenCutoffs | null>>();
/** Bumped by forgetTokenCutoffs, so a lookup that started before a change isn't cached after it. */
const generations = new Map<string, number>();

function toSeconds(date: Date | null): number {
  return date ? Math.floor(date.getTime() / 1000) : 0;
}

async function loadCutoffs(userId: string): Promise<UserTokenCutoffs | null | undefined> {
  const cached = cache.get(userId);
  if (cached && Date.now() - cached.loadedAt < CACHE_MS) return cached.value;

  const generation = generations.get(userId) ?? 0;
  let pending = inFlight.get(userId);
  if (!pending) {
    pending = getUserTokenCutoffs(userId);
    inFlight.set(userId, pending);
  }
  try {
    const value = await pending;
    if ((generations.get(userId) ?? 0) === generation) {
      cache.set(userId, { value, loadedAt: Date.now() });
    }
    return value;
  } catch {
    // The database is unreachable (or the id isn't a uuid). Keep what we last
    // knew; with nothing known, let the token through — while the database is
    // down an admin still needs their session for the database controls.
    return cached ? cached.value : undefined;
  } finally {
    if (inFlight.get(userId) === pending) inFlight.delete(userId);
  }
}

/**
 * Whether a verified token still counts: its account exists and it was issued
 * no earlier than the second the account was last signed out. A token issued
 * in that same second counts, so the tokens handed out with the change work.
 */
export async function isTokenCurrent(payload: { userId?: unknown; iat?: unknown; scope?: unknown }): Promise<boolean> {
  if (typeof payload.userId !== 'string' || !payload.userId) return false;
  const cutoffs = await loadCutoffs(payload.userId);
  if (cutoffs === undefined) return true;
  if (cutoffs === null) return false;

  const issuedAt = typeof payload.iat === 'number' ? payload.iat : 0;
  const playback = typeof payload.scope === 'string' && PLAYBACK_SCOPES.has(payload.scope);
  const cutoff = toSeconds(playback ? cutoffs.playbackTokensValidAfter : cutoffs.sessionsValidAfter);
  return issuedAt >= cutoff;
}

/** Forget an account's cut-offs after changing them (or deleting the account). */
export function forgetTokenCutoffs(userId: string): void {
  cache.delete(userId);
  inFlight.delete(userId);
  generations.set(userId, (generations.get(userId) ?? 0) + 1);
}

/** Tests only. */
export function resetTokenCutoffCacheForTests(): void {
  cache.clear();
  inFlight.clear();
  generations.clear();
}
