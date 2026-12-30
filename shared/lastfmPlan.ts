/**
 * Last.fm's plan for the admin's API key. Since 1 December 2026 a key whose
 * owner has no Pro subscription may only scrobble; every other method answers
 * error 33 "Pro Required" (Last.fm, support.last.fm/t/121188, 26 Nov 2026).
 *
 * - none:    no API key set
 * - unknown: not checked yet, or Last.fm could not be reached
 * - free:    the key owner has no Pro: scrobbling and now playing only
 * - pro:     the key owner has Pro: every feature
 * - invalid: Last.fm does not accept the key (error 10 or 26)
 */
export const LASTFM_PLANS = ['none', 'unknown', 'free', 'pro', 'invalid'] as const;
export type LastFmPlan = typeof LASTFM_PLANS[number];

/** Last.fm's error code for a method the key's plan does not include. */
export const LASTFM_PRO_REQUIRED_ERROR = 33;

/** The methods every key may call, Pro or not (lower case, as Last.fm compares them). */
export const LASTFM_FREE_METHODS: ReadonlySet<string> = new Set([
  'track.scrobble', 'track.updatenowplaying', 'track.removenowplaying',
  'auth.gettoken', 'auth.getsession', 'auth.getmobilesession',
]);

export function isLastFmPlan(value: unknown): value is LastFmPlan {
  return typeof value === 'string' && (LASTFM_PLANS as readonly string[]).includes(value);
}

/**
 * Whether Norsona calls the methods that need Pro: when the key owner has Pro,
 * and while that is not known yet (the first "Pro Required" answer then
 * switches them off).
 */
export function lastFmProFeaturesOn(plan: LastFmPlan | null | undefined): boolean {
  return plan === 'pro' || plan === 'unknown';
}

/** Whether a Last.fm method needs Pro on the key owner's account. */
export function lastFmMethodNeedsPro(method: string): boolean {
  return !LASTFM_FREE_METHODS.has(method.toLowerCase());
}
