/**
 * @jest-environment node
 */
import { checkSchedule, describeBackups, lastAttemptFailed, nextAtHour, nextRunAt, normalizeSchedule, RETRY_AFTER_MS, type BackupStatus, type ScheduleStore } from './backupSchedule.service';
import type { ExportManifest } from './databaseExport.service';

jest.mock('./containerControl.service', () => ({ getContainerRuntime: () => null, getContainerStatus: jest.fn() }));

// Local times: the schedule follows the server's time zone.
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi);
const daily3 = { enabled: true, hour: 3 };

function memoryStore(status: BackupStatus = {}, schedule = daily3) {
  const saved: BackupStatus[] = [];
  const store: ScheduleStore = {
    getSchedule: async () => schedule,
    getStatus: async () => saved[saved.length - 1] ?? status,
    setStatus: async (s) => { saved.push(s); },
  };
  return { store, saved };
}

const manifest = { name: 'norsona-20261211T020000Z-abc1234-scheduled.dump' } as ExportManifest;

describe('the schedule', () => {
  it('defaults to daily at 03:00 and refuses nonsense', () => {
    expect(normalizeSchedule(null)).toEqual({ enabled: true, hour: 3 });
    expect(normalizeSchedule({ enabled: false, hour: 22 })).toEqual({ enabled: false, hour: 22 });
    expect(normalizeSchedule({ enabled: 'yes', hour: 24 })).toEqual({ enabled: true, hour: 3 });
  });

  it('finds the next whole hour after a time, today or tomorrow', () => {
    expect(nextAtHour(at(2026, 12, 10, 1, 30), 3)).toEqual(at(2026, 12, 10, 3));
    expect(nextAtHour(at(2026, 12, 10, 3), 3)).toEqual(at(2026, 12, 11, 3));
    expect(nextAtHour(at(2026, 12, 10, 14), 3)).toEqual(at(2026, 12, 11, 3));
  });

  it('runs at the hour after the last attempt; a server that was down at that hour catches up at once', () => {
    const status = { lastAttemptAt: at(2026, 12, 9, 3).toISOString(), lastSuccessAt: at(2026, 12, 9, 3, 1).toISOString() };
    expect(nextRunAt(daily3, status, at(2026, 12, 10, 9))).toEqual(at(2026, 12, 10, 3));
  });

  it('on a database that never had one, waits for the hour after this server started', () => {
    expect(nextRunAt(daily3, {}, at(2026, 12, 10, 9))).toEqual(at(2026, 12, 11, 3));
  });

  it('tries a failed or unfinished export again an hour later', () => {
    const failed = { lastAttemptAt: at(2026, 12, 10, 3).toISOString(), lastFailureAt: at(2026, 12, 10, 3, 2).toISOString(), lastError: 'pg_dump exited with code 1' };
    expect(lastAttemptFailed(failed)).toBe(true);
    expect(nextRunAt(daily3, failed, at(2026, 12, 1, 0))!.getTime()).toBe(at(2026, 12, 10, 3).getTime() + RETRY_AFTER_MS);
    // A restart in the middle of an export leaves an attempt without an outcome.
    expect(lastAttemptFailed({ lastAttemptAt: at(2026, 12, 10, 3).toISOString(), lastSuccessAt: at(2026, 12, 9, 3).toISOString() })).toBe(true);
  });

  it('is never due when switched off', () => {
    expect(nextRunAt({ enabled: false, hour: 3 }, {}, at(2026, 12, 10, 9))).toBeNull();
  });

  it('reports failing only after a failure with no success since, and not while one runs', () => {
    const failed = { lastAttemptAt: at(2026, 12, 10, 3).toISOString(), lastFailureAt: at(2026, 12, 10, 3, 2).toISOString(), lastError: 'disk full' };
    expect(describeBackups(daily3, failed, at(2026, 12, 10, 1), false)).toMatchObject({ failing: true, lastError: 'disk full' });
    expect(describeBackups(daily3, failed, at(2026, 12, 10, 1), true).failing).toBe(false);
    expect(describeBackups(daily3, {}, at(2026, 12, 10, 1), false)).toMatchObject({ failing: false, lastSuccessAt: null, nextRunAt: at(2026, 12, 10, 3).toISOString() });
  });
});

describe('checkSchedule', () => {
  it('does nothing before the hour', async () => {
    const { store, saved } = memoryStore();
    const start = jest.fn();
    expect(await checkSchedule({ store, since: at(2026, 12, 10, 1), now: () => at(2026, 12, 10, 2, 50), start, isRunning: () => false })).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it('records the attempt, runs a scheduled export and records its success', async () => {
    const { store, saved } = memoryStore();
    let run: (() => Promise<ExportManifest>) | null = null;
    const started = await checkSchedule({
      store, since: at(2026, 12, 10, 1), now: () => at(2026, 12, 10, 3, 5), isRunning: () => false,
      start: (r) => { run = r; }, exporter: async () => manifest, log: () => {},
    });
    expect(started).toBe(true);
    expect(saved[0]).toEqual({ lastAttemptAt: at(2026, 12, 10, 3, 5).toISOString() });
    await run!();
    expect(saved[1]).toMatchObject({ lastAttemptAt: saved[0].lastAttemptAt, lastSuccessName: manifest.name });
    expect(lastAttemptFailed(saved[1])).toBe(false);
  });

  it('records a failure with its reason, and keeps the last success', async () => {
    const previous = { lastAttemptAt: at(2026, 12, 9, 3).toISOString(), lastSuccessAt: at(2026, 12, 9, 3, 1).toISOString(), lastSuccessName: 'yesterday.dump' };
    const { store, saved } = memoryStore(previous);
    let run: (() => Promise<ExportManifest>) | null = null;
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    await checkSchedule({ store, since: at(2026, 12, 10, 1), now: () => at(2026, 12, 10, 3), isRunning: () => false, start: (r) => { run = r; }, exporter: async () => { throw new Error('No pg_dump on this host.'); } });
    await expect(run!()).rejects.toThrow('No pg_dump');
    expect(saved[1]).toMatchObject({ lastSuccessName: 'yesterday.dump', lastError: 'No pg_dump on this host.' });
    expect(describeBackups(daily3, saved[1], at(2026, 12, 10, 1), false).failing).toBe(true);
    errors.mockRestore();
  });

  it('leaves a running export alone', async () => {
    const { store } = memoryStore();
    const start = jest.fn();
    expect(await checkSchedule({ store, since: at(2026, 12, 10, 1), now: () => at(2026, 12, 10, 4), start, isRunning: () => true })).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
});
