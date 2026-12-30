/**
 * Every folder Norsona writes to, and the Python it runs, in one place (PATH-01,
 * docs/archive/server-platform-m0.md section 2). Each comes from the environment, with
 * defaults that equal where a checkout install has always kept them:
 *
 *   NORSONA_DATA_DIR    parent for the three below when they aren't set (unset: the app folder)
 *   ART_CACHE_DIR      cover cache                     <data>/art-cache
 *   DB_EXPORT_DIR      database exports                <data>/backups
 *   LOG_DIR            log files                       <data>/logs
 *   NORSONA_MODELS_DIR  analysis models                 <app>/server/models
 *   NORSONA_CACHE_DIR   disposable work: live HLS       the system temp folder
 *   NORSONA_PYTHON      the analysis interpreter        <app>/.venv/bin/python3, else python3
 *   DB_DATA_DIR        managed Postgres container data <app>/postgres-data
 *
 * Relative values resolve against the app folder, never the working directory.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { APP_ROOT } from './appRoot';

export { APP_ROOT };

export interface NorsonaPaths {
  appRoot: string;
  /** NORSONA_DATA_DIR, when set. */
  dataDir: string | null;
  artCacheDir: string;
  backupsDir: string;
  logDir: string;
  modelsDir: string;
  cacheDir: string;
  hlsDir: string;
  adaptiveHlsDir: string;
  python: string;
  postgresDataDir: string;
}

export function pathsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  { appRoot = APP_ROOT, exists = fs.existsSync }: { appRoot?: string; exists?: (file: string) => boolean } = {},
): NorsonaPaths {
  const set = (value: string | undefined) => (value && value.trim() ? path.resolve(appRoot, value.trim()) : null);
  const dataDir = set(env.NORSONA_DATA_DIR);
  const inData = (name: string) => path.join(dataDir ?? appRoot, name);
  const cacheDir = set(env.NORSONA_CACHE_DIR) ?? os.tmpdir();
  const venvPython = path.join(appRoot, '.venv', 'bin', 'python3');
  return {
    appRoot,
    dataDir,
    artCacheDir: set(env.ART_CACHE_DIR) ?? inData('art-cache'),
    backupsDir: set(env.DB_EXPORT_DIR) ?? inData('backups'),
    logDir: set(env.LOG_DIR) ?? inData('logs'),
    modelsDir: set(env.NORSONA_MODELS_DIR) ?? path.join(appRoot, 'server', 'models'),
    cacheDir,
    hlsDir: path.join(cacheDir, 'nl-hls-streams'),
    adaptiveHlsDir: path.join(cacheDir, 'nl-adaptive-hls-streams'),
    // A bare name ("python3") is looked up on PATH; anything with a slash is a file.
    python: env.NORSONA_PYTHON?.trim()
      ? (env.NORSONA_PYTHON.includes('/') ? path.resolve(appRoot, env.NORSONA_PYTHON.trim()) : env.NORSONA_PYTHON.trim())
      : (exists(venvPython) ? venvPython : 'python3'),
    postgresDataDir: set(env.DB_DATA_DIR) ?? path.join(appRoot, 'postgres-data'),
  };
}

export const paths: NorsonaPaths = pathsFromEnv();

export interface WritableDir {
  dir: string;
  /** The setting that moves it, named in the error. */
  setting: string;
  /** Without it the server can't run (else: warn and carry on). */
  required: boolean;
}

/** The folders checked at start. */
export function writableDirs(p: NorsonaPaths = paths): WritableDir[] {
  return [
    { dir: p.artCacheDir, setting: 'ART_CACHE_DIR', required: true },
    { dir: p.cacheDir, setting: 'NORSONA_CACHE_DIR', required: true },
    // Temporary files (uploads, worker scratch). In the image TMPDIR is
    // /cache/tmp, since the root filesystem is read-only.
    { dir: os.tmpdir(), setting: 'TMPDIR', required: true },
    { dir: p.logDir, setting: 'LOG_DIR', required: false },
    { dir: p.backupsDir, setting: 'DB_EXPORT_DIR', required: false },
    { dir: p.modelsDir, setting: 'NORSONA_MODELS_DIR', required: false },
  ];
}

export interface DirProblem extends WritableDir {
  error: string;
}

/** Creates each folder if missing and checks it can be written; returns what failed. */
export function checkWritableDirs(dirs: WritableDir[] = writableDirs()): DirProblem[] {
  const problems: DirProblem[] = [];
  for (const entry of dirs) {
    try {
      fs.mkdirSync(entry.dir, { recursive: true });
      fs.accessSync(entry.dir, fs.constants.W_OK);
    } catch (error) {
      problems.push({ ...entry, error: (error as NodeJS.ErrnoException).code ?? (error as Error).message });
    }
  }
  return problems;
}

/**
 * The start-up line for a folder Norsona can't write. Outside a container the
 * fix is a setting; in the image (NORSONA_CONTAINER=1) the folders are volumes,
 * so the fix is the volume: its owner (a rootless Podman install that changed
 * its user mapping) or a missing mount on the read-only root.
 */
export function describeDirProblem(
  problem: DirProblem,
  env: NodeJS.ProcessEnv = process.env,
  uid: number | undefined = process.getuid?.(),
): string {
  const start = `[Config] Can't write to ${problem.dir} (${problem.error}).`;
  if (env.NORSONA_CONTAINER !== '1') return `${start} Set ${problem.setting} to a writable folder.`;
  if (problem.error === 'EROFS') return `${start} Mount a writable volume there; the image's own files are read-only.`;
  if (problem.error === 'EACCES' || problem.error === 'EPERM') {
    return `${start} The volume belongs to another user than Norsona's (uid ${uid ?? 1000}). `
      + 'With rootless Podman this follows a change of userns_mode: see "Rootless Podman" in docs/production_guide.md.';
  }
  return `${start} Check the volume mounted there.`;
}

/**
 * Removes folders under `base` not touched for `maxAgeMs`: HLS sessions left
 * by a server that didn't shut down cleanly. Recent ones are kept, so another
 * Norsona using the same temp folder keeps its live sessions.
 */
export function removeStaleDirs(base: string, maxAgeMs: number, now = Date.now()): number {
  let removed = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(base, entry.name);
    try {
      if (now - fs.statSync(dir).mtimeMs < maxAgeMs) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Gone already, or not ours to remove.
    }
  }
  return removed;
}
