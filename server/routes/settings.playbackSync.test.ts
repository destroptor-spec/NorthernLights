/** @jest-environment node */
jest.mock('../database', () => ({
  getSystemSetting: jest.fn(),
  setSystemSetting: jest.fn(),
  getUserSetting: jest.fn(),
  setUserSetting: jest.fn(),
}));
jest.mock('../middleware/auth', () => ({ requireAdmin: jest.fn() }));
jest.mock('../services/downloadModels', () => ({}));
jest.mock('../services/playbackSync.service', () => ({ publishPlaybackSyncChanged: jest.fn() }));
// The key's plan: Pro when a key is set, unless a test says otherwise.
jest.mock('../services/lastfmPlan.service', () => ({
  forgetLastFmKey: jest.fn(),
  getLastFmPlan: jest.fn(async () => {
    const key = await jest.requireMock('../database').getSystemSetting('lastFmApiKey');
    return { plan: key ? 'pro' : 'none', checkedAt: key ? '2026-12-04T10:00:00.000Z' : null };
  }),
}));
import type { Request, Response } from 'express';
import router from './settings.routes';
import { getSystemSetting, getUserSetting, setSystemSetting, setUserSetting } from '../database';
import { publishPlaybackSyncChanged } from '../services/playbackSync.service';

/**
 * "Sync playback across devices" is the admin's to decide (off, on, or each
 * user), and is stored server-side so every device of a user agrees.
 */
async function request(method: 'get' | 'post', body = {}, role = 'user') {
  const layer = router.stack.find((l) => l.route?.path === '/settings' && l.route.stack.some((h) => h.method === method));
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await layer!.route!.stack[0].handle({ body, user: { userId: 'u1', role } } as unknown as Request, res as unknown as Response, jest.fn());
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getSystemSetting).mockResolvedValue(null);
  jest.mocked(getUserSetting).mockResolvedValue(null);
});

test('only an admin sets the mode, and every user hears about it', async () => {
  const refused = await request('post', { playbackSyncMode: 'on' });
  expect(refused.status).toHaveBeenCalledWith(403);
  expect(setSystemSetting).not.toHaveBeenCalled();

  await request('post', { playbackSyncMode: 'user' }, 'admin');
  expect(setSystemSetting).toHaveBeenCalledWith('playbackSyncMode', 'user');
  expect(publishPlaybackSyncChanged).toHaveBeenCalledWith();
});

test('refuses a mode that does not exist', async () => {
  const res = await request('post', { playbackSyncMode: 'sometimes' }, 'admin');
  expect(res.status).toHaveBeenCalledWith(400);
  expect(setSystemSetting).not.toHaveBeenCalled();
});

test("a user's own choice is stored for them and reaches their other devices", async () => {
  await request('post', { playbackSyncEnabled: true });
  expect(setUserSetting).toHaveBeenCalledWith('u1', 'playbackSyncEnabled', true);
  expect(publishPlaybackSyncChanged).toHaveBeenCalledWith('u1');
  expect((await request('post', { playbackSyncEnabled: 'yes' })).status).toHaveBeenCalledWith(400);
});

test('every user reads the mode and their own choice, never the admin fallback for it', async () => {
  jest.mocked(getSystemSetting).mockImplementation(async (key) => (key === 'playbackSyncMode' ? 'user' : key === 'playbackSyncEnabled' ? true : null));
  jest.mocked(getUserSetting).mockResolvedValue(null);
  const asUser = await request('get');
  expect(asUser.json).toHaveBeenCalledWith(expect.objectContaining({ playbackSyncMode: 'user' }));
  const asAdmin = await request('get', {}, 'admin');
  expect(asAdmin.json.mock.calls[0][0].playbackSyncEnabled).toBeUndefined();
});

test('listeners can predict artist sections without receiving provider credentials', async () => {
  const configured: Record<string, string | boolean> = {
    lastFmApiKey: 'lastfm-test', youtubeApiKey: 'youtube-test', youtubeEnabled: true, jambaseEnabled: true,
  };
  jest.mocked(getSystemSetting).mockImplementation(async key => configured[key] ?? null);
  const res = await request('get');
  const payload = res.json.mock.calls[0][0];
  expect(payload).toMatchObject({ hasLastFmKey: true, lastFmPlan: 'pro', hasYouTubeKey: true, youtubeEnabled: true, jambaseEnabled: true });
  expect(payload).not.toHaveProperty('lastFmApiKey');
  expect(payload).not.toHaveProperty('lastFmPlanCheckedAt');
  expect(payload).not.toHaveProperty('youtubeApiKey');
});

test('a Last.fm key on the free plan hides Last.fm artist data, and the admin sees when it was checked', async () => {
  jest.mocked(getSystemSetting).mockImplementation(async key => (key === 'lastFmApiKey' ? 'lastfm-test' : null));
  const { getLastFmPlan } = jest.requireMock('../services/lastfmPlan.service');
  jest.mocked(getLastFmPlan).mockResolvedValueOnce({ plan: 'free', checkedAt: '2026-12-04T10:00:00.000Z' });
  const asUser = (await request('get')).json.mock.calls[0][0];
  expect(asUser).toMatchObject({ hasLastFmKey: false, lastFmPlan: 'free' });

  jest.mocked(getLastFmPlan).mockResolvedValueOnce({ plan: 'free', checkedAt: '2026-12-04T10:00:00.000Z' });
  const asAdmin = (await request('get', {}, 'admin')).json.mock.calls[0][0];
  expect(asAdmin).toMatchObject({ hasLastFmKey: false, lastFmPlan: 'free', lastFmPlanCheckedAt: '2026-12-04T10:00:00.000Z' });
});

test('saving a Last.fm key has its plan checked', async () => {
  const { forgetLastFmKey, getLastFmPlan } = jest.requireMock('../services/lastfmPlan.service');
  await request('post', { lastFmApiKey: 'new-key' }, 'admin');
  expect(forgetLastFmKey).toHaveBeenCalled();
  expect(getLastFmPlan).toHaveBeenCalled();
});
