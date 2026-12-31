/**
 * @jest-environment node
 *
 * The update check: which published release a server is offered, and what
 * the Server card is told.
 */
const settings = new Map<string, unknown>();
jest.mock('../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => settings.get(key) ?? null),
  setSystemSetting: jest.fn(async (key: string, value: unknown) => { settings.set(key, value); }),
}));
let running = '1.0.0';
jest.mock('./buildInfo', () => ({ buildInfo: () => ({ version: running, commit: null, buildDate: null }) }));
jest.mock('../shutdown', () => ({ onShutdown: jest.fn() }));

import { checkAndroidApp, getAndroidAppState, getUpdateCheckState, pickUpdate, runUpdateCheck, setUpdateCheckEnabled, type GithubRelease } from './updateCheck.service';

const release = (tag: string, extra: Partial<GithubRelease> = {}): GithubRelease => ({
  tag_name: tag, draft: false, prerelease: tag.includes('-'), html_url: `https://github.com/destroptor-spec/norsona/releases/tag/${tag}`, published_at: '2026-12-21T10:00:00Z', ...extra,
});
const RELEASES = [release('v1.1.0-rc.1'), release('v1.0.2'), release('v1.0.1'), release('v1.0.0'), release('v1.0.0-rc.11')];
const answer = (body: unknown, status = 200) => jest.fn(async () => ({ ok: status === 200, status, json: async () => body }) as Response);

beforeEach(() => {
  settings.clear();
  running = '1.0.0';
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('which release is offered', () => {
  it('a stable server gets the newest stable release, never a preview', () => {
    expect(pickUpdate('1.0.0', RELEASES)).toMatchObject({ version: '1.0.2', preview: false });
    expect(pickUpdate('1.0.2', RELEASES)).toBeNull();
  });

  it('a server on a preview gets newer previews and releases', () => {
    expect(pickUpdate('1.0.0-rc.11', [release('v1.0.0-rc.12'), release('v1.0.0-rc.11')])).toMatchObject({ version: '1.0.0-rc.12', preview: true });
    expect(pickUpdate('1.0.0-rc.11', RELEASES)).toMatchObject({ version: '1.1.0-rc.1' });
    expect(pickUpdate('1.0.0-rc.11', [release('v1.0.0'), release('v1.0.0-rc.11')])).toMatchObject({ version: '1.0.0', preview: false });
  });

  it('skips drafts (releases not promoted yet), tags that are no version, and odd links', () => {
    expect(pickUpdate('1.0.0', [release('v1.0.1', { draft: true }), release('nightly'), release('v1.0.0')])).toBeNull();
    expect(pickUpdate('1.0.0', [release('v1.0.1', { html_url: 'https://evil.test/x' })])!.url)
      .toBe('https://github.com/destroptor-spec/norsona/releases/tag/v1.0.1');
    // A release GitHub marks as a pre-release isn't offered to a stable server either.
    expect(pickUpdate('1.0.0', [release('v1.0.1', { prerelease: true })])).toBeNull();
  });

  it('a build with no release version (a checkout saying "unknown") is offered nothing', () => {
    expect(pickUpdate('unknown', RELEASES)).toBeNull();
  });
});

describe('the check', () => {
  it('asks GitHub anonymously and keeps the answer for this version', async () => {
    const fetch = answer(RELEASES);
    const state = await runUpdateCheck({ fetch, env: {}, now: () => new Date('2026-12-21T12:00:00Z') });
    expect(state).toMatchObject({ enabled: true, checkedAt: '2026-12-21T12:00:00.000Z', failed: false, available: { version: '1.0.2' } });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/destroptor-spec/norsona/releases?per_page=30');
    expect(Object.keys(init.headers as Record<string, string>).map(name => name.toLowerCase())).not.toContain('authorization');
    // After an update, the old answer says nothing about the new version.
    running = '1.0.2';
    await expect(getUpdateCheckState({})).resolves.toMatchObject({ checkedAt: null, available: null });
  });

  it("a failed check says so and keeps what the last one found", async () => {
    await runUpdateCheck({ fetch: answer(RELEASES), env: {} });
    const state = await runUpdateCheck({ fetch: answer({ message: 'rate limited' }, 403), env: {} });
    expect(state).toMatchObject({ failed: true, available: { version: '1.0.2' } });
  });

  it('asks nothing when switched off, or off on the server', async () => {
    const fetch = answer(RELEASES);
    await expect(runUpdateCheck({ fetch, env: { NORSONA_UPDATE_CHECK: 'off' } })).resolves.toMatchObject({ enabled: false, disabledByEnvironment: true });
    settings.set('updateCheckEnabled', false);
    await expect(runUpdateCheck({ fetch, env: {} })).resolves.toMatchObject({ enabled: false, disabledByEnvironment: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('the switch turns it off and back on', async () => {
    await expect(setUpdateCheckEnabled(false)).resolves.toMatchObject({ enabled: false });
    expect(settings.get('updateCheckEnabled')).toBe(false);
    global.fetch = answer([]) as unknown as typeof fetch;
    await expect(setUpdateCheckEnabled(true)).resolves.toMatchObject({ enabled: true, available: null, failed: false });
  });
});

describe('the Android app for listeners', () => {
  const withApp = [release('v1.0.0', { assets: [{ name: 'norsona-android-1.2.0.apk', state: 'uploaded', size: 9 }] })];
  beforeEach(() => { running = '1.1.0'; });

  it('comes from the same check, without the admin part', async () => {
    await runUpdateCheck({ fetch: answer(withApp), env: {} });
    const state = await getAndroidAppState({});
    expect(state).toMatchObject({ enabled: true, failed: false, app: { version: '1.2.0' } });
    expect(state).not.toHaveProperty('available');
    await expect(getAndroidAppState({ NORSONA_UPDATE_CHECK: 'off' })).resolves.toEqual({ enabled: false, checkedAt: null, failed: false, app: null });
  });

  it('keeps the app through a failed check', async () => {
    await runUpdateCheck({ fetch: answer(withApp), env: {} });
    await runUpdateCheck({ fetch: answer({}, 500), env: {} });
    await expect(getAndroidAppState({})).resolves.toMatchObject({ failed: true, app: { version: '1.2.0' } });
  });

  it('a listener asks GitHub at most every 15 minutes, and never when it is off', async () => {
    const fetch = answer(withApp);
    const at = (minute: number) => ({ fetch, env: {}, now: () => new Date(Date.UTC(2027, 0, 1, 12, minute)) });
    await Promise.all([checkAndroidApp(at(0)), checkAndroidApp(at(0))]);
    await checkAndroidApp(at(14));
    expect(fetch).toHaveBeenCalledTimes(1);
    await checkAndroidApp(at(15));
    expect(fetch).toHaveBeenCalledTimes(2);
    await checkAndroidApp({ ...at(59), env: { NORSONA_UPDATE_CHECK: 'off' } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
