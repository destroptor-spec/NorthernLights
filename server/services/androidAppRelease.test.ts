/** @jest-environment node */
import { createHash } from 'crypto';
import { pickAndroidApp } from './androidAppRelease';
import type { GithubRelease } from './updateCheck.service';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { describe: describeApp, problems, versionCode } = require('../../scripts/release/android-app.cjs');

const SHA = 'a'.repeat(64);
const base = 'https://github.com/destroptor-spec/norsona/releases';
const metadata = (version: string, extra = {}) => ({
  package: 'app.norsona', version, versionCode: versionCode(version), minServer: '1.1.0-rc.1', minAndroid: '8.0',
  file: `norsona-android-${version}.apk`, size: 100, sha256: SHA, changes: ['Something new.'], ...extra,
});
/** A release that carries an app; `about` null leaves the metadata out. */
const release = (tag: string, app: string | null, about: object | null | undefined = undefined, extra: Partial<GithubRelease> = {}) => {
  const url = `${base}/download/${tag}/norsona-android.json`;
  if (app && about !== null) files.set(url, JSON.stringify(about ?? metadata(app)));
  return {
    tag_name: tag, draft: false, prerelease: tag.includes('-'), published_at: '2027-01-02T10:00:00Z',
    assets: [
      { name: `norsona-compose-${tag.slice(1)}.tar.gz`, state: 'uploaded', size: 5 },
      ...(app ? [{ name: `norsona-android-${app}.apk`, state: 'uploaded', size: 100, digest: `sha256:${SHA}`, browser_download_url: 'https://evil.test/x.apk' }] : []),
      ...(app && about !== null ? [{ name: 'norsona-android.json', state: 'uploaded', size: 300 }] : []),
    ],
    ...extra,
  } as GithubRelease;
};
const files = new Map<string, string>();
const get = jest.fn(async (url: string) => ({ ok: files.has(url), status: files.has(url) ? 200 : 404, text: async () => files.get(url) ?? '' }) as Response);
const pick = (current: string, releases: GithubRelease[]) => pickAndroidApp(current, releases, get as unknown as typeof fetch);

beforeEach(() => { files.clear(); get.mockClear(); jest.spyOn(console, 'warn').mockImplementation(() => {}); });

it('offers the newest app version, whatever order or server release it came with', async () => {
  const releases = [release('v1.1.2', '1.2.0'), release('v1.1.3', null), release('v1.1.1', '1.3.0'), release('v1.1.0', '1.2.0')];
  await expect(pick('1.1.0', releases)).resolves.toEqual({
    version: '1.3.0', preview: false, size: 100, sha256: SHA, minAndroid: '8.0', changes: ['Something new.'], publishedAt: '2027-01-02T10:00:00Z',
    downloadUrl: `${base}/download/v1.1.1/norsona-android-1.3.0.apk`, releaseUrl: `${base}/tag/v1.1.1`,
  });
});

it('takes an app carried by several releases once, from the newest', async () => {
  const app = await pick('1.1.0', [release('v1.1.0', '1.2.0'), release('v1.1.2', '1.2.0'), release('v1.1.1', '1.2.0')]);
  expect(app?.releaseUrl).toBe(`${base}/tag/v1.1.2`);
  expect(get).toHaveBeenCalledTimes(1);
});

it('keeps previews to servers on a preview, and never offers drafts', async () => {
  const releases = [release('v1.2.0-rc.1', '1.3.0-rc.1'), release('v1.1.1', '1.2.1-rc.1'), release('v1.1.0', '1.2.0'), release('v1.3.0', '1.4.0', undefined, { draft: true })];
  await expect(pick('1.1.0', releases)).resolves.toMatchObject({ version: '1.2.0', preview: false });
  await expect(pick('1.1.0-rc.4', releases)).resolves.toMatchObject({ version: '1.3.0-rc.1', preview: true });
});

it('passes over an app that needs a newer server, and one whose metadata is about another file', async () => {
  const releases = [
    release('v1.3.0', '1.5.0', metadata('1.5.0', { minServer: '1.3.0' })),
    release('v1.2.1', '1.4.0', metadata('1.4.0', { sha256: 'b'.repeat(64) })),
    release('v1.2.0', '1.3.0', metadata('1.2.9')),
    release('v1.1.0', '1.2.0'),
  ];
  await expect(pick('1.1.0', releases)).resolves.toMatchObject({ version: '1.2.0' });
  await expect(pick('1.3.0', releases)).resolves.toMatchObject({ version: '1.5.0' });
});

it('still reads the first previews, which had no metadata, and skips half uploaded files', async () => {
  const first = { ...release('v1.1.0-rc.1', null), assets: [{ name: 'norsona-1.1.0-rc.1.apk', size: 7, state: 'uploaded', digest: `sha256:${SHA}` }] };
  await expect(pick('1.1.0-rc.3', [first])).resolves.toMatchObject({ version: '1.1.0-rc.1', size: 7, sha256: SHA, downloadUrl: `${base}/download/v1.1.0-rc.1/norsona-1.1.0-rc.1.apk` });
  await expect(pick('1.1.0-rc.3', [{ ...first, assets: [{ name: 'norsona-1.1.0-rc.1.apk', state: 'starter' }] }])).resolves.toBeNull();
  await expect(pick('1.1.0', [{ tag_name: 'v1.1.0' }])).resolves.toBeNull();
});

it('throws when GitHub has the file listed but does not give it', async () => {
  const listed = release('v1.1.0', '1.2.0');
  files.clear();
  await expect(pick('1.1.0', [listed])).rejects.toThrow('404');
});

describe('the release script', () => {
  const apk = Buffer.from('apk');
  const input = { apk, properties: 'norsona.version=1.2.0-rc.1\nnorsona.minServer=1.1.0-rc.1\n', gradle: 'minSdk = 26', changelog: '# x\n\n## 1.2.0-rc.1\n\n- One.\n- Two.\n\n## 1.1.0\n\n- Old.\n' };

  it('describes the app the way servers read it', async () => {
    const about = describeApp(input);
    expect(about).toMatchObject({ version: '1.2.0-rc.1', versionCode: 1_020_041, minAndroid: '8.0', changes: ['One.', 'Two.'], sha256: createHash('sha256').update(apk).digest('hex') });
    const listed = release('v1.1.0-rc.3', '1.2.0-rc.1', about);
    (listed.assets as Array<Record<string, unknown>>)[1].digest = `sha256:${about.sha256}`;
    await expect(pick('1.1.0-rc.3', [listed])).resolves.toMatchObject({ version: '1.2.0-rc.1', size: 3, changes: ['One.', 'Two.'] });
    expect(() => describeApp({ ...input, changelog: '' })).toThrow('CHANGELOG');
  });

  it("checks a release before it is promoted", () => {
    const about = metadata('1.2.0');
    const assets = [{ name: about.file, size: 100, digest: `sha256:${SHA}` }, { name: 'norsona-android.json', size: 1 }];
    expect(problems([], null)).toEqual([]);
    expect(problems(assets, about)).toEqual([]);
    expect(problems([assets[0]], null)).toEqual(['norsona-android-1.2.0.apk without norsona-android.json']);
    expect(problems([{ ...assets[0], digest: `sha256:${'b'.repeat(64)}` }, assets[1]], about)).toEqual(["the APK's SHA-256 differs"]);
    expect(problems(assets, { ...about, versionCode: 1 })).toHaveLength(1);
  });

  it('describes the app in this checkout', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const read = (name: string) => require('fs').readFileSync(require('path').join(__dirname, '../../android', name), 'utf8');
    expect(() => describeApp({ apk, properties: read('gradle.properties'), gradle: read('app/build.gradle.kts'), changelog: read('CHANGELOG.md') })).not.toThrow();
  });
});
