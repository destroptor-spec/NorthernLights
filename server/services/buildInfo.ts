/**
 * Which build of Norsona is running (PKG-08, /api/version).
 *
 *   version    package.json
 *   commit     NORSONA_COMMIT, else build-info.json, else `git rev-parse` in a
 *              checkout, else null
 *   buildDate  NORSONA_BUILD_DATE, else build-info.json, else null
 *
 * An image has no git, so the image build writes build-info.json
 * ({ "commit": "...", "buildDate": "..." }) next to package.json (M2-1).
 * Read once: none of it changes while the process runs.
 */
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { APP_ROOT } from '../config/appRoot';

export interface BuildInfo {
  version: string;
  commit: string | null;
  buildDate: string | null;
}

interface BuildInfoSources {
  env?: NodeJS.ProcessEnv;
  appRoot?: string;
  readFile?: (file: string) => string;
  gitCommit?: (appRoot: string) => string | null;
}

const COMMIT = /^[0-9a-f]{7,40}$/;

function readJson(readFile: (file: string) => string, file: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(readFile(file));
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function gitCommitIn(appRoot: string): string | null {
  const git = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: appRoot, encoding: 'utf8', timeout: 5000 });
  const commit = (git.stdout || '').trim().toLowerCase();
  return git.status === 0 && COMMIT.test(commit) ? commit : null;
}

/** A date the build tools wrote, as an ISO timestamp; anything else is dropped. */
function isoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value.trim());
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function commitFrom(value: unknown): string | null {
  const commit = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return COMMIT.test(commit) ? commit.slice(0, 12) : null;
}

export function readBuildInfo({
  env = process.env,
  appRoot = APP_ROOT,
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  gitCommit = gitCommitIn,
}: BuildInfoSources = {}): BuildInfo {
  const pkg = readJson(readFile, path.join(appRoot, 'package.json'));
  const built = readJson(readFile, path.join(appRoot, 'build-info.json'));
  const version = typeof pkg?.version === 'string' ? pkg.version : 'unknown';
  const commit = commitFrom(env.NORSONA_COMMIT) ?? commitFrom(built?.commit) ?? gitCommit(appRoot);
  const buildDate = isoDate(env.NORSONA_BUILD_DATE) ?? isoDate(built?.buildDate);
  return { version, commit, buildDate };
}

let cached: BuildInfo | null = null;

export function buildInfo(): BuildInfo {
  if (!cached) cached = readBuildInfo();
  return cached;
}
