/**
 * The Server card in Settings → System → Service (M3-5, GET /api/admin/server):
 * what runs, since when and what before, the database, analysis, the last
 * backup and whether automatic exports work. Read-only, and nothing from the
 * host: everything comes from the app and its database.
 */
import type { VersionInfo } from './serverStatus.service';
import type { UpdateCheckState } from './updateCheck.service';
import type { BuildRef, VersionRecord } from './versionHistory.service';

export interface ServerCardBackups {
  /** The newest export of any kind (scheduled, by hand, before an update). */
  last: { name: string; label: string | null; createdAt: string } | null;
  /** The automatic export schedule and its last result; null when the database couldn't say. */
  schedule: {
    enabled: boolean;
    hour: number;
    failing: boolean;
    lastError: string | null;
    lastFailureAt: string | null;
  } | null;
}

export interface ServerCard extends VersionInfo {
  /** Running from the image (NORSONA_CONTAINER=1): updates go through norsona-update. */
  container: boolean;
  /** The build that ran before this one, and when this one took over. */
  updatedFrom: (BuildRef & { at: string }) | null;
  backups: ServerCardBackups;
  /** Whether a newer release is published (null when the database couldn't say). */
  update: UpdateCheckState | null;
}

export interface ServerCardDeps {
  version: () => Promise<VersionInfo>;
  container: () => boolean;
  versionRecord: () => Promise<VersionRecord | null>;
  exports: () => Array<{ name: string; label: string | null; createdAt: string }>;
  schedule: () => Promise<ServerCardBackups['schedule']>;
  update: () => Promise<UpdateCheckState>;
}

export async function collectServerCard(deps: ServerCardDeps): Promise<ServerCard> {
  // The card still shows what it can when the database is down.
  const [version, record, schedule, update] = await Promise.all([
    deps.version(),
    deps.versionRecord().catch(() => null),
    deps.schedule().catch(() => null),
    deps.update().catch(() => null),
  ]);
  let last: ServerCardBackups['last'] = null;
  try {
    const newest = deps.exports()[0];
    if (newest) last = { name: newest.name, label: newest.label ?? null, createdAt: newest.createdAt };
  } catch {
    // an unreadable backups folder: no last backup to show
  }
  // A record for another build (written by a newer or older Norsona since) says nothing about this one.
  const sameBuild = record && record.version === version.version && record.commit === version.commit;
  return {
    ...version,
    container: deps.container(),
    updatedFrom: sameBuild && record.previous ? { ...record.previous, at: record.since } : null,
    backups: {
      last,
      schedule: schedule && {
        enabled: schedule.enabled,
        hour: schedule.hour,
        failing: schedule.failing,
        lastError: schedule.lastError,
        lastFailureAt: schedule.lastFailureAt,
      },
    },
    update,
  };
}
