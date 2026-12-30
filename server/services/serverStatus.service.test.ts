import { checkReadiness, collectVersionInfo, toolCheck, PROVIDERS, type ReadinessDeps, type VersionDeps } from './serverStatus.service';
import { resetProviderHealth, noteProviderTrouble } from './providerHealth';

const dirs = () => [
  { dir: '/data/art-cache', setting: 'ART_CACHE_DIR', required: true },
  { dir: '/cache', setting: 'NORSONA_CACHE_DIR', required: true },
  { dir: '/data/logs', setting: 'LOG_DIR', required: false },
];

function readiness(overrides: Partial<ReadinessDeps> = {}) {
  return checkReadiness({
    isConnected: () => true,
    isConnecting: () => false,
    probe: async () => ({ ok: true, latencyMs: 1 }),
    dirs,
    isWritable: () => true,
    ...overrides,
  });
}

describe('checkReadiness', () => {
  it('is ready when the database answers, the schema is set up and the folders are writable', async () => {
    expect(await readiness()).toEqual({
      ready: true,
      checks: { database: 'ok', schema: 'ok', folders: { ok: true, notWritable: [] } },
    });
  });

  it('is not ready while connecting, after the connection is lost, or when a probe fails', async () => {
    expect((await readiness({ isConnected: () => false, isConnecting: () => true })).checks).toMatchObject({ database: 'connecting', schema: 'pending' });
    expect((await readiness({ isConnected: () => false })).checks.database).toBe('unreachable');
    const probeFails = await readiness({ probe: async () => ({ ok: false, latencyMs: 2000, error: 'no answer within 2000ms' }) });
    expect(probeFails.ready).toBe(false);
    expect(probeFails.checks.database).toBe('unreachable');
    expect(JSON.stringify(probeFails)).not.toContain('no answer');
  });

  it('says the database is unsupported, naming only the extensions, while it lacks one', async () => {
    const r = await readiness({ isConnected: () => false, isConnecting: () => true, unsupportedExtensions: () => ['vector'] });
    expect(r).toEqual({
      ready: false,
      checks: { database: 'unsupported', extensions: ['vector'], schema: 'pending', folders: { ok: true, notWritable: [] } },
    });
    // Once connected the old answer no longer counts.
    expect((await readiness({ unsupportedExtensions: () => ['vector'] })).checks).not.toHaveProperty('extensions');
  });

  it('says the database answered but its schema stopped the start-up', async () => {
    const failed = await readiness({ isConnected: () => false, isConnecting: () => true, schemaProblem: () => 'failed' });
    expect(failed).toEqual({ ready: false, checks: { database: 'ok', schema: 'failed', folders: { ok: true, notWritable: [] } } });
    const tooNew = await readiness({ isConnected: () => false, schemaProblem: () => 'too-new' });
    expect(tooNew.checks).toMatchObject({ database: 'ok', schema: 'too-new' });
    expect(tooNew.ready).toBe(false);
  });

  it('is never ready again once the server is stopping', async () => {
    expect(await readiness({ isStopping: () => true })).toMatchObject({ ready: false, stopping: true, checks: { database: 'ok' } });
  });

  it('names the setting of a required folder it cannot write, never the path; optional folders do not count', async () => {
    const result = await readiness({ isWritable: dir => dir !== '/cache' && dir !== '/data/logs' });
    expect(result.ready).toBe(false);
    expect(result.checks.folders).toEqual({ ok: false, notWritable: ['NORSONA_CACHE_DIR'] });
    expect(JSON.stringify(result)).not.toContain('/cache');
  });
});

function versionDeps(overrides: Partial<VersionDeps> = {}): VersionDeps {
  return {
    build: () => ({ version: '1.0.0', commit: 'abc1234', buildDate: null }),
    managed: () => 'external',
    isConnected: () => true,
    databaseVersions: async () => ({ postgres: '16.4 (Debian 16.4-1.pgdg120+2)', pgvector: '0.8.0' }),
    models: async () => ({ files: 11, ready: 11, downloading: false }),
    python: () => ({ available: true, version: '3.13.5' }),
    ffmpeg: () => ({ available: true, version: '7.1.1' }),
    llmConfigured: async () => false,
    providersConfigured: async () => Object.fromEntries(PROVIDERS.map(p => [p, p === 'genius'])) as Record<typeof PROVIDERS[number], boolean>,
    uptimeSeconds: () => 42.4,
    ...overrides,
  };
}

describe('collectVersionInfo', () => {
  beforeEach(() => resetProviderHealth());

  it('gives anyone the version, commit and build date only', async () => {
    const databaseVersions = jest.fn();
    expect(await collectVersionInfo(versionDeps({ databaseVersions }), { details: false })).toEqual({
      name: 'Norsona', version: '1.0.0', commit: 'abc1234', buildDate: null, apiVersion: '1.0',
    });
    expect(databaseVersions).not.toHaveBeenCalled();
  });

  it('gives anyone the schema version and bounds once the database is up', async () => {
    const schema = () => ({ version: 3, known: 3, floor: 2 });
    expect(await collectVersionInfo(versionDeps({ schema }), { details: false })).toMatchObject({ schema: { version: 3, known: 3, floor: 2 } });
    expect(await collectVersionInfo(versionDeps({ schema: () => null }), { details: false })).not.toHaveProperty('schema');
  });

  it('adds runtime, database, models and features for an admin', async () => {
    noteProviderTrouble('genius', 'failing');
    const info = await collectVersionInfo(versionDeps(), { details: true });
    expect(info.details).toMatchObject({
      runtime: { node: process.versions.node, uptimeSeconds: 42 },
      database: { managed: 'external', connected: true, postgres: '16.4 (Debian 16.4-1.pgdg120+2)', pgvector: '0.8.0' },
      models: { state: 'ready', ready: 11, total: 11 },
      features: {
        analysis: { available: true },
        ffmpeg: { available: true, version: '7.1.1' },
        llm: { configured: false },
      },
    });
    expect(info.details!.features.providers.genius).toEqual({ configured: true, status: 'failing', lastFailureAt: expect.any(String) });
    expect(info.details!.features.providers.lastfm).toEqual({ configured: false, status: 'ok' });
  });

  it('says why analysis is off', async () => {
    const reason = async (overrides: Partial<VersionDeps>) => (await collectVersionInfo(versionDeps(overrides), { details: true })).details!.features.analysis;
    expect(await reason({ python: () => ({ available: false }) })).toEqual({ available: false, reason: 'python-missing' });
    expect(await reason({ models: async () => ({ files: 11, ready: 4, downloading: true }) })).toEqual({ available: false, reason: 'models-downloading' });
    expect(await reason({ models: async () => ({ files: 11, ready: 0, downloading: false }) })).toEqual({ available: false, reason: 'models-missing' });
    expect(await reason({ models: async () => ({ files: 11, ready: 10, downloading: false, failed: 1 }) })).toEqual({ available: false, reason: 'models-missing' });
  });

  it('reports a failed model download and when it is tried again', async () => {
    const retryAt = Date.UTC(2026, 11, 8, 15, 0);
    const models = async (m: Awaited<ReturnType<VersionDeps['models']>>) =>
      (await collectVersionInfo(versionDeps({ models: async () => m }), { details: true })).details!.models;
    expect(await models({ files: 11, ready: 3, downloading: false, failed: 8, retryAt }))
      .toEqual({ state: 'failed', ready: 3, total: 11, retryAt: '2026-12-08T15:00:00.000Z' });
    expect(await models({ files: 11, ready: 3, downloading: true, failed: 8, retryAt: null }))
      .toEqual({ state: 'downloading', ready: 3, total: 11 });
    expect(await models({ files: 11, ready: 11, downloading: false, failed: 0, retryAt }))
      .toEqual({ state: 'ready', ready: 11, total: 11 });
  });

  it('leaves the database versions out while it is down, and survives failing lookups', async () => {
    const databaseVersions = jest.fn();
    const down = await collectVersionInfo(versionDeps({ isConnected: () => false, databaseVersions }), { details: true });
    expect(down.details!.database).toEqual({ managed: 'external', connected: false, postgres: null, pgvector: null });
    expect(databaseVersions).not.toHaveBeenCalled();
    const failing = await collectVersionInfo(versionDeps({
      databaseVersions: async () => { throw new Error('boom'); },
      llmConfigured: async () => { throw new Error('boom'); },
      providersConfigured: async () => { throw new Error('boom'); },
    }), { details: true });
    expect(failing.details!.database.postgres).toBeNull();
    expect(failing.details!.features.llm.configured).toBe(false);
    expect(failing.details!.features.providers.genius.configured).toBe(false);
  });
});

describe('toolCheck', () => {
  it('reads the version, remembers the answer for a while, and reports a missing tool', () => {
    let now = 0;
    const run = jest.fn((): any => ({ status: 0, stdout: 'ffmpeg version 7.1.1 Copyright (c) 2000-2025', stderr: '' }));
    const check = toolCheck(() => 'ffmpeg', ['-version'], /ffmpeg version n?(\d+(?:\.\d+)*)/, { now: () => now, ttlMs: 1000, run: run as any });
    expect(check()).toEqual({ available: true, version: '7.1.1' });
    expect(check()).toEqual({ available: true, version: '7.1.1' });
    expect(run).toHaveBeenCalledTimes(1);
    now = 1000;
    run.mockReturnValueOnce({ status: null, error: Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }) });
    expect(check()).toEqual({ available: false });
  });
});
