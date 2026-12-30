/** @jest-environment node */
jest.mock('music-metadata', () => ({}), { virtual: true });
const stored = new Map<string, unknown>();
jest.mock('../database', () => ({
  getUserSetting: jest.fn(async (_userId: string, key: string) => (stored.has(key) ? stored.get(key) : null)),
  setUserSetting: jest.fn(async (_userId: string, key: string, value: unknown) => { stored.set(key, value); }),
}));
import type { Request, Response } from 'express';
import router from './apiV1.routes';
import { listenerPreferencesSchema } from '../../shared/api/v1';

async function call(method: 'get' | 'patch', body?: unknown) {
  const layer = router.stack.find((l) => l.route?.path === '/preferences' && l.route.stack.some((h) => h.method === method))!;
  const handler = layer.route!.stack.find((h) => h.method === method)!;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
  await handler.handle({ apiV1: { userId: 'u1' }, requestId: 'r1', body } as unknown as Request, res as unknown as Response, jest.fn());
  return { status: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0][0] };
}

beforeEach(() => stored.clear());

/** Norsona's genres and styles are the only Genres view: the old preview switch stays in the contract for older clients. */
it('always answers newBrowseEnabled: true, even with an old stored false', async () => {
  stored.set('newBrowseEnabled', false);
  const { body } = await call('get');
  expect(body.data.newBrowseEnabled).toBe(true);
  expect(listenerPreferencesSchema.safeParse(body.data).success).toBe(true);
});

it('accepts newBrowseEnabled from older clients but stores nothing for it', async () => {
  const { status, body } = await call('patch', { newBrowseEnabled: false, loudnessMode: 'album' });
  expect(status).toBe(200);
  expect(body.data).toMatchObject({ newBrowseEnabled: true, loudnessMode: 'album' });
  expect(stored.has('newBrowseEnabled')).toBe(false);
});
