/** @jest-environment node */
jest.mock('music-metadata', () => ({}), { virtual: true });
const stored = new Map<string, unknown>();
jest.mock('../database', () => ({
  getUserSetting: jest.fn(async (userId: string, key: string) => stored.get(`${userId}:${key}`) ?? null),
  updateUserSetting: jest.fn(async (userId: string, key: string, change: (current: unknown) => unknown) => {
    const next = change(stored.get(`${userId}:${key}`) ?? null);
    stored.set(`${userId}:${key}`, next);
    return next;
  }),
}));
import type { Request, Response } from 'express';
import router from './apiV1.routes';
import { recentSearchesSchema } from '../../shared/api/v1';

async function call(method: 'get' | 'post' | 'delete', { body, query = {}, userId = 'u1' }: { body?: unknown; query?: Record<string, unknown>; userId?: string } = {}) {
  const layer = router.stack.find((l) => l.route?.path === '/me/recent-searches' && l.route.stack.some((h) => h.method === method))!;
  const handler = layer.route!.stack.find((h) => h.method === method)!;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
  await handler.handle({ apiV1: { userId }, requestId: 'r1', body, query } as unknown as Request, res as unknown as Response, jest.fn());
  return { status: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0][0] };
}

beforeEach(() => stored.clear());

it('remembers searches per user, newest first, and lists them', async () => {
  await call('post', { body: { term: 'daft punk' } });
  const { status, body } = await call('post', { body: { term: 'Moby' } });
  expect(status).toBe(200);
  expect(body.data).toEqual({ searches: ['Moby', 'daft punk'] });
  expect(recentSearchesSchema.safeParse(body.data).success).toBe(true);
  expect((await call('get')).body.data.searches).toEqual(['Moby', 'daft punk']);
  expect((await call('get', { userId: 'u2' })).body.data.searches).toEqual([]);
});

it('forgets one by ?term=, or all without it', async () => {
  await call('post', { body: { term: 'a' } });
  await call('post', { body: { term: 'b' } });
  expect((await call('delete', { query: { term: 'a' } })).body.data.searches).toEqual(['b']);
  expect((await call('delete')).body.data.searches).toEqual([]);
});

it('refuses a blank, overlong or extra-field body, and a doubled term', async () => {
  for (const body of [{}, { term: '   ' }, { term: 'x'.repeat(201) }, { term: 'ok', more: 1 }]) {
    const { status, body: answer } = await call('post', { body });
    expect(status).toBe(400);
    expect(answer.error.code).toBe('VALIDATION_FAILED');
  }
  expect((await call('delete', { query: { term: ['a', 'b'] } })).status).toBe(400);
  expect((await call('delete', { query: { term: '' } })).status).toBe(400);
  expect(stored.size).toBe(0);
});
