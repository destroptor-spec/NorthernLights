/**
 * Which build ran before this one (M3-5, Settings → System → Service).
 *
 * At each start Norsona compares its build with the one recorded in the system
 * setting `serverVersion`; when they differ it records the new build and keeps
 * the old one as `previous`, so the Server card can say "Updated from 1.0.0
 * on 12 Dec". The container can't see the host's norsona-update.log, so this is
 * how the app knows. A build is its version and commit: a checkout changes
 * commit without changing version.
 */
import type { BuildInfo } from './buildInfo';

export const VERSION_SETTING = 'serverVersion';

export interface BuildRef {
  version: string;
  commit: string | null;
}

export interface VersionRecord extends BuildRef {
  /** When this build first started against this database. */
  since: string;
  /** The build that ran before it, if one was recorded. */
  previous?: BuildRef;
}

function buildRef(value: unknown): BuildRef | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.version !== 'string' || !v.version) return null;
  return { version: v.version, commit: typeof v.commit === 'string' && v.commit ? v.commit : null };
}

/** A stored record, or null when there is none or it doesn't read. */
export function parseVersionRecord(value: unknown): VersionRecord | null {
  const ref = buildRef(value);
  if (!ref) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.since !== 'string' || Number.isNaN(Date.parse(v.since))) return null;
  const previous = buildRef(v.previous);
  return { ...ref, since: v.since, ...(previous ? { previous } : {}) };
}

/** The record to store for this start, or null when the stored one already describes this build. */
export function nextVersionRecord(stored: unknown, build: BuildInfo, now: Date): VersionRecord | null {
  const current = parseVersionRecord(stored);
  if (current && current.version === build.version && current.commit === build.commit) return null;
  return {
    version: build.version,
    commit: build.commit,
    since: now.toISOString(),
    ...(current ? { previous: { version: current.version, commit: current.commit } } : {}),
  };
}

export interface VersionStore {
  get(): Promise<unknown>;
  set(record: VersionRecord): Promise<void>;
}

/** The settings-backed store (imported lazily: this module loads before the database). */
export const settingsVersionStore: VersionStore = {
  async get() {
    const { getSystemSetting } = await import('../database');
    return getSystemSetting(VERSION_SETTING);
  },
  async set(record) {
    const { setSystemSetting } = await import('../database');
    await setSystemSetting(VERSION_SETTING, record);
  },
};

/** Records this build at start; returns what is stored afterwards. */
export async function recordRunningVersion(
  build: BuildInfo,
  { store = settingsVersionStore, now = new Date() }: { store?: VersionStore; now?: Date } = {},
): Promise<VersionRecord | null> {
  const stored = await store.get();
  const next = nextVersionRecord(stored, build, now);
  if (!next) return parseVersionRecord(stored);
  await store.set(next);
  return next;
}

export async function getVersionRecord(store: VersionStore = settingsVersionStore): Promise<VersionRecord | null> {
  return parseVersionRecord(await store.get());
}
