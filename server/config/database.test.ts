/**
 * @jest-environment node
 *
 * NORSONA_DB_MANAGED=external (PKG-04): Norsona only connects to the database.
 * No container CLI is looked for or run, the container routes refuse, the
 * recovery token isn't accepted, and dumps go over the network.
 */
import type { Request, Response } from 'express';
import { databaseManagementFromEnv } from './database';

describe('databaseManagementFromEnv', () => {
  it('defaults to Norsona managing its container, as before', () => {
    expect(databaseManagementFromEnv({})).toEqual({ mode: 'container' });
    expect(databaseManagementFromEnv({ NORSONA_DB_MANAGED: ' Container ' })).toEqual({ mode: 'container' });
  });

  it('reads external', () => {
    expect(databaseManagementFromEnv({ NORSONA_DB_MANAGED: 'EXTERNAL' })).toEqual({ mode: 'external' });
  });

  it('treats a typo as external, with an error that stops the server', () => {
    expect(databaseManagementFromEnv({ NORSONA_DB_MANAGED: 'extrenal' })).toEqual({
      mode: 'external',
      error: expect.stringContaining('"extrenal"'),
    });
  });
});

/** Loads a module fresh with NORSONA_DB_MANAGED=external and child_process/fs spies. */
function loadExternal<T>(load: () => T) {
  const spawn = jest.fn();
  const execSync = jest.fn();
  const spawnSync = jest.fn(() => ({ status: 0, stdout: 'pg_dump (PostgreSQL) 16.4' }));
  let mod!: T;
  const previous = process.env.NORSONA_DB_MANAGED;
  process.env.NORSONA_DB_MANAGED = 'external';
  try {
    jest.isolateModules(() => {
      jest.doMock('child_process', () => ({ ...jest.requireActual('child_process'), spawn, execSync, spawnSync }));
      mod = load();
    });
  } finally {
    if (previous === undefined) delete process.env.NORSONA_DB_MANAGED;
    else process.env.NORSONA_DB_MANAGED = previous;
  }
  return { mod, spawn, execSync, spawnSync };
}

describe('external database: no container CLI', () => {
  afterEach(() => jest.dontMock('child_process'));

  it('never looks for or runs podman or docker', async () => {
    const accessSync = jest.spyOn(require('fs'), 'accessSync');
    const { mod, spawn, execSync } = loadExternal(() => require('../services/containerControl.service') as typeof import('../services/containerControl.service'));
    expect(mod.getContainerRuntime()).toBeNull();
    const status = await mod.getContainerStatus('music-postgres');
    expect(status.status).toBe('error');
    expect(await mod.startContainer('music-postgres')).toMatchObject({ status: 'error' });
    mod.startHealthMonitoring(10);
    await new Promise(resolve => setTimeout(resolve, 30));
    mod.stopHealthMonitoring();
    expect(spawn).not.toHaveBeenCalled();
    expect(execSync).not.toHaveBeenCalled();
    expect(accessSync.mock.calls.filter(([file]) => /podman|docker/.test(String(file)))).toEqual([]);
    accessSync.mockRestore();
  });

  it('dumps with the host pg_dump over the network, or says pg_dump is missing', async () => {
    const { mod, spawnSync } = loadExternal(() => require('../services/databaseExport.service') as typeof import('../services/databaseExport.service'));
    const planned = await mod.planDump();
    expect(planned.plan).toMatchObject({ method: 'host', command: 'pg_dump' });
    expect(planned.plan!.args).toEqual(expect.arrayContaining(['-h', '-p']));
    spawnSync.mockReturnValueOnce({ status: 1, stdout: '' });
    const missing = await mod.planDump();
    expect(missing).toEqual({ plan: null, reason: expect.stringMatching(/^No pg_dump on this host/) });
  });

  it('restores with the host pg_restore', async () => {
    const { mod } = loadExternal(() => require('../services/databaseImport.service') as typeof import('../services/databaseImport.service'));
    const planned = await mod.planRestore('musicdb_import', '/data/backups/x.dump');
    expect(planned.plan).toMatchObject({ method: 'host', command: 'pg_restore' });
  });
});

describe('external database: admin routes', () => {
  afterEach(() => jest.dontMock('child_process'));

  const loadRouter = () => loadExternal(() => {
    jest.doMock('music-metadata', () => ({}), { virtual: true });
    jest.doMock('../database', () => ({ initDB: jest.fn(), getPoolStats: jest.fn(() => ({})) }));
    return require('../routes/admin.routes').default;
  });
  const handlersFor = (router: any, method: string, routePath: string) =>
    router.stack.find((l: any) => l.route?.path === routePath && l.route.stack.some((h: any) => h.method === method)).route.stack.map((h: any) => h.handle);
  const response = () => {
    const res: any = {};
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
  };

  it.each(['/db/start', '/db/stop', '/db/create', '/db/recreate'])('POST %s refuses with 409 once signed in', (routePath) => {
    const { mod: router, spawn } = loadRouter();
    const handlers = handlersFor(router, 'post', routePath);
    // The guard sits right before the route's own handler, after rate limit and sign-in.
    const guard = handlers[handlers.length - 2];
    const res = response();
    const next = jest.fn();
    guard({} as Request, res as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'DB_EXTERNALLY_MANAGED' }));
    expect(spawn).not.toHaveBeenCalled();
  });

  it('GET /db/status reports the connection, not a container', async () => {
    const { mod: router, spawn } = loadRouter();
    const handlers = handlersFor(router, 'get', '/db/status');
    const res = response();
    await handlers[handlers.length - 1]({} as Request, res as Response, jest.fn());
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ managed: 'external', status: expect.stringMatching(/^(running|unreachable)$/) }));
    expect(spawn).not.toHaveBeenCalled();
  });

  it('does not accept the recovery token while the database is down', async () => {
    const previous = process.env.NORSONA_DB_RECOVERY_TOKEN;
    process.env.NORSONA_DB_RECOVERY_TOKEN = 'recovery-token-for-test';
    try {
      const { mod: router } = loadRouter();
      const handlers = handlersFor(router, 'get', '/db/status');
      const auth = handlers[handlers.length - 2];
      const res = response();
      const next = jest.fn();
      await auth({ headers: {}, query: {}, get: (name: string) => (name === 'x-norsona-recovery-token' ? 'recovery-token-for-test' : undefined) } as unknown as Request, res as Response, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ error: expect.stringContaining('managed outside Norsona') });
    } finally {
      if (previous === undefined) delete process.env.NORSONA_DB_RECOVERY_TOKEN;
      else process.env.NORSONA_DB_RECOVERY_TOKEN = previous;
    }
  });
});
