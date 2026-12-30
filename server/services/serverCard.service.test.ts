import { collectServerCard, type ServerCardDeps } from './serverCard.service';
import type { VersionInfo } from './serverStatus.service';

const version: VersionInfo = { name: 'Norsona', version: '1.0.1', commit: 'def5678', buildDate: null, apiVersion: '1.0' };
const schedule = { enabled: true, hour: 3, failing: false, lastError: null, lastFailureAt: null };

function deps(overrides: Partial<ServerCardDeps> = {}): ServerCardDeps {
  return {
    version: async () => version,
    container: () => true,
    versionRecord: async () => ({ version: '1.0.1', commit: 'def5678', since: '2026-12-14T00:00:00.000Z', previous: { version: '1.0.0', commit: 'abc1234' } }),
    exports: () => [
      { name: 'aurora-b.dump', label: 'pre-update', createdAt: '2026-12-14T00:00:00.000Z' },
      { name: 'aurora-a.dump', label: 'scheduled', createdAt: '2026-12-13T03:00:00.000Z' },
    ],
    schedule: async () => schedule,
    update: async () => ({ enabled: true, disabledByEnvironment: false, checkedAt: '2026-12-14T00:00:00.000Z', available: null, failed: false }),
    ...overrides,
  };
}

describe('collectServerCard', () => {
  it('reports the build before this one, the newest backup and the schedule', async () => {
    const card = await collectServerCard(deps());
    expect(card).toMatchObject({
      version: '1.0.1',
      container: true,
      updatedFrom: { version: '1.0.0', commit: 'abc1234', at: '2026-12-14T00:00:00.000Z' },
      backups: { last: { name: 'aurora-b.dump', label: 'pre-update', createdAt: '2026-12-14T00:00:00.000Z' }, schedule },
    });
  });

  it("ignores a record that belongs to another build (this one hasn't recorded itself yet)", async () => {
    const card = await collectServerCard(deps({
      versionRecord: async () => ({ version: '1.0.0', commit: 'abc1234', since: '2026-12-01T00:00:00.000Z', previous: { version: '0.9.0', commit: null } }),
    }));
    expect(card.updatedFrom).toBeNull();
  });

  it('still answers when the database and the backups folder fail', async () => {
    const card = await collectServerCard(deps({
      versionRecord: async () => { throw new Error('no database'); },
      schedule: async () => { throw new Error('no database'); },
      exports: () => { throw new Error('EACCES'); },
      update: async () => { throw new Error('no database'); },
    }));
    expect(card).toMatchObject({ version: '1.0.1', updatedFrom: null, backups: { last: null, schedule: null }, update: null });
  });
});
