/**
 * Which Android app the update check offers listeners (docs/releasing.md,
 * "The Android app"): the newest app on the published releases that this
 * server and the listener can use.
 *
 * Chosen by the app's own version, never the server's: a newer server release
 * carries the same APK when the app didn't change, and that is no update.
 */
import { compareReleaseVersions, formatReleaseVersion, isPreview, parseReleaseVersion, type ReleaseVersion } from '../../shared/releaseVersion';
import { SOURCE_REPOSITORY } from '../../shared/sourceRepository';
import type { AndroidAppRelease } from '../../shared/api/v1';
import type { GithubRelease } from './updateCheck.service';

export const ANDROID_METADATA_FILE = 'norsona-android.json';
// norsona-<version>.apk is how the first preview named it.
const APK_NAME = /^norsona-(?:android-)?(\d[0-9A-Za-z.-]*)\.apk$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ANDROID = /^\d{1,2}(\.\d)?$/;
/** Apps published without norsona-android.json. */
const FIRST_SERVER = '1.1.0-rc.1';
const FIRST_ANDROID = '8.0';
const MAX_METADATA_BYTES = 64 * 1024;
/** Newest first; past these the answer is "none" rather than more requests. */
const MAX_CANDIDATES = 5;

interface Metadata { minServer: string; minAndroid: string; sha256: string | null; size: number | null; changes: string[] }
interface Candidate { app: ReleaseVersion; server: ReleaseVersion; tag: string; file: string; asset: Record<string, unknown>; hasMetadata: boolean; release: GithubRelease }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** norsona-android.json, or null when it doesn't describe this file. */
export function readAndroidMetadata(value: unknown, file: string, version: string): Metadata | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  const minServer = parseReleaseVersion(text(data.minServer));
  if (data.package !== 'app.norsona' || data.file !== file || data.version !== version) return null;
  if (!minServer || !ANDROID.test(text(data.minAndroid)) || !SHA256.test(text(data.sha256))) return null;
  return {
    minServer: formatReleaseVersion(minServer),
    minAndroid: text(data.minAndroid),
    sha256: text(data.sha256),
    size: typeof data.size === 'number' && Number.isSafeInteger(data.size) && data.size > 0 ? data.size : null,
    changes: (Array.isArray(data.changes) ? data.changes : []).map(text).filter(Boolean).slice(0, 20).map(line => line.slice(0, 500)),
  };
}

/** The published apps, newest app version first, each version once (from its newest release). */
function candidates(releases: GithubRelease[], offerPreviews: boolean): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const release of releases) {
    if (release.draft === true || typeof release.tag_name !== 'string' || !Array.isArray(release.assets)) continue;
    const server = parseReleaseVersion(release.tag_name);
    if (!server || (!offerPreviews && (isPreview(server) || release.prerelease === true))) continue;
    const assets = release.assets.filter((a): a is Record<string, unknown> => !!a && typeof a === 'object');
    const hasMetadata = assets.some(asset => asset.name === ANDROID_METADATA_FILE);
    for (const asset of assets) {
      const file = text(asset.name);
      const app = parseReleaseVersion(APK_NAME.exec(file)?.[1] ?? '');
      // An asset still being uploaded is listed too.
      if (!app || (asset.state !== undefined && asset.state !== 'uploaded')) continue;
      if (!offerPreviews && isPreview(app)) continue;
      const key = formatReleaseVersion(app);
      const known = found.get(key);
      if (known && compareReleaseVersions(known.server, server) >= 0) continue;
      found.set(key, { app, server, tag: release.tag_name, file, asset, hasMetadata, release });
    }
  }
  return [...found.values()].sort((a, b) => compareReleaseVersions(b.app, a.app));
}

/** Throws when GitHub doesn't answer, so the caller keeps what it knew. */
export async function pickAndroidApp(current: string, releases: GithubRelease[], fetchImpl: typeof fetch = fetch): Promise<AndroidAppRelease | null> {
  const running = parseReleaseVersion(current);
  if (!running) return null;
  for (const { app, tag, file, asset, hasMetadata, release } of candidates(releases, isPreview(running)).slice(0, MAX_CANDIDATES)) {
    const version = formatReleaseVersion(app);
    // Built here from checked parts: an address in GitHub's answer is never passed on.
    const downloads = `https://github.com/${SOURCE_REPOSITORY}/releases/download/${encodeURIComponent(tag)}`;
    const digest = text(asset.digest).replace(/^sha256:/, '');
    let metadata: Metadata | null = { minServer: FIRST_SERVER, minAndroid: FIRST_ANDROID, sha256: null, size: null, changes: [] };
    if (hasMetadata) {
      const res = await fetchImpl(`${downloads}/${ANDROID_METADATA_FILE}`, { headers: { 'User-Agent': 'Norsona-update-check' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${ANDROID_METADATA_FILE}`);
      const body = await res.text();
      let parsed: unknown = null;
      try { parsed = body.length <= MAX_METADATA_BYTES ? JSON.parse(body) : null; } catch { /* not JSON: refused below */ }
      metadata = readAndroidMetadata(parsed, file, version);
      if (metadata && SHA256.test(digest) && metadata.sha256 !== digest) metadata = null;
      if (!metadata) {
        console.warn(`[Update check] ${ANDROID_METADATA_FILE} of ${tag} doesn't describe ${file}; not offering it.`);
        continue;
      }
    }
    if (compareReleaseVersions(running, parseReleaseVersion(metadata.minServer)!) < 0) continue;
    return {
      version,
      preview: isPreview(app),
      size: metadata.size ?? (typeof asset.size === 'number' && asset.size > 0 ? asset.size : null),
      sha256: metadata.sha256 ?? (SHA256.test(digest) ? digest : null),
      minAndroid: metadata.minAndroid,
      changes: metadata.changes,
      publishedAt: text(release.published_at) || null,
      downloadUrl: `${downloads}/${encodeURIComponent(file)}`,
      releaseUrl: `https://github.com/${SOURCE_REPOSITORY}/releases/tag/${encodeURIComponent(tag)}`,
    };
  }
  return null;
}
