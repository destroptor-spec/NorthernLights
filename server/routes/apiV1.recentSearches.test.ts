/** @jest-environment node */
jest.mock('music-metadata', () => ({}), { virtual: true });
jest.mock('../services/recentSearches.service', () => ({
  getRecentSearches: jest.fn(async () => [{ type: 'label', item: { id: 'l1', name: 'Ram Records' } }]),
  rememberRecentSearch: jest.fn(async () => []),
  forgetRecentSearch: jest.fn(async () => []),
  clearRecentSearches: jest.fn(async () => []),
}));
import type { Request, Response } from 'express';
import router from './apiV1.routes';
import * as service from '../services/recentSearches.service';
import { recentSearchesSchema } from '../../shared/api/v1';

async function call(method: 'get' | 'post' | 'delete', { body, query = {} }: { body?: unknown; query?: Record<string, unknown> } = {}) {
  const layer = router.stack.find((l) => l.route?.path === '/me/recent-searches' && l.route.stack.some((h) => h.method === method))!;
  const handler = layer.route!.stack.find((h) => h.method === method)!;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
  await handler.handle({ apiV1: { userId: 'u1' }, requestId: 'r1', body, query } as unknown as Request, res as unknown as Response, jest.fn());
  return { status: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0][0] };
}

beforeEach(() => jest.clearAllMocks());

it('lists the results as the service reads them', async () => {
  const { status, body } = await call('get');
  expect(status).toBe(200);
  expect(body.data).toEqual({ searches: [{ type: 'label', item: { id: 'l1', name: 'Ram Records' } }] });
  expect(recentSearchesSchema.safeParse(body.data).success).toBe(true);
});

it('remembers a chosen result by type and id', async () => {
  expect((await call('post', { body: { type: 'artist', id: 'a1' } })).status).toBe(200);
  expect(service.rememberRecentSearch).toHaveBeenCalledWith('u1', { type: 'artist', id: 'a1' });
});

it('forgets one result by ?type=&id=, or all with neither', async () => {
  await call('delete', { query: { type: 'track', id: 't1' } });
  expect(service.forgetRecentSearch).toHaveBeenCalledWith('u1', { type: 'track', id: 't1' });
  await call('delete');
  expect(service.clearRecentSearches).toHaveBeenCalledWith('u1');
});

it('refuses typed words, unknown kinds, half a reference and extra fields', async () => {
  for (const body of [{}, { term: 'chase and' }, { type: 'genre', id: 'g' }, { type: 'artist' }, { type: 'artist', id: '' }, { type: 'artist', id: 'x'.repeat(513) }, { type: 'artist', id: 'a', more: 1 }]) {
    const { status, body: answer } = await call('post', { body });
    expect(status).toBe(400);
    expect(answer.error.code).toBe('VALIDATION_FAILED');
  }
  for (const query of [{ type: 'artist' }, { id: 'a1' }, { type: 'genre', id: 'g' }, { type: ['artist', 'album'], id: 'a1' }]) {
    expect((await call('delete', { query })).status).toBe(400);
  }
  expect(service.rememberRecentSearch).not.toHaveBeenCalled();
  expect(service.forgetRecentSearch).not.toHaveBeenCalled();
  expect(service.clearRecentSearches).not.toHaveBeenCalled();
});
