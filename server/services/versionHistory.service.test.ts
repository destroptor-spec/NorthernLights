import { nextVersionRecord, parseVersionRecord, recordRunningVersion, type VersionRecord, type VersionStore } from './versionHistory.service';

const build = (version: string, commit: string | null = null) => ({ version, commit, buildDate: null });
const NOW = new Date('2026-12-12T10:00:00Z');

function memoryStore(initial: unknown = null): VersionStore & { value: unknown; writes: number } {
  const store = {
    value: initial,
    writes: 0,
    async get() { return store.value; },
    async set(record: VersionRecord) { store.value = JSON.parse(JSON.stringify(record)); store.writes++; },
  };
  return store;
}

describe('nextVersionRecord', () => {
  it('records the first build it sees, with nothing before it', () => {
    expect(nextVersionRecord(null, build('1.0.0', 'abc1234def56'), NOW)).toEqual({
      version: '1.0.0', commit: 'abc1234def56', since: NOW.toISOString(),
    });
  });

  it('writes nothing when the same build starts again', () => {
    const stored = { version: '1.0.0', commit: 'abc1234def56', since: '2026-12-01T00:00:00.000Z' };
    expect(nextVersionRecord(stored, build('1.0.0', 'abc1234def56'), NOW)).toBeNull();
  });

  it('keeps the old build as previous when the version changes', () => {
    const stored = { version: '1.0.0', commit: 'abc1234def56', since: '2026-12-01T00:00:00.000Z', previous: { version: '0.9.0', commit: null } };
    expect(nextVersionRecord(stored, build('1.0.1', 'fed4321cba98'), NOW)).toEqual({
      version: '1.0.1', commit: 'fed4321cba98', since: NOW.toISOString(),
      previous: { version: '1.0.0', commit: 'abc1234def56' },
    });
  });

  it('counts a new commit of the same version as another build (a checkout)', () => {
    const stored = { version: '1.0.0', commit: 'aaaaaaa', since: '2026-12-01T00:00:00.000Z' };
    expect(nextVersionRecord(stored, build('1.0.0', 'bbbbbbb'), NOW)?.previous).toEqual({ version: '1.0.0', commit: 'aaaaaaa' });
  });

  it('starts over from a record it cannot read', () => {
    expect(nextVersionRecord({ version: 3 }, build('1.0.0'), NOW)).toEqual({ version: '1.0.0', commit: null, since: NOW.toISOString() });
    expect(parseVersionRecord({ version: '1.0.0', since: 'yesterday' })).toBeNull();
  });
});

describe('recordRunningVersion', () => {
  it('writes once per new build and returns what is stored', async () => {
    const store = memoryStore();
    await recordRunningVersion(build('1.0.0', 'abc1234'), { store, now: NOW });
    const again = await recordRunningVersion(build('1.0.0', 'abc1234'), { store, now: new Date('2026-12-13T00:00:00Z') });
    expect(store.writes).toBe(1);
    expect(again).toEqual({ version: '1.0.0', commit: 'abc1234', since: NOW.toISOString() });

    const updated = await recordRunningVersion(build('1.0.1', 'def5678'), { store, now: new Date('2026-12-14T00:00:00Z') });
    expect(store.writes).toBe(2);
    expect(updated).toEqual({
      version: '1.0.1', commit: 'def5678', since: '2026-12-14T00:00:00.000Z', previous: { version: '1.0.0', commit: 'abc1234' },
    });
  });
});
