/**
 * @jest-environment node
 *
 * Graceful shutdown (M1-4). Each test loads a fresh copy of the module: the
 * shutdown signal can only fire once per process.
 */
import { EventEmitter } from 'events';
import { spawn } from 'child_process';

type ShutdownModule = typeof import('./shutdown');

function fresh(): ShutdownModule {
  let mod!: ShutdownModule;
  jest.isolateModules(() => { mod = require('./shutdown'); });
  return mod;
}

const quiet = () => {};

describe('shutdown', () => {
  it('runs the phases in order, steps of one phase together, then exits 0', async () => {
    const s = fresh();
    const order: string[] = [];
    s.onShutdown('db', 'database', () => { order.push('database'); });
    s.onShutdown('jobs', 'jobs', () => { order.push(`jobs:${s.isShuttingDown()}`); });
    s.onShutdown('intake', 'intake', async () => { await new Promise(r => setTimeout(r, 20)); order.push('intake'); });
    s.onShutdown('streams', 'streams', () => { order.push('streams'); });
    const exit = jest.fn();
    await s.shutdown('SIGTERM', { exit, log: quiet });
    expect(order).toEqual(['intake', 'streams', 'jobs:true', 'database']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('runs once, however often it is asked', async () => {
    const s = fresh();
    const step = jest.fn();
    s.onShutdown('step', 'jobs', step);
    const exit = jest.fn();
    await Promise.all([s.shutdown('SIGTERM', { exit, log: quiet }), s.shutdown('SIGINT', { exit, log: quiet })]);
    expect(step).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('goes on past a step that hangs or throws', async () => {
    const s = fresh();
    const after = jest.fn();
    s.onShutdown('hangs', 'jobs', () => new Promise(() => {}), 30);
    s.onShutdown('throws', 'jobs', () => { throw new Error('boom'); });
    s.onShutdown('after', 'database', after);
    const log = jest.fn();
    await s.shutdown('SIGTERM', { exit: jest.fn(), log });
    expect(after).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"hangs" took longer than 30 ms'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"throws" failed: boom'));
  });

  it('exits at the deadline whatever is still running', async () => {
    const s = fresh();
    s.onShutdown('slow', 'jobs', () => new Promise(r => setTimeout(r, 500)), 1_000);
    const exit = jest.fn();
    void s.shutdown('SIGTERM', { exit, log: quiet, deadlineMs: 50 });
    await new Promise(r => setTimeout(r, 100));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('ends event streams, and ends a stream opened after shutdown began at once', async () => {
    const s = fresh();
    const stream = () => Object.assign(new EventEmitter(), { end: jest.fn() }) as any;
    const open = stream();
    const closedByClient = stream();
    s.trackStream(open);
    s.trackStream(closedByClient);
    closedByClient.emit('close');
    await s.shutdown('SIGTERM', { exit: jest.fn(), log: quiet });
    expect(open.end).toHaveBeenCalled();
    expect(closedByClient.end).not.toHaveBeenCalled();
    const late = stream();
    s.trackStream(late);
    expect(late.end).toHaveBeenCalled();
  });

  it('stops the HTTP server: no new connections, a grace for requests, then the rest closed', async () => {
    const s = fresh();
    const server = Object.assign(new EventEmitter(), {
      close: jest.fn((done: () => void) => setTimeout(done, 1_000)),
      closeIdleConnections: jest.fn(),
      closeAllConnections: jest.fn(),
    });
    s.shutdownHttpServer(server as any, 20);
    const started = Date.now();
    await s.shutdown('SIGTERM', { exit: jest.fn(), log: quiet });
    expect(server.close).toHaveBeenCalled();
    expect(server.closeIdleConnections).toHaveBeenCalled();
    expect(server.closeAllConnections).toHaveBeenCalled();
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('installShutdownHandlers', () => {
  function fakeProcess() {
    return Object.assign(new EventEmitter(), { exit: jest.fn(), kill: jest.fn(), pid: 4242 }) as unknown as NodeJS.Process & { exit: jest.Mock };
  }

  it('shuts down on SIGTERM and exits at once on a second signal', async () => {
    const s = fresh();
    const proc = fakeProcess();
    const step = jest.fn(() => new Promise(r => setTimeout(r, 50)));
    s.onShutdown('step', 'jobs', step);
    const log = jest.spyOn(console, 'log').mockImplementation(quiet);
    s.installShutdownHandlers(proc, quiet);
    proc.emit('SIGTERM');
    expect(s.isShuttingDown()).toBe(true);
    await new Promise(r => setTimeout(r, 10)); // steps start after the earlier phases
    expect(step).toHaveBeenCalled();
    proc.emit('SIGINT');
    expect(proc.exit).toHaveBeenCalledWith(1);
    log.mockRestore();
  });

  it('logs a stray promise rejection and keeps running', () => {
    const s = fresh();
    const proc = fakeProcess();
    const log = jest.fn();
    s.installShutdownHandlers(proc, log);
    proc.emit('unhandledRejection', new Error('relation "system_settings" does not exist'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Unhandled promise rejection: Error: relation "system_settings" does not exist'));
    expect(s.isShuttingDown()).toBe(false);
    expect(proc.exit).not.toHaveBeenCalled();
  });
});

describe('reaping child processes', () => {
  const alive = (pid: number) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  const waitUntil = async (check: () => boolean, ms = 3_000) => {
    const until = Date.now() + ms;
    while (!check() && Date.now() < until) await new Promise(r => setTimeout(r, 25));
    return check();
  };

  it('kills tracked children, every worker pool and the workers\' descendants', async () => {
    const fs = require('fs') as typeof import('fs');
    const os = require('os') as typeof import('os');
    const path = require('path') as typeof import('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-shutdown-'));
    // A worker that, given a job, starts a long-running descendant (as an
    // analysis worker starts extractor.py) and never answers.
    const worker = path.join(dir, 'worker.ts');
    const pidFile = path.join(dir, 'grandchild.pid');
    fs.writeFileSync(worker, `
      import { spawn } from 'child_process';
      import fs from 'fs';
      process.stdin.on('data', () => {
        const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(sleeper.pid));
      });
    `);

    let s!: ShutdownModule;
    let pools!: typeof import('./workers/processPool');
    jest.isolateModules(() => {
      s = require('./shutdown');
      pools = require('./workers/processPool');
    });
    const pool = new pools.ChildProcessPool(worker, 1);
    await pool.init();
    const job = pool.runJob({ id: 'track-1', payload: { id: 'track-1' } });
    expect(await waitUntil(() => fs.existsSync(pidFile), 10_000)).toBe(true);
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
    const tracked = s.trackChild(spawn('sleep', ['60'], { stdio: 'ignore' }));
    expect(alive(grandchild)).toBe(true);
    expect(pools.livePoolCount()).toBe(1);
    expect(s.trackedChildCount()).toBe(1);

    const started = Date.now();
    await s.shutdown('SIGTERM', { exit: jest.fn(), log: quiet });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(await job).toEqual({ id: 'track-1', error: 'Worker pool terminated' });
    expect(await waitUntil(() => !alive(grandchild))).toBe(true);
    expect(await waitUntil(() => tracked.exitCode !== null || tracked.signalCode !== null)).toBe(true);
    expect(pools.livePoolCount()).toBe(0);

    // A pool made after shutdown began never starts a worker.
    const late = new pools.ChildProcessPool(worker, 2);
    await late.init();
    expect(late.getWorkerCount()).toBe(0);
    expect(await late.runJob({ id: 'x', payload: {} })).toEqual({ id: 'x', error: 'Worker pool terminated' });
    fs.rmSync(dir, { recursive: true, force: true });
  }, 20_000);
});
