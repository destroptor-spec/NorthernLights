/**
 * Analysis models on disk, checked against a manifest (M1-5, PKG-06).
 *
 * Every file has a pinned size and sha256 (server/data/models.manifest.json).
 * A file counts as ready only when both match. A download goes to
 * `<file>.part` with an idle and a total timeout, follows every redirect,
 * is hashed while it streams, and is renamed into place only when its
 * length and hash match, so a good file is never replaced by a bad one.
 *
 * Hashing all files takes a fraction of a second, but it is still done once
 * per file: `.verified.json` in the models folder remembers the size, mtime
 * and hash of each verified file, so a restart only stats them and never
 * downloads a verified file again. Files the manifest doesn't name (left by
 * older versions) are ignored.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { once } from 'events';

export interface ManifestFile {
  name: string;
  filename: string;
  url: string;
  size: number;
  sha256: string;
}

export interface ModelManifest {
  version: number;
  files: ManifestFile[];
}

export type ModelState = 'missing' | 'downloading' | 'failed' | 'ready';

export interface ModelFileStatus {
  name: string;
  filename: string;
  url: string;
  /** Bytes on disk (0 when missing). */
  size: number;
  expectedSize: number;
  state: ModelState;
  /** Why the file isn't ready: the last download's error, or a file that doesn't match. */
  error?: string;
  /** state === 'ready' (older clients read this). */
  cached: boolean;
  downloading: boolean;
}

export interface ModelProgress {
  model: string;
  file: string;
  status: 'pending' | 'downloading' | 'done' | 'error' | 'verifying' | 'extracting';
  bytesDownloaded: number;
  totalBytes: number;
  error?: string;
}

export interface ModelStoreOptions {
  dir: string;
  files: ManifestFile[];
  fetch?: typeof fetch;
  /** Give up on a download that sends nothing for this long. */
  idleTimeoutMs?: number;
  /** Give up on a download that takes longer than this in all. */
  totalTimeoutMs?: number;
  onProgress?: (progress: ModelProgress) => void;
  log?: (message: string) => void;
}

interface Verified { size: number; mtimeMs: number; sha256: string }

const CACHE_FILE = '.verified.json';
const MISMATCH = "The file on disk doesn't match the expected one (size or sha256).";

export class ModelDownloadError extends Error {
  constructor(readonly failures: { filename: string; error: string }[]) {
    super(failures.map(f => `${f.filename}: ${f.error}`).join('; '));
    this.name = 'ModelDownloadError';
  }
}

export function loadManifest(file: string): ModelManifest {
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as ModelManifest;
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error(`${file}: no files`);
  for (const f of manifest.files) {
    if (!f.filename || f.filename !== path.basename(f.filename)) throw new Error(`${file}: bad filename ${f.filename}`);
    if (!/^https:\/\//.test(f.url)) throw new Error(`${file}: ${f.filename} needs an https URL`);
    if (!Number.isInteger(f.size) || f.size <= 0) throw new Error(`${file}: ${f.filename} needs a size`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`${file}: ${f.filename} needs a sha256`);
  }
  return manifest;
}

async function hashFile(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export function createModelStore(options: ModelStoreOptions) {
  const {
    dir,
    files,
    idleTimeoutMs = 30_000,
    totalTimeoutMs = 10 * 60_000,
    onProgress = () => {},
    log = message => console.log(message),
  } = options;
  const fetchImpl = options.fetch ?? fetch;
  const cachePath = path.join(dir, CACHE_FILE);

  let cache: Record<string, Verified> | null = null;
  const hashing = new Map<string, Promise<boolean>>();
  const lastErrors = new Map<string, string>();
  let active: string | null = null;
  let running: Promise<void> | null = null;

  function readCache(): Record<string, Verified> {
    if (cache) return cache;
    try {
      cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) ?? {};
    } catch {
      cache = {};
    }
    return cache!;
  }

  function writeCache(): void {
    // Only an optimisation: without it the files are hashed again next time.
    try {
      const tmp = `${cachePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
      fs.renameSync(tmp, cachePath);
    } catch {}
  }

  function remember(file: ManifestFile, stat: fs.Stats): void {
    readCache()[file.filename] = { size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs), sha256: file.sha256 };
    writeCache();
  }

  function forget(file: ManifestFile): void {
    const entries = readCache();
    if (!(file.filename in entries)) return;
    delete entries[file.filename];
    writeCache();
  }

  /** missing, or whether the file on disk is the manifest's. */
  async function check(file: ManifestFile, rehash = false): Promise<'missing' | 'ready' | 'mismatch'> {
    const dest = path.join(dir, file.filename);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(dest);
    } catch {
      return 'missing';
    }
    if (!stat.isFile() || stat.size !== file.size) return 'mismatch';
    const known = readCache()[file.filename];
    if (!rehash && known && known.size === stat.size && known.mtimeMs === Math.trunc(stat.mtimeMs) && known.sha256 === file.sha256) {
      return 'ready';
    }
    let pending = hashing.get(file.filename);
    if (!pending) {
      pending = hashFile(dest)
        .then(sha256 => {
          if (sha256 === file.sha256) remember(file, stat);
          else forget(file);
          return sha256 === file.sha256;
        })
        .catch(() => false)
        .finally(() => hashing.delete(file.filename));
      hashing.set(file.filename, pending);
    }
    return (await pending) ? 'ready' : 'mismatch';
  }

  async function status(): Promise<ModelFileStatus[]> {
    return Promise.all(files.map(async file => {
      const result = await check(file);
      let size = 0;
      try { size = fs.statSync(path.join(dir, file.filename)).size; } catch {}
      const downloading = active === file.filename;
      const state: ModelState = downloading ? 'downloading'
        : result === 'ready' ? 'ready'
        : lastErrors.has(file.filename) || result === 'mismatch' ? 'failed'
        : 'missing';
      const error = state === 'failed' ? lastErrors.get(file.filename) ?? MISMATCH : undefined;
      return {
        name: file.name,
        filename: file.filename,
        url: file.url,
        size,
        expectedSize: file.size,
        state,
        ...(error ? { error } : {}),
        cached: state === 'ready',
        downloading,
      };
    }));
  }

  async function ready(): Promise<boolean> {
    const results = await Promise.all(files.map(file => check(file)));
    return results.every(result => result === 'ready');
  }

  async function fetchFile(file: ManifestFile, part: string): Promise<void> {
    const controller = new AbortController();
    let reason = '';
    const abort = (why: string) => { reason = why; controller.abort(); };
    let idle = setTimeout(() => abort(`No data for ${idleTimeoutMs / 1000} s`), idleTimeoutMs);
    const total = setTimeout(() => abort(`Took longer than ${Math.round(totalTimeoutMs / 1000)} s`), totalTimeoutMs);
    const out = fs.createWriteStream(part, { mode: 0o644 });
    let writeError: Error | null = null;
    out.on('error', err => { writeError = err; });
    const closed = new Promise<void>(resolve => out.on('close', () => resolve()));
    try {
      const response = await fetchImpl(file.url, { signal: controller.signal, redirect: 'follow' });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(idle);
        idle = setTimeout(() => abort(`No data for ${idleTimeoutMs / 1000} s`), idleTimeoutMs);
        bytes += chunk.length;
        if (bytes > file.size) throw new Error(`Larger than the expected ${file.size} bytes`);
        hash.update(chunk);
        if (writeError) throw writeError;
        if (!out.write(chunk)) await once(out, 'drain');
        onProgress({ model: file.name, file: file.filename, status: 'downloading', bytesDownloaded: bytes, totalBytes: file.size });
      }
      out.end();
      await closed;
      if (writeError) throw writeError;
      if (bytes !== file.size) throw new Error(`The download ended early: ${bytes} of ${file.size} bytes`);
      if (hash.digest('hex') !== file.sha256) throw new Error("The download doesn't match the expected sha256");
    } catch (err) {
      out.destroy();
      await closed;
      if (controller.signal.aborted && reason) throw new Error(reason);
      throw err;
    } finally {
      clearTimeout(idle);
      clearTimeout(total);
    }
  }

  async function run(recheck: boolean): Promise<void> {
    fs.mkdirSync(dir, { recursive: true });
    const failures: { filename: string; error: string }[] = [];
    for (const file of files) {
      const dest = path.join(dir, file.filename);
      const part = `${dest}.part`;
      if (await check(file, recheck) === 'ready') {
        lastErrors.delete(file.filename);
        onProgress({ model: file.name, file: file.filename, status: 'done', bytesDownloaded: file.size, totalBytes: file.size });
        continue;
      }
      active = file.filename;
      onProgress({ model: file.name, file: file.filename, status: 'downloading', bytesDownloaded: 0, totalBytes: file.size });
      try {
        fs.rmSync(part, { force: true });
        await fetchFile(file, part);
        // The verified download replaces whatever was there in one step.
        fs.renameSync(part, dest);
        remember(file, fs.statSync(dest));
        lastErrors.delete(file.filename);
        onProgress({ model: file.name, file: file.filename, status: 'done', bytesDownloaded: file.size, totalBytes: file.size });
        log(`[Models] Downloaded ${file.name} → ${file.filename}`);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        try { fs.rmSync(part, { force: true }); } catch {}
        lastErrors.set(file.filename, error);
        failures.push({ filename: file.filename, error });
        onProgress({ model: file.name, file: file.filename, status: 'error', bytesDownloaded: 0, totalBytes: file.size, error });
        log(`[Models] Failed to download ${file.name}: ${error}`);
      } finally {
        active = null;
      }
    }
    if (failures.length > 0) throw new ModelDownloadError(failures);
  }

  /**
   * Downloads every file that isn't ready. recheck hashes the files on disk
   * again instead of trusting `.verified.json`. A call while a run is going
   * waits for that run.
   */
  function download({ recheck = false }: { recheck?: boolean } = {}): Promise<void> {
    if (!running) running = run(recheck).finally(() => { running = null; });
    return running;
  }

  return {
    dir,
    files,
    status,
    ready,
    download,
    isDownloading: () => running !== null,
  };
}

export type ModelStore = ReturnType<typeof createModelStore>;
