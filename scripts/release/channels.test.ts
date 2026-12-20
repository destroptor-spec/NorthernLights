/** @jest-environment node */
import { compareReleaseVersions, formatReleaseVersion, parseReleaseVersion } from '../../shared/releaseVersion';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { plan, parse, compare } = require('./channels.cjs');

const published = (...tags: string[]) => tags.map(tagName => ({ tagName, isDraft: false, isPrerelease: tagName.includes('-') }));

describe('channel tags a promoted release moves', () => {
  it('stable moves its minor and major line and becomes Latest; rc moves rc; alpha and beta nothing', () => {
    expect(plan('1.0.0', published('v1.0.0-rc.12'))).toEqual({
      channels: [{ tag: '1.0', move: true, reason: null }, { tag: '1', move: true, reason: null }], latest: true,
    });
    expect(plan('1.0.0-rc.12', published('v1.0.0-rc.11'))).toEqual({ channels: [{ tag: 'rc', move: true, reason: null }], latest: false });
    expect(plan('1.1.0-beta.1', [])).toEqual({ channels: [], latest: false });
  });

  it('never goes back: a fix for an older line leaves the newer line and Latest alone', () => {
    expect(plan('1.0.4', published('v1.1.0', 'v1.0.3'))).toEqual({
      channels: [{ tag: '1.0', move: true, reason: null }, { tag: '1', move: false, reason: '1.1.0 is newer and already holds 1' }], latest: false,
    });
    expect(plan('1.0.0-rc.12', published('v1.0.0-rc.13')).channels).toEqual([{ tag: 'rc', move: false, reason: '1.0.0-rc.13 is newer and already holds rc' }]);
  });

  it('ignores drafts, its own release, and a stable release for rc', () => {
    expect(plan('1.0.1', [{ tagName: 'v1.0.2', isDraft: true, isPrerelease: false }, ...published('v1.0.1')]).latest).toBe(true);
    expect(plan('1.1.0-rc.1', published('v1.0.5')).channels).toEqual([{ tag: 'rc', move: true, reason: null }]);
  });

  it('refuses what is no version', () => {
    expect(() => plan('latest', [])).toThrow("isn't a version");
  });

  it('orders versions exactly as shared/releaseVersion.ts does', () => {
    const versions = ['1.0.0', '1.0.0-rc.10', '1.0.1', '1.0.0-rc.9', '0.9.9', '1.0.0-beta.3', '1.0.0-alpha.1', '1.1.0', '2.0.0-rc.1', '1.0.0-rc.9.1', '1.0.0-rc'];
    const ours = [...versions].sort((a, b) => compare(parse(a), parse(b)));
    const shared = versions.map(v => parseReleaseVersion(v)!).sort(compareReleaseVersions).map(formatReleaseVersion);
    expect(ours).toEqual(shared);
  });
});
