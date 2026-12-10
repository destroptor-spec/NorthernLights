import { watchdogTick, type WatchdogDeps } from './databaseWatchdog';

function deps(overrides: Partial<WatchdogDeps> & { results?: boolean[] } = {}) {
  const results = [...(overrides.results ?? [])];
  return {
    isConnected: () => true,
    isReconnecting: () => false,
    probe: jest.fn(async () => ({ ok: results.length ? results.shift()! : true })),
    markDown: jest.fn(),
    reconnect: jest.fn(),
    ...overrides,
  };
}

describe('database watchdog', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  it('marks the database down and reconnects after three failed probes in a row', async () => {
    const d = deps({ results: [false, false, false] });
    let failures = 0;
    failures = await watchdogTick(d, failures);
    failures = await watchdogTick(d, failures);
    expect(d.markDown).not.toHaveBeenCalled();
    failures = await watchdogTick(d, failures);
    expect(d.markDown).toHaveBeenCalledTimes(1);
    expect(d.reconnect).toHaveBeenCalledTimes(1);
    expect(failures).toBe(0);
  });

  it('forgets failures once a probe answers: one or two slow answers are not an outage', async () => {
    const d = deps({ results: [false, false, true, false, false] });
    let failures = 0;
    for (let i = 0; i < 5; i++) failures = await watchdogTick(d, failures);
    expect(failures).toBe(2);
    expect(d.markDown).not.toHaveBeenCalled();
  });

  it('leaves it to the reconnect loop while not connected or already reconnecting', async () => {
    for (const d of [deps({ isConnected: () => false }), deps({ isReconnecting: () => true })]) {
      expect(await watchdogTick(d, 2)).toBe(0);
      expect(d.probe).not.toHaveBeenCalled();
      expect(d.markDown).not.toHaveBeenCalled();
    }
  });
});
