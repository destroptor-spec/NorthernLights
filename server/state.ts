import { Response } from 'express';
import { migrateEntityIds } from './database';

import { EventEmitter } from 'events';
import { isDatabaseExternal } from './config/database';

export const settingsEmitter = new EventEmitter();
export const dbEmitter = new EventEmitter();

// Global DB connectivity flag
export let dbConnected = false;

export function setDbConnected(val: boolean) {
  const changed = dbConnected !== val;
  dbConnected = val;
  if (changed) {
    dbEmitter.emit('connectionStatusChanged', val);
  }
}

let isInitializing = false;

/** A connection attempt (with its retries) is under way. */
export const isDatabaseConnecting = (): boolean => isInitializing;

let databaseProblems: string[] | null = null;
let unsupportedExtensions: string[] | null = null;
/** The extensions the database lacks or has too old, from the last attempt (names only); null when none. */
export const getUnsupportedExtensions = (): string[] | null => unsupportedExtensions;
/** failed: a schema migration failed; too-new: the database needs a newer Norsona (database/migrations.ts). */
let schemaProblem: 'failed' | 'too-new' | null = null;
export const getSchemaProblem = () => schemaProblem;

/** The longest wait between attempts with an externally managed database. */
export const EXTERNAL_RETRY_MAX_DELAY_MS = 30_000;

export async function initDatabaseConnection(retries = 15, initialDelay = 1000) {
  if (isInitializing) return;
  isInitializing = true;
  // An externally managed database comes back on its own schedule and nothing
  // else here would reconnect (the container health monitor does in container
  // mode), so keep trying, at most EXTERNAL_RETRY_MAX_DELAY_MS apart.
  const external = isDatabaseExternal();
  if (external) retries = Infinity;

  for (let i = 0; i < retries; i++) {
    try {
      const { initDB } = await import('./database');
      await (await initDB()).query('SELECT 1');
      databaseProblems = null;
      unsupportedExtensions = null;
      schemaProblem = null;
      setDbConnected(true);
      console.log('[DB] Connected.');
      // Backfill entity IDs for existing tracks
      try {
        const { migrateEntityIds } = await import('./database');
        await migrateEntityIds();
      } catch (e: any) {
        console.error('[DB] Entity migration failed (non-fatal):', e.message || e);
      }
      // Backfill release-group + edition + compilation columns on albums.
      // Runs once (gated by a system setting), then keeps is_va_pseudo
      // fresh on every boot for libraries scanned since the last run.
      try {
        const { migrateReleaseGroups } = await import('./database');
        await migrateReleaseGroups();
      } catch (e: any) {
        console.error('[DB] Release-group migration failed (non-fatal):', e.message || e);
      }
      try {
        const { loadLoggingSettingsFromDB } = await import('./services/loggingConfig');
        await loadLoggingSettingsFromDB();
      } catch (e: any) {
        console.error('[DB] Logging settings load failed (non-fatal):', e.message || e);
      }
      // OpenAI's own entry in Settings → GenAI: a server that reached OpenAI through the compatible entry moves to it once.
      try {
        const { moveOpenAiSettings } = await import('./services/ai/openAiSettingsMove');
        await moveOpenAiSettings();
      } catch (e: any) {
        console.error('[AI] Moving the OpenAI settings failed (non-fatal):', e.message || e);
      }
      // Which build ran before this one, for the Server card (Settings → System → Service).
      Promise.all([import('./services/versionHistory.service'), import('./services/buildInfo')])
        .then(([history, build]) => history.recordRunningVersion(build.buildInfo()))
        .catch((e: any) => console.error('[Version] Failed to record the running version (non-fatal):', e?.message || e));
      // "Update available" on the Server card: GitHub's published releases, once a day.
      import('./services/updateCheck.service')
        .then(m => m.startUpdateChecks())
        .catch((e: any) => console.error('[Update check] Failed to start (non-fatal):', e?.message || e));
      // Scheduled database exports (daily by default; Settings → Database).
      import('./services/backupSchedule.service')
        .then(m => m.startBackupSchedule())
        .catch((e: any) => console.error('[Backup] Schedule failed to start (non-fatal):', e?.message || e));
      // The similarity index into memory, so the first searches after a start
      // don't wait for the disk.
      Promise.all([import('./services/soundIndexWarmup.service'), import('./database')])
        .then(async ([m, d]) => m.startSoundIndexWarmup(await d.initDB()))
        .catch((e: any) => console.error('[Sound index] Reading it into memory failed (non-fatal):', e?.message || e));
      // The player's waveforms for tracks without one, slowly.
      setTimeout(() => {
        import('./services/waveform.service')
          .then(m => m.scheduleWaveformBackfill())
          .catch((e: any) => console.error('[Waveform] Background work failed to start (non-fatal):', e?.message || e));
      }, 60 * 1000).unref();
      // Genre & style taxonomy: seeding, track-tag backfill and tag mapping run
      // in the background so they never delay startup.
      import('./services/genreTaxonomy')
        .then(m => m.initializeGenreTaxonomy())
        .catch((e: any) => console.error('[GenreTaxonomy] Initialisation failed (non-fatal):', e?.message || e));
      // Record labels from the files: credits for tracks whose label values or
      // rules changed since the last run. No providers.
      import('./services/labelCatalogue.service')
        .then(m => m.scheduleLabelSync(10_000))
        .catch((e: any) => console.error('[Labels] Sync failed to start (non-fatal):', e?.message || e));
      // Credit imports from MusicBrainz and Genius: automatic, slow, only when
      // a provider is set up.
      import('./services/creditsEnrichment.service')
        .then(m => m.startCreditsImports())
        .catch((e: any) => console.error('[Credits] Import scheduler failed to start (non-fatal):', e?.message || e));
      // Moods from the sound for tracks analysed before mood scores: from the
      // stored embeddings, after the models have had time to download.
      setTimeout(() => {
        Promise.all([import('./services/moodScores.service'), import('./database')])
          .then(([m, d]) => m.startMoodBackfill(d.initDB))
          .catch((e: any) => console.error('[Moods] Backfill failed to start (non-fatal):', e?.message || e));
      }, 2 * 60 * 1000).unref();
      isInitializing = false;
      return;
    } catch (e: any) {
      setDbConnected(false);
      const delay = external ? Math.min(EXTERNAL_RETRY_MAX_DELAY_MS, initialDelay * Math.pow(2, i)) : initialDelay * Math.pow(2, i);
      if (e?.name === 'DatabaseExtensionError') {
        // Connected, but the database can't hold Norsona's schema. Said once per
        // change; the check runs again with every retry, so fixing the
        // database is enough.
        const problems: string[] = e.problems ?? [String(e.message)];
        if (databaseProblems?.join('\n') !== problems.join('\n')) {
          console.error('[DB] The database lacks what Norsona needs; Norsona will check again until it is fixed:');
          for (const p of problems) console.error(`[DB]   - ${p}`);
        }
        databaseProblems = problems;
        unsupportedExtensions = e.extensions ?? [];
      } else if (e?.name === 'SchemaMigrationError' || e?.name === 'SchemaTooNewError') {
        // The database answers but its schema can't be brought to this
        // version. Nothing was changed (a failed migration rolls back);
        // Norsona stays up, not ready, and tries again in case it's fixed.
        const problem = e.name === 'SchemaTooNewError' ? 'too-new' : 'failed';
        if (databaseProblems?.join('\n') !== String(e.message)) {
          console.error(`[DB] ${e.message}`);
          if (problem === 'failed') console.error('[DB] Nothing was changed. Norsona stays not ready and tries again; restore a backup or fix the cause, see docs/production_guide.md.');
        }
        databaseProblems = [String(e.message)];
        unsupportedExtensions = null;
        schemaProblem = problem;
      } else {
        databaseProblems = null;
        unsupportedExtensions = null;
        schemaProblem = null;
        console.error(`[DB] Connection attempt ${i + 1}${external ? '' : `/${retries}`} failed (retrying in ${delay}ms):`, e.message || e);
      }
      if (i < retries - 1) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  isInitializing = false;
}

// Server-side session history for Infinity Mode (per-user, in-memory, rolling 50 tracks)
const userSessionHistory = new Map<string, string[]>();

export function addToSessionHistory(userId: string, trackId: string) {
  const history = userSessionHistory.get(userId) || [];
  // One listen can be reported twice (nowPlaying, then played).
  if (history[history.length - 1] === trackId) return;
  history.push(trackId);
  if (history.length > 50) history.shift();
  userSessionHistory.set(userId, history);
}

export function getSessionHistory(userId: string): string[] {
  return userSessionHistory.get(userId) || [];
}

// Scan status state (shared between library routes)
export const scanStatus = {
  isScanning: false,
  phase: 'idle' as 'idle' | 'walk' | 'metadata' | 'analysis' | 'loudness',
  scannedFiles: 0,
  totalFiles: 0,
  activeFiles: [] as string[],
  activeWorkers: 0,
  currentFile: '', // kept for backwards-compat
  libraryChanged: false, // true when a walk/scan actually added or removed tracks
};

export const scanClients = new Set<Response>();

let lastBroadcastTime = 0;
export function broadcastScanStatus(force = false) {
  const now = Date.now();
  if (!force && now - lastBroadcastTime < 100) return;
  lastBroadcastTime = now;
  const msg = `data: ${JSON.stringify(scanStatus)}\n\n`;
  scanClients.forEach(c => c.write(msg));
}

// Utility: Convert a DB-stored Base64 path string back to the original raw byte Buffer.
export function pathToBuffer(p: string): Buffer {
  return Buffer.from(p, 'base64');
}

// Security: Check if a raw-byte path Buffer resides within an allowed directory.
import { getDirectories } from './database';
import path from 'path';

export async function isPathAllowed(requestedPathBuf: Buffer): Promise<boolean> {
  const allowedDirs = await getDirectories();
  for (const dir of allowedDirs) {
    const dirBuf = Buffer.from(path.resolve(dir), 'utf8');
    const sep = Buffer.from(path.sep);
    const dirWithSep = dirBuf[dirBuf.length - 1] === sep[0]
      ? dirBuf
      : Buffer.concat([dirBuf, sep]);
    if (
      requestedPathBuf.length >= dirWithSep.length &&
      requestedPathBuf.slice(0, dirWithSep.length).equals(dirWithSep)
    ) {
      return true;
    }
  }
  return false;
}


