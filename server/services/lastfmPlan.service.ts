import { initDB, getSystemSetting, setSystemSetting } from '../database';
import { lastFmProFeaturesOn, type LastFmPlan } from '../../shared/lastfmPlan';
import { lastFmPlanProbe } from './metadata/providers/lastfm';

/**
 * Which Last.fm plan the admin's API key is on (shared/lastfmPlan.ts), so the
 * methods that need Pro are only called when they can work. Norsona finds out
 * itself: one call to a Pro-only method when the key changes and now and then
 * after, and any "Pro Required" answer on the way switches the plan to free.
 *
 * Stored as system setting `lastFmPlan`, tied to the key's row version
 * (`xmin`), so a new key is checked again without keeping anything derived
 * from the key itself.
 */

const SETTING = 'lastFmPlan';
const HOUR = 3_600_000;
type CheckedPlan = 'free' | 'pro' | 'invalid';
const RECHECK_AFTER: Record<CheckedPlan, number> = { pro: 24 * HOUR, free: 6 * HOUR, invalid: 6 * HOUR };
/** After Last.fm could not be reached, wait this long before asking again. */
const UNKNOWN_RETRY_MS = 5 * 60_000;
const KEY_MEMO_MS = 30_000;

interface StoredPlan { plan: CheckedPlan; checkedAt: string; revision: string }
export interface LastFmPlanStatus { plan: LastFmPlan; checkedAt: string | null }

let keyMemo: { key: string; revision: string; expires: number } | null = null;
let checking: Promise<LastFmPlanStatus> | null = null;
let unknownUntil = 0;

async function currentKey(): Promise<{ key: string; revision: string }> {
  // getSystemSetting is cached and written through, so a key saved anywhere shows here at once.
  const configured = await getSystemSetting('lastFmApiKey');
  const configuredKey = typeof configured === 'string' ? configured.trim() : '';
  if (!configuredKey) return { key: '', revision: '' };
  if (keyMemo && keyMemo.expires > Date.now() && keyMemo.key === configuredKey) return keyMemo;
  const db = await initDB();
  const { rows: [row] } = await db.query<{ value: string | null; revision: string }>(
    `SELECT value, xmin::text AS revision FROM system_settings WHERE key = 'lastFmApiKey'`,
  );
  let key = '';
  try {
    const value = row?.value ? JSON.parse(row.value) : null;
    if (typeof value === 'string') key = value.trim();
  } catch { /* unset */ }
  keyMemo = { key, revision: row?.revision ?? '', expires: Date.now() + KEY_MEMO_MS };
  return keyMemo;
}

async function storedPlan(): Promise<StoredPlan | null> {
  const value = await getSystemSetting(SETTING);
  if (!value || typeof value !== 'object') return null;
  const { plan, checkedAt, revision } = value as Partial<StoredPlan>;
  if ((plan !== 'free' && plan !== 'pro' && plan !== 'invalid') || typeof checkedAt !== 'string' || typeof revision !== 'string') return null;
  return { plan, checkedAt, revision };
}

async function savePlan(plan: CheckedPlan, revision: string): Promise<LastFmPlanStatus> {
  const checkedAt = new Date().toISOString();
  await setSystemSetting(SETTING, { plan, checkedAt, revision } satisfies StoredPlan);
  return { plan, checkedAt };
}

/** Forget the remembered key, after the admin saved settings. */
export function forgetLastFmKey(): void {
  keyMemo = null;
  unknownUntil = 0;
}

/**
 * The key's plan as last checked. Never waits for Last.fm: when the key has
 * not been checked (or the check is due) it starts one in the background and
 * answers with what it knows.
 */
export async function getLastFmPlan(): Promise<LastFmPlanStatus> {
  const { key, revision } = await currentKey();
  if (!key) return { plan: 'none', checkedAt: null };
  const stored = await storedPlan();
  if (stored && stored.revision === revision) {
    const age = Date.now() - Date.parse(stored.checkedAt);
    if (!(age < RECHECK_AFTER[stored.plan]) && Date.now() >= unknownUntil) void checkLastFmPlan().catch(() => {});
    return { plan: stored.plan, checkedAt: stored.checkedAt };
  }
  if (Date.now() >= unknownUntil) void checkLastFmPlan().catch(() => {});
  return { plan: 'unknown', checkedAt: null };
}

/** Ask Last.fm now which plan the saved key is on (one call at a time). */
export function checkLastFmPlan(): Promise<LastFmPlanStatus> {
  checking ??= (async (): Promise<LastFmPlanStatus> => {
    const { key, revision } = await currentKey();
    if (!key) return { plan: 'none', checkedAt: null };
    const plan = await lastFmPlanProbe(key).catch(() => 'unknown' as const);
    if (plan === 'unknown') {
      unknownUntil = Date.now() + UNKNOWN_RETRY_MS;
      return { plan, checkedAt: null };
    }
    unknownUntil = 0;
    const before = await storedPlan();
    if (before?.plan !== plan) console.info(`[Last.fm] API key plan: ${plan}`);
    return savePlan(plan, revision);
  })().finally(() => { checking = null; });
  return checking;
}

/**
 * The plan of a key typed into Settings, which may not be saved yet. A saved
 * key's answer is kept.
 */
export async function checkLastFmPlanFor(apiKey: string): Promise<LastFmPlanStatus> {
  const key = apiKey.trim();
  if (!key) return { plan: 'none', checkedAt: null };
  forgetLastFmKey();
  if ((await currentKey()).key === key) return checkLastFmPlan();
  const plan = await lastFmPlanProbe(key).catch(() => 'unknown' as const);
  return { plan, checkedAt: plan === 'unknown' ? null : new Date().toISOString() };
}

/**
 * Last.fm answered "Pro Required" to a call made with `apiKey`: the saved key
 * is on the free plan from now on, until a check finds Pro.
 */
export async function noteLastFmProRequired(apiKey: string): Promise<void> {
  const { key, revision } = await currentKey();
  if (!key || key !== apiKey.trim()) return;
  const stored = await storedPlan();
  if (stored?.plan === 'free' && stored.revision === revision) return;
  console.warn('[Last.fm] The API key owner has no Last.fm Pro: Pro features are off, scrobbling still works');
  await savePlan('free', revision);
}

/** The API key for methods that need Pro, or '' while they are off. */
export async function lastFmProKey(): Promise<string> {
  const { key } = await currentKey();
  if (!key) return '';
  return lastFmProFeaturesOn((await getLastFmPlan()).plan) ? key : '';
}

/** Whether the methods that need Pro are on. */
export async function lastFmProFeaturesAvailable(): Promise<boolean> {
  return !!(await lastFmProKey());
}

/** For tests. */
export function resetLastFmPlanState(): void {
  keyMemo = null;
  checking = null;
  unknownUntil = 0;
}
