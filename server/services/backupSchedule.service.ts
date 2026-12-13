/**
 * Scheduled database exports (REC-01, docs/archive/server-platform-m0.md M3-2).
 *
 * Daily by default, at a whole hour of the server's time zone (TZ). A run the
 * server missed (it was down at that hour) happens at the next check; a run
 * that failed, or never finished, is tried again an hour later. The last
 * success and failure are kept in system settings, so Settings shows them and
 * they survive a restart. Scheduled exports carry the label "scheduled" and
 * are pruned on their own (databaseExport.service.ts), so they never push out
 * exports made by hand or before an update.
 */
import { SCHEDULED_LABEL, getExportJob, runExport, startExportJob, type ExportManifest } from './databaseExport.service';

export interface BackupSchedule {
  enabled: boolean;
  /** 0–23, in the server's time zone. */
  hour: number;
}

export interface BackupStatus {
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastSuccessName?: string;
  lastFailureAt?: string;
  lastError?: string;
}

export const DEFAULT_SCHEDULE: BackupSchedule = { enabled: true, hour: 3 };
export const SCHEDULE_SETTING = 'dbExportSchedule';
export const STATUS_SETTING = 'dbExportStatus';
export const RETRY_AFTER_MS = 60 * 60_000;
const CHECK_EVERY_MS = 10 * 60_000;

export function normalizeSchedule(value: unknown): BackupSchedule {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<BackupSchedule>;
  const hour = Number(v.hour);
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_SCHEDULE.enabled,
    hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_SCHEDULE.hour,
  };
}

/** The first time after `after` when the local clock reads hour:00. */
export function nextAtHour(after: Date, hour: number): Date {
  const next = new Date(after);
  next.setHours(hour, 0, 0, 0);
  if (next <= after) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, 0, 0, 0);
  }
  return next;
}

/** The last attempt failed or never finished (a crash or restart mid-export). */
export function lastAttemptFailed(status: BackupStatus): boolean {
  if (!status.lastAttemptAt) return false;
  return !status.lastSuccessAt || status.lastSuccessAt < status.lastAttemptAt;
}

/**
 * When the next scheduled export is due. `since` stands in for the last
 * attempt when there was none (the time this server started checking).
 */
export function nextRunAt(schedule: BackupSchedule, status: BackupStatus, since: Date): Date | null {
  if (!schedule.enabled) return null;
  if (lastAttemptFailed(status)) return new Date(Date.parse(status.lastAttemptAt!) + RETRY_AFTER_MS);
  return nextAtHour(status.lastAttemptAt ? new Date(status.lastAttemptAt) : since, schedule.hour);
}

/** What Settings shows, and what an update checks before it runs (M3-3). */
export function describeBackups(schedule: BackupSchedule, status: BackupStatus, since: Date, running: boolean) {
  const next = nextRunAt(schedule, status, since);
  return {
    ...schedule,
    nextRunAt: next ? next.toISOString() : null,
    lastSuccessAt: status.lastSuccessAt ?? null,
    lastSuccessName: status.lastSuccessName ?? null,
    lastFailureAt: status.lastFailureAt ?? null,
    lastError: status.lastError ?? null,
    /** The last scheduled export failed and none has succeeded since. */
    failing: !running && lastAttemptFailed(status) && !!status.lastFailureAt,
  };
}

export interface ScheduleStore {
  getSchedule(): Promise<BackupSchedule>;
  getStatus(): Promise<BackupStatus>;
  setStatus(status: BackupStatus): Promise<void>;
}

/** The settings-backed store (imported lazily: the CLI tools load this module without a database pool). */
export const settingsStore: ScheduleStore = {
  async getSchedule() {
    const { getSystemSetting } = await import('../database');
    return normalizeSchedule(await getSystemSetting(SCHEDULE_SETTING));
  },
  async getStatus() {
    const { getSystemSetting } = await import('../database');
    const value = await getSystemSetting(STATUS_SETTING);
    return value && typeof value === 'object' ? value as BackupStatus : {};
  },
  async setStatus(status) {
    const { setSystemSetting } = await import('../database');
    await setSystemSetting(STATUS_SETTING, status);
  },
};

/** A scheduled export with a connection of its own, as Export now does. */
async function exportWithPool(): Promise<ExportManifest> {
  const { initDB } = await import('../database');
  const client = await (await initDB()).connect();
  try {
    return await runExport({ client, label: SCHEDULED_LABEL });
  } finally {
    client.release();
  }
}

export interface TickDeps {
  store?: ScheduleStore;
  now?: () => Date;
  since: Date;
  isRunning?: () => boolean;
  start?: (run: () => Promise<ExportManifest>) => void;
  exporter?: () => Promise<ExportManifest>;
  log?: (line: string) => void;
}

/** One check: starts the export when it is due. Resolves when the attempt is recorded (not when it ends). */
export async function checkSchedule({
  store = settingsStore,
  now = () => new Date(),
  since,
  isRunning = () => getExportJob()?.state === 'running',
  start = (run) => { startExportJob(run); },
  exporter = exportWithPool,
  log = (line) => console.log(line),
}: TickDeps): Promise<boolean> {
  const [schedule, status] = await Promise.all([store.getSchedule(), store.getStatus()]);
  const due = nextRunAt(schedule, status, since);
  const at = now();
  if (!due || at < due || isRunning()) return false;
  const attempt: BackupStatus = { ...status, lastAttemptAt: at.toISOString() };
  await store.setStatus(attempt);
  start(async () => {
    try {
      const manifest = await exporter();
      await store.setStatus({ ...attempt, lastSuccessAt: new Date().toISOString(), lastSuccessName: manifest.name });
      log(`[Backup] Scheduled export ${manifest.name} done`);
      return manifest;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await store.setStatus({ ...attempt, lastFailureAt: new Date().toISOString(), lastError: message.slice(0, 500) }).catch(() => undefined);
      console.error(`[Backup] Scheduled export failed; trying again in an hour: ${message}`);
      throw error;
    }
  });
  return true;
}

let timer: NodeJS.Timeout | null = null;
let startedAt: Date | null = null;

/** When this server began checking: the stand-in for "last attempt" on a database that never had one. */
export const scheduleStartedAt = (): Date | null => startedAt;

/** Checks every ten minutes, the first a minute after start. Once per process. */
export function startBackupSchedule(): void {
  if (timer) return;
  startedAt = new Date();
  const since = startedAt;
  const tick = () => {
    checkSchedule({ since }).catch((error: unknown) => {
      console.error('[Backup] Schedule check failed:', error instanceof Error ? error.message : error);
    });
  };
  setTimeout(tick, 60_000).unref();
  timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref();
}
