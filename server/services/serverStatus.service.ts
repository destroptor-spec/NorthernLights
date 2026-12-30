/**
 * Liveness, readiness and version (PKG-08, docs/archive/server-platform-m0.md M1-3).
 *
 *   GET /api/live     the process answers. For a container HEALTHCHECK.
 *   GET /api/ready    Norsona can serve listeners: the database answers, its
 *                     schema is set up, and the folders Norsona can't run
 *                     without are writable. 503 otherwise. Metadata providers,
 *                     the AI and analysis are optional and never count.
 *   GET /api/version  version, commit and build date for anyone; with an
 *                     admin session also the runtime, database, models and
 *                     optional features.
 *
 * No answer carries a secret, a host name or a path: names of settings and
 * states only.
 */
import fs from 'fs';
import { spawnSync } from 'child_process';
import { probeDatabase, type DatabaseProbe } from './healthCheck.service';
import { providerStatus, type ProviderStatus } from './providerHealth';
import { writableDirs, type WritableDir } from '../config/paths';
import type { BuildInfo } from './buildInfo';

// ─── Readiness ──────────────────────────────────────────────────────

/** unsupported: connected, but the database lacks an extension Norsona needs (database/extensions.ts). */
export type DatabaseCheck = 'ok' | 'connecting' | 'unreachable' | 'unsupported';
export type SchemaCheck = 'ok' | 'pending' | 'failed' | 'too-new';

export interface Readiness {
  ready: boolean;
  /** Present while the server shuts down (M1-4): never ready again. */
  stopping?: true;
  checks: {
    database: DatabaseCheck;
    /** With database 'unsupported': the extensions missing or too old (names only; the log says how to fix them). */
    extensions?: string[];
    /**
     * ok: the schema is at the version this Norsona needs (database/migrations.ts).
     * failed: a migration failed and was rolled back. too-new: the database
     * needs a newer Norsona.
     */
    schema: SchemaCheck;
    /** The settings naming folders Norsona can't write to; empty when all are fine. */
    folders: { ok: boolean; notWritable: string[] };
  };
}

export interface ReadinessDeps {
  /** The connection is up; the pool only exists once the boot schema block has run (database/index.ts initDB). */
  isConnected: () => boolean;
  isConnecting: () => boolean;
  /** Extensions the last connection attempt found missing or too old; null when none. */
  unsupportedExtensions?: () => string[] | null;
  probe: () => Promise<DatabaseProbe>;
  dirs?: () => WritableDir[];
  isWritable?: (dir: string) => boolean;
  isStopping?: () => boolean;
  /** Set when the last start-up attempt found the schema unusable (state.ts). */
  schemaProblem?: () => 'failed' | 'too-new' | null;
}

const isWritableDir = (dir: string): boolean => {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

export async function checkReadiness({
  isConnected,
  isConnecting,
  probe,
  dirs = writableDirs,
  isWritable = isWritableDir,
  isStopping = () => false,
  unsupportedExtensions = () => null,
  schemaProblem = () => null,
}: ReadinessDeps): Promise<Readiness> {
  let database: DatabaseCheck;
  const extensions = isConnected() ? null : unsupportedExtensions();
  if (isConnected()) database = (await probe()).ok ? 'ok' : 'unreachable';
  else if (extensions) database = 'unsupported';
  // It answered; only its schema stopped the start-up.
  else if (schemaProblem()) database = 'ok';
  else database = isConnecting() ? 'connecting' : 'unreachable';
  const schema: SchemaCheck = isConnected() ? 'ok' : schemaProblem() ?? 'pending';
  // Only the folders the start-up check treats as required; logs, backups and
  // models failing only cost those features.
  const notWritable = dirs().filter(d => d.required && !isWritable(d.dir)).map(d => d.setting);
  const checks: Readiness['checks'] = { database, ...(extensions ? { extensions } : {}), schema, folders: { ok: notWritable.length === 0, notWritable } };
  if (isStopping()) return { ready: false, stopping: true, checks };
  return { ready: database === 'ok' && schema === 'ok' && notWritable.length === 0, checks };
}

// ─── Version ────────────────────────────────────────────────────────

export const PROVIDERS = ['lastfm', 'musicbrainz', 'listenbrainz', 'genius', 'theaudiodb', 'fanarttv', 'coverartarchive'] as const;
export type ProviderName = typeof PROVIDERS[number];

export interface ToolCheck {
  available: boolean;
  /** The tool's own version line, e.g. "7.1.1" for ffmpeg or "3.13.5" for Python. */
  version?: string;
}

export type ModelsState = 'ready' | 'downloading' | 'failed' | 'missing';

export interface VersionDetails {
  runtime: { node: string; platform: string; uptimeSeconds: number };
  database: {
    managed: 'container' | 'external';
    connected: boolean;
    postgres: string | null;
    pgvector: string | null;
  };
  /** failed: the last download of a file failed or the file on disk doesn't match; retryAt: the next automatic attempt. */
  models: { state: ModelsState; ready: number; total: number; retryAt?: string };
  features: {
    /** python-missing: no Python with Essentia (NORSONA_PYTHON); analysis would store simulated features. */
    analysis: { available: boolean; reason?: 'python-missing' | 'models-missing' | 'models-downloading' };
    ffmpeg: ToolCheck;
    llm: { configured: boolean };
    providers: Record<ProviderName, ProviderStatus & { configured: boolean }>;
  };
}

export interface VersionInfo extends BuildInfo {
  name: 'Norsona';
  apiVersion: string;
  /**
   * version: the newest schema migration in the database; known: the newest
   * this Norsona has; floor: the oldest a Norsona must know to use the
   * database (database/migrations.ts). Absent until the database is up.
   */
  schema?: { version: number; known: number; floor: number };
  details?: VersionDetails;
}

export interface VersionDeps {
  build: () => BuildInfo;
  managed: () => 'container' | 'external';
  isConnected: () => boolean;
  /** server_version and the vector extension's version, or null when the database can't answer. */
  databaseVersions: () => Promise<{ postgres: string | null; pgvector: string | null } | null>;
  models: () => Promise<{ files: number; ready: number; downloading: boolean; failed?: number; retryAt?: number | null }>;
  python: () => ToolCheck;
  ffmpeg: () => ToolCheck;
  llmConfigured: () => Promise<boolean>;
  providersConfigured: () => Promise<Record<ProviderName, boolean>>;
  uptimeSeconds?: () => number;
  now?: () => number;
  schema?: () => { version: number; known: number; floor: number } | null;
}

export const API_VERSION = '1.0';

export async function collectVersionInfo(deps: VersionDeps, { details }: { details: boolean }): Promise<VersionInfo> {
  const info: VersionInfo = { name: 'Norsona', ...deps.build(), apiVersion: API_VERSION };
  const schema = deps.schema?.();
  if (schema) info.schema = { version: schema.version, known: schema.known, floor: schema.floor };
  if (!details) return info;

  const connected = deps.isConnected();
  const [versions, models, llm, configured] = await Promise.all([
    connected ? deps.databaseVersions().catch(() => null) : Promise.resolve(null),
    deps.models(),
    deps.llmConfigured().catch(() => false),
    deps.providersConfigured().catch(() => Object.fromEntries(PROVIDERS.map(p => [p, false])) as Record<ProviderName, boolean>),
  ]);
  const modelsState: ModelsState = models.ready === models.files && models.files > 0
    ? 'ready'
    : models.downloading ? 'downloading' : (models.failed ?? 0) > 0 ? 'failed' : 'missing';
  const python = deps.python();
  const analysis: VersionDetails['features']['analysis'] = !python.available
    ? { available: false, reason: 'python-missing' }
    : modelsState === 'ready'
      ? { available: true }
      : { available: false, reason: modelsState === 'downloading' ? 'models-downloading' : 'models-missing' };
  const now = deps.now?.() ?? Date.now();

  info.details = {
    runtime: {
      node: process.versions.node,
      platform: `${process.platform}-${process.arch}`,
      uptimeSeconds: Math.round(deps.uptimeSeconds?.() ?? process.uptime()),
    },
    database: {
      managed: deps.managed(),
      connected,
      postgres: versions?.postgres ?? null,
      pgvector: versions?.pgvector ?? null,
    },
    models: {
      state: modelsState,
      ready: models.ready,
      total: models.files,
      ...(models.retryAt && modelsState !== 'ready' ? { retryAt: new Date(models.retryAt).toISOString() } : {}),
    },
    features: {
      analysis,
      ffmpeg: deps.ffmpeg(),
      llm: { configured: llm },
      providers: Object.fromEntries(
        PROVIDERS.map(p => [p, { configured: configured[p], ...providerStatus(p, now) }]),
      ) as VersionDetails['features']['providers'],
    },
  };
  return info;
}

// ─── Tool checks ────────────────────────────────────────────────────

const TOOL_CHECK_TTL_MS = 10 * 60_000;

/** Runs `command args` and reads a version from its output; remembered for ten minutes. */
export function toolCheck(command: () => string, args: string[], versionPattern: RegExp, { ttlMs = TOOL_CHECK_TTL_MS, now = Date.now, run = spawnSync } = {}) {
  let cached: { at: number; value: ToolCheck } | null = null;
  return (): ToolCheck => {
    if (cached && now() - cached.at < ttlMs) return cached.value;
    let value: ToolCheck = { available: false };
    try {
      const result = run(command(), args, { encoding: 'utf8', timeout: 5000 });
      if (result.status === 0) {
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
        const version = versionPattern.exec(output)?.[1];
        value = version ? { available: true, version } : { available: true };
      }
    } catch { /* not installed */ }
    cached = { at: now(), value };
    return value;
  };
}
