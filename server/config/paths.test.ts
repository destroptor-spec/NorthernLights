import fs from 'fs';
import os from 'os';
import path from 'path';
import { checkWritableDirs, describeDirProblem, pathsFromEnv, removeStaleDirs } from './paths';
import { applySecretFiles, SecretFileError } from './secretFiles';

const APP = '/opt/norsona';
const noVenv = { appRoot: APP, exists: () => false };

describe('pathsFromEnv', () => {
  it('keeps the checkout defaults when nothing is set', () => {
    const p = pathsFromEnv({}, noVenv);
    expect(p).toMatchObject({
      dataDir: null,
      artCacheDir: '/opt/norsona/art-cache',
      backupsDir: '/opt/norsona/backups',
      logDir: '/opt/norsona/logs',
      modelsDir: '/opt/norsona/server/models',
      cacheDir: os.tmpdir(),
      hlsDir: path.join(os.tmpdir(), 'nl-hls-streams'),
      adaptiveHlsDir: path.join(os.tmpdir(), 'nl-adaptive-hls-streams'),
      python: 'python3',
      postgresDataDir: '/opt/norsona/postgres-data',
    });
  });

  it('uses the checkout venv when it exists', () => {
    expect(pathsFromEnv({}, { appRoot: APP, exists: () => true }).python).toBe('/opt/norsona/.venv/bin/python3');
  });

  it('puts art cache, backups and logs under NORSONA_DATA_DIR', () => {
    const p = pathsFromEnv({ NORSONA_DATA_DIR: '/data', NORSONA_CACHE_DIR: '/cache', NORSONA_MODELS_DIR: '/models' }, noVenv);
    expect(p).toMatchObject({
      dataDir: '/data',
      artCacheDir: '/data/art-cache',
      backupsDir: '/data/backups',
      logDir: '/data/logs',
      modelsDir: '/models',
      hlsDir: '/cache/nl-hls-streams',
      adaptiveHlsDir: '/cache/nl-adaptive-hls-streams',
    });
  });

  it('lets each folder setting win over NORSONA_DATA_DIR', () => {
    const p = pathsFromEnv({ NORSONA_DATA_DIR: '/data', ART_CACHE_DIR: '/fast/art', DB_EXPORT_DIR: '/nas/backups', LOG_DIR: '/var/log/norsona' }, noVenv);
    expect([p.artCacheDir, p.backupsDir, p.logDir]).toEqual(['/fast/art', '/nas/backups', '/var/log/norsona']);
  });

  it('resolves relative values against the app folder, not the working directory', () => {
    const p = pathsFromEnv({ ART_CACHE_DIR: './art-cache', DB_DATA_DIR: 'pg', NORSONA_PYTHON: '.venv/bin/python3' }, noVenv);
    expect([p.artCacheDir, p.postgresDataDir, p.python]).toEqual(['/opt/norsona/art-cache', '/opt/norsona/pg', '/opt/norsona/.venv/bin/python3']);
  });

  it('looks a bare NORSONA_PYTHON up on PATH, and ignores blank values', () => {
    expect(pathsFromEnv({ NORSONA_PYTHON: 'python3.13' }, noVenv).python).toBe('python3.13');
    expect(pathsFromEnv({ ART_CACHE_DIR: '  ' }, noVenv).artCacheDir).toBe('/opt/norsona/art-cache');
  });
});

describe('checkWritableDirs and removeStaleDirs', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-paths-')); });
  afterEach(() => { fs.chmodSync(root, 0o700); fs.rmSync(root, { recursive: true, force: true }); });

  it('creates missing folders and reports the ones it cannot write', () => {
    const locked = path.join(root, 'locked');
    fs.mkdirSync(locked, { mode: 0o500 });
    const problems = checkWritableDirs([
      { dir: path.join(root, 'new', 'art'), setting: 'ART_CACHE_DIR', required: true },
      { dir: path.join(locked, 'models'), setting: 'NORSONA_MODELS_DIR', required: false },
    ]);
    expect(fs.existsSync(path.join(root, 'new', 'art'))).toBe(true);
    // Root ignores file modes; the check is only meaningful as a normal user.
    if (process.getuid?.() !== 0) {
      expect(problems).toEqual([expect.objectContaining({ setting: 'NORSONA_MODELS_DIR', required: false, error: 'EACCES' })]);
    }
    fs.chmodSync(locked, 0o700);
  });

  it('removes only session folders older than the limit', () => {
    const old = path.join(root, 'old');
    const fresh = path.join(root, 'fresh');
    fs.mkdirSync(old);
    fs.mkdirSync(fresh);
    fs.writeFileSync(path.join(root, 'a-file'), '');
    const hourAgo = (Date.now() - 60 * 60 * 1000) / 1000;
    fs.utimesSync(old, hourAgo, hourAgo);
    expect(removeStaleDirs(root, 30 * 60 * 1000)).toBe(1);
    expect(fs.readdirSync(root).sort()).toEqual(['a-file', 'fresh']);
    expect(removeStaleDirs(path.join(root, 'missing'), 1)).toBe(0);
  });
});

describe('describeDirProblem', () => {
  const problem = { dir: '/data/art-cache', setting: 'ART_CACHE_DIR', required: true, error: 'EACCES' };

  it('names the setting outside a container', () => {
    expect(describeDirProblem(problem, {}, 1000))
      .toBe("[Config] Can't write to /data/art-cache (EACCES). Set ART_CACHE_DIR to a writable folder.");
  });

  it('points at the volume in the image, not at a setting', () => {
    const env = { NORSONA_CONTAINER: '1' };
    const owner = describeDirProblem(problem, env, 1000);
    expect(owner).toContain('The volume belongs to another user than Norsona\'s (uid 1000)');
    expect(owner).toContain('Rootless Podman');
    expect(owner).not.toContain('ART_CACHE_DIR');
    expect(describeDirProblem({ ...problem, error: 'EROFS' }, env, 1000)).toContain('Mount a writable volume there');
    expect(describeDirProblem({ ...problem, error: 'ENOSPC' }, env, 1000)).toContain('Check the volume mounted there');
  });
});

describe('applySecretFiles', () => {
  it('reads a secret from its _FILE, without the trailing newline', () => {
    const env: NodeJS.ProcessEnv = { DB_PASSWORD_FILE: '/run/secrets/db' };
    expect(applySecretFiles(env, () => 's3cret\n')).toEqual(['DB_PASSWORD']);
    expect(env.DB_PASSWORD).toBe('s3cret');
  });

  it('keeps a value set directly', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const env: NodeJS.ProcessEnv = { DB_PASSWORD: 'direct', DB_PASSWORD_FILE: '/run/secrets/db' };
    expect(applySecretFiles(env, () => 'from-file')).toEqual([]);
    expect(env.DB_PASSWORD).toBe('direct');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('fails with the variable and file named when the file cannot be read', () => {
    const env: NodeJS.ProcessEnv = { JAMBASE_API_KEY_FILE: '/nope' };
    expect(() => applySecretFiles(env, () => { throw new Error('ENOENT'); })).toThrow(SecretFileError);
    expect(() => applySecretFiles(env, () => { throw new Error('ENOENT'); })).toThrow(/JAMBASE_API_KEY_FILE points to \/nope/);
  });

  it('ignores names it does not know', () => {
    const env: NodeJS.ProcessEnv = { SOMETHING_FILE: '/x' };
    expect(applySecretFiles(env, () => 'x')).toEqual([]);
    expect(env.SOMETHING).toBeUndefined();
  });
});
