import path from 'path';
import { EventEmitter } from 'events';
import { paths } from '../config/paths';
import { APP_ROOT } from '../config/appRoot';
import { createModelStore, loadManifest, type ModelFileStatus } from './modelStore';

export type { ModelFileStatus as ModelFile, ModelProgress } from './modelStore';

// NORSONA_MODELS_DIR, else <app>/server/models (config/paths.ts).
export const MODELS_DIR = paths.modelsDir;

// Discogs-EffNet and the small classifiers on its embeddings, pinned by size
// and sha256. Filenames must match server/workers/extractor.py.
export const MODEL_MANIFEST = loadManifest(path.join(APP_ROOT, 'server', 'data', 'models.manifest.json'));

export const modelProgressEmitter = new EventEmitter();

const store = createModelStore({
  dir: MODELS_DIR,
  files: MODEL_MANIFEST.files,
  onProgress: progress => modelProgressEmitter.emit('progress', progress),
});

/** One group per model, as the Settings and setup screens read it. */
export async function getModelStatus(): Promise<{ name: string; dir: string; files: ModelFileStatus[] }[]> {
  return (await store.status()).map(file => ({ name: file.name, dir: MODELS_DIR, files: [file] }));
}

export function areAnalysisModelsReady(): Promise<boolean> {
  return store.ready();
}

// Work that waits for the models (a scan that had to put analysis off).
const readyWaiters = new Set<() => void>();

/**
 * Calls back once all models are ready: at once if they are, else after the
 * next download that gets them all. Each callback runs once.
 */
export function whenModelsReady(callback: () => void): void {
  readyWaiters.add(callback);
  void notifyIfReady();
}

async function notifyIfReady(): Promise<void> {
  if (readyWaiters.size === 0 || !(await store.ready())) return;
  const waiting = [...readyWaiters];
  readyWaiters.clear();
  for (const callback of waiting) callback();
}

/** Downloads what is missing or doesn't match; a verified file is never downloaded again. */
export function downloadModels(): Promise<void> {
  return store.download().then(() => { void notifyIfReady(); });
}

/** Settings → Check again: hash every file anew and replace any that doesn't match. */
export function recheckModels(): Promise<void> {
  return store.download({ recheck: true }).then(() => { void notifyIfReady(); });
}

export function isDownloadInProgress(): boolean {
  return store.isDownloading();
}

// ─── At start ──────────────────────────────────────────────────────────
// A first start without internet (or with the model host down) must not wait
// for a restart: try again after 1, 5 and 15 minutes, then every hour, until
// the models are there. Browsing and playback work meanwhile; analysis waits.

export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

let retryTimer: NodeJS.Timeout | null = null;
let nextRetryAt: number | null = null;

/** When the next automatic attempt is due, while one is planned. */
export function getNextModelRetryAt(): number | null {
  return nextRetryAt;
}

/**
 * The first attempt at start. Resolves once it has succeeded or failed; on
 * failure keeps trying in the background and calls onLateReady when the
 * models are finally there (also when Settings fetched them meanwhile).
 */
export async function downloadModelsAtStart(
  onLateReady: () => void,
  { delays = RETRY_DELAYS_MS, download = downloadModels, ready = areAnalysisModelsReady } = {},
): Promise<void> {
  stopModelRetries();
  try {
    await download();
    return;
  } catch (err) {
    console.warn('[Models] Download at start failed:', err instanceof Error ? err.message : err);
  }
  const plan = (attempt: number) => {
    const delay = delays[Math.min(attempt, delays.length - 1)];
    nextRetryAt = Date.now() + delay;
    console.log(`[Models] Trying again in ${Math.max(1, Math.round(delay / 60_000))} min`);
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      nextRetryAt = null;
      try {
        if (!(await ready())) await download();
        onLateReady();
      } catch {
        plan(attempt + 1);
      }
    }, delay);
    retryTimer.unref();
  };
  plan(0);
}

export function stopModelRetries(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  nextRetryAt = null;
}
