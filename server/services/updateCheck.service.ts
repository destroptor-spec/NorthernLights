/**
 * "Update available" for the Server card (Settings → System → Service).
 *
 * Once a day Norsona asks GitHub for the repository's published releases: one
 * anonymous request to api.github.com that sends nothing about this server.
 * A release counts once it is promoted (docs/releasing.md): a release that is
 * still a draft, being tried on the maintainer's own server, is never listed
 * by GitHub, so it is never offered. A stable server is offered stable
 * releases only; a server on a preview (-rc, -beta) is offered newer previews
 * too. Nothing is installed: the card shows the version and the norsona-update
 * command to run.
 *
 * Off with the admin's switch on the card, or with NORSONA_UPDATE_CHECK=off
 * (for a server that must not reach the internet).
 */
import { getSystemSetting, setSystemSetting } from '../database';
import { compareReleaseVersions, formatReleaseVersion, isPreview, parseReleaseVersion } from '../../shared/releaseVersion';
import { SOURCE_REPOSITORY } from '../../shared/sourceRepository';
import { buildInfo } from './buildInfo';
import { onShutdown } from '../shutdown';

export const UPDATE_CHECK_SETTING = 'updateCheck';
export const UPDATE_CHECK_ENABLED_SETTING = 'updateCheckEnabled';

const RELEASES_URL = `https://api.github.com/repos/${SOURCE_REPOSITORY}/releases?per_page=30`;
const HOUR_MS = 60 * 60 * 1000;
/** Once a day; a restart within that time doesn't ask again. */
const RECHECK_AFTER_MS = 23 * HOUR_MS;
const FIRST_CHECK_DELAY_MS = 2 * 60 * 1000;

export interface AvailableUpdate {
  version: string;
  /** The release's notes on GitHub. */
  url: string;
  publishedAt: string | null;
  preview: boolean;
}

export interface UpdateCheckState {
  enabled: boolean;
  /** Turned off by NORSONA_UPDATE_CHECK: the switch can't turn it on. */
  disabledByEnvironment: boolean;
  checkedAt: string | null;
  available: AvailableUpdate | null;
  /** The last check couldn't reach GitHub or read its answer. */
  failed: boolean;
}

interface StoredCheck {
  /** The version that checked: after an update, an older answer says nothing. */
  forVersion: string;
  checkedAt: string;
  available: AvailableUpdate | null;
  failed: boolean;
}

export interface GithubRelease {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  html_url?: unknown;
  published_at?: unknown;
}

/** The newest published release this server should be offered, or null when it runs the newest. */
export function pickUpdate(current: string, releases: GithubRelease[]): AvailableUpdate | null {
  const running = parseReleaseVersion(current);
  if (!running) return null;
  const offerPreviews = isPreview(running);
  let best: { version: ReturnType<typeof parseReleaseVersion> & object; release: GithubRelease } | null = null;
  for (const release of releases) {
    if (release.draft === true || typeof release.tag_name !== 'string') continue;
    const version = parseReleaseVersion(release.tag_name);
    if (!version) continue;
    if (!offerPreviews && (isPreview(version) || release.prerelease === true)) continue;
    if (compareReleaseVersions(version, running) <= 0) continue;
    if (!best || compareReleaseVersions(version, best.version) > 0) best = { version, release };
  }
  if (!best) return null;
  const version = formatReleaseVersion(best.version);
  const url = typeof best.release.html_url === 'string' && best.release.html_url.startsWith('https://github.com/')
    ? best.release.html_url
    : `https://github.com/${SOURCE_REPOSITORY}/releases/tag/v${version}`;
  return {
    version,
    url,
    publishedAt: typeof best.release.published_at === 'string' ? best.release.published_at : null,
    preview: isPreview(best.version),
  };
}

export function disabledByEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(off|false|0|no)$/i.test(env.NORSONA_UPDATE_CHECK?.trim() ?? '');
}

async function switchedOn(): Promise<boolean> {
  return (await getSystemSetting(UPDATE_CHECK_ENABLED_SETTING)) !== false;
}

function readStored(value: unknown, current: string): StoredCheck | null {
  const stored = (typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return null; } })() : value) as StoredCheck | null;
  if (!stored || typeof stored !== 'object' || stored.forVersion !== current || typeof stored.checkedAt !== 'string') return null;
  return stored;
}

export async function getUpdateCheckState(env: NodeJS.ProcessEnv = process.env): Promise<UpdateCheckState> {
  const byEnvironment = disabledByEnvironment(env);
  const enabled = !byEnvironment && await switchedOn();
  const stored = enabled ? readStored(await getSystemSetting(UPDATE_CHECK_SETTING), buildInfo().version) : null;
  return {
    enabled,
    disabledByEnvironment: byEnvironment,
    checkedAt: stored?.checkedAt ?? null,
    available: stored?.available ?? null,
    failed: stored?.failed ?? false,
  };
}

export interface UpdateCheckDeps {
  fetch?: typeof fetch;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

/** Asks GitHub now (when the check is on) and keeps the answer. */
export async function runUpdateCheck({ fetch: fetchImpl = fetch, now = () => new Date(), env = process.env }: UpdateCheckDeps = {}): Promise<UpdateCheckState> {
  if (disabledByEnvironment(env) || !(await switchedOn())) return getUpdateCheckState(env);
  const current = buildInfo().version;
  const previous = readStored(await getSystemSetting(UPDATE_CHECK_SETTING), current);
  let result: StoredCheck;
  try {
    const res = await fetchImpl(RELEASES_URL, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Norsona-update-check' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const releases = await res.json();
    if (!Array.isArray(releases)) throw new Error("GitHub's answer isn't a list of releases");
    result = { forVersion: current, checkedAt: now().toISOString(), available: pickUpdate(current, releases), failed: false };
  } catch (error) {
    console.warn('[Update check] Could not read the releases:', (error as Error)?.message || error);
    // Keep what the last good check found.
    result = { forVersion: current, checkedAt: now().toISOString(), available: previous?.available ?? null, failed: true };
  }
  await setSystemSetting(UPDATE_CHECK_SETTING, result);
  return getUpdateCheckState(env);
}

/** The admin's switch on the Server card. */
export async function setUpdateCheckEnabled(enabled: boolean): Promise<UpdateCheckState> {
  await setSystemSetting(UPDATE_CHECK_ENABLED_SETTING, enabled);
  return enabled ? runUpdateCheck() : getUpdateCheckState();
}

let timer: NodeJS.Timeout | null = null;

/** A check a day: the first a couple of minutes after start, unless one ran recently for this version. */
export function startUpdateChecks(): void {
  if (timer) return;
  const tick = async () => {
    try {
      const state = await getUpdateCheckState();
      if (!state.enabled) return;
      if (state.checkedAt && Date.now() - Date.parse(state.checkedAt) < RECHECK_AFTER_MS) return;
      await runUpdateCheck();
    } catch (error) {
      console.warn('[Update check] Failed:', (error as Error)?.message || error);
    }
  };
  const first = setTimeout(() => { void tick(); }, FIRST_CHECK_DELAY_MS);
  first.unref();
  timer = setInterval(() => { void tick(); }, HOUR_MS);
  timer.unref();
  onShutdown('update check', 'jobs', () => {
    clearTimeout(first);
    if (timer) clearInterval(timer);
    timer = null;
  });
}
