import { compareReleaseVersions, formatReleaseVersion, isPreview, parseReleaseVersion } from './releaseVersion';

const v = (text: string) => parseReleaseVersion(text)!;
const sorted = (...texts: string[]) => texts.map(v).sort(compareReleaseVersions).map(formatReleaseVersion);

test('reads versions and release tags, nothing else', () => {
  expect(v('v1.0.0-rc.11')).toEqual({ major: 1, minor: 0, patch: 0, prerelease: ['rc', 11] });
  expect(v('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
  for (const bad of ['1.2', '1.2.3.4', 'latest', '01.2.3', '1.2.3-', 'v']) expect(parseReleaseVersion(bad)).toBeNull();
  expect(isPreview(v('1.0.0-beta.2'))).toBe(true);
  expect(isPreview(v('1.0.0'))).toBe(false);
});

test('orders as semver: rc.10 after rc.9, a release after its previews', () => {
  expect(sorted('1.0.0', '1.0.0-rc.10', '1.0.1', '1.0.0-rc.9', '0.9.9', '1.0.0-beta.3', '1.0.0-alpha.1', '1.1.0', '2.0.0-rc.1'))
    .toEqual(['0.9.9', '1.0.0-alpha.1', '1.0.0-beta.3', '1.0.0-rc.9', '1.0.0-rc.10', '1.0.0', '1.0.1', '1.1.0', '2.0.0-rc.1']);
  expect(compareReleaseVersions(v('1.0.0-rc.11'), v('v1.0.0-rc.11'))).toBe(0);
});
