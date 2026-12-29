import { act, renderHook, waitFor } from '@testing-library/react';

const device = new Map<string, unknown>();
jest.mock('idb-keyval', () => ({
  createStore: () => 'answers',
  get: jest.fn(async (key: string) => device.get(key)),
  set: jest.fn(async () => undefined),
  del: jest.fn(async () => undefined),
  setMany: jest.fn(async (entries: [string, unknown][]) => { for (const [key, value] of entries) device.set(key, structuredCloneish(value)); }),
  delMany: jest.fn(async (keys: string[]) => { for (const key of keys) device.delete(key); }),
  clear: jest.fn(async () => { device.clear(); }),
}));
const structuredCloneish = (value: unknown) => JSON.parse(JSON.stringify(value));

import { usePlayerStore } from '../store/index';
import { clearSeen, peekSeen, readSeen, rememberSeen } from '../utils/lastSeen';
import { prefetchV1, useLastSeen, useLastSeenV1 } from './useLastSeen';

const user = (id: string) => ({ id, username: id, role: 'user' });
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5); }); });
/** A request answered by hand. */
const slow = <T,>() => {
  let answer!: (value: T) => void; let fail!: (error: unknown) => void;
  const load = jest.fn(() => new Promise<T>((resolve, reject) => { answer = resolve; fail = reject; }));
  return { load, answer: (value: T) => act(async () => answer(value)), fail: (error: unknown) => act(async () => fail(error)) };
};

beforeEach(() => {
  (globalThis as { indexedDB?: unknown }).indexedDB = {};
  clearSeen();
  device.clear();
  usePlayerStore.setState({ currentUser: user('u1'), authToken: 'jwt' });
});
afterEach(() => { delete (globalThis as { indexedDB?: unknown }).indexedDB; });

it('waits on a first visit, then opens as last seen while it asks again', async () => {
  const first = slow<{ name: string }>();
  const visit = renderHook(() => useLastSeen('/albums/1', first.load));
  expect(visit.result.current).toMatchObject({ loading: true, data: undefined });
  await first.answer({ name: 'Old' });
  expect(visit.result.current).toMatchObject({ loading: false, waited: true, data: { name: 'Old' } });
  visit.unmount();

  const again = slow<{ name: string }>();
  const { result } = renderHook(() => useLastSeen('/albums/1', again.load));
  expect(result.current).toMatchObject({ loading: false, waited: false, settled: false, data: { name: 'Old' } });
  const shown = result.current.data;
  await again.answer({ name: 'Old' });
  expect(result.current.settled).toBe(true);
  expect(result.current.data).toBe(shown);
});

it('shows the new answer when it differs', async () => {
  rememberSeen('u1', '/a', { n: 1 });
  const { load, answer } = slow<{ n: number }>();
  const { result } = renderHook(() => useLastSeen('/a', load));
  expect(result.current.data).toEqual({ n: 1 });
  await answer({ n: 2 });
  expect(result.current.data).toEqual({ n: 2 });
});

it('keeps the page when the server cannot be reached, and drops one that is gone', async () => {
  rememberSeen('u1', '/a', { n: 1 });
  const offline = slow<{ n: number }>();
  const first = renderHook(() => useLastSeen('/a', offline.load));
  await offline.fail(new Error('offline'));
  expect(first.result.current).toMatchObject({ data: { n: 1 }, error: null });
  first.unmount();

  const gone = slow<{ n: number }>();
  const { result } = renderHook(() => useLastSeen('/a', gone.load));
  await gone.fail({ status: 404 });
  expect(result.current).toMatchObject({ data: undefined, loading: false, error: { status: 404 } });
  expect(peekSeen('u1', '/a')).toBeUndefined();
});

it('says so when there is nothing to show, and asks again on retry', async () => {
  const { load, answer, fail } = slow<{ n: number }>();
  const { result } = renderHook(() => useLastSeen('/a', load));
  await fail({ status: 500 });
  expect(result.current).toMatchObject({ loading: false, error: { status: 500 } });
  act(() => result.current.retry());
  expect(result.current.loading).toBe(true);
  await answer({ n: 1 });
  expect(result.current).toMatchObject({ data: { n: 1 }, error: null });
});

it('never shows one page with the answer of another', async () => {
  const { load, answer } = slow<string>();
  const { result, rerender } = renderHook(({ path }) => useLastSeen(path, load), { initialProps: { path: '/a' } });
  await answer('a');
  rerender({ path: '/b' });
  expect(result.current).toMatchObject({ data: undefined, loading: true });
});

it('is kept on the device for the same user, never for another', async () => {
  rememberSeen('u1', '/a', { n: 1 });
  await settle();
  // Another user signs in on this device.
  await expect(readSeen('u2', '/a')).resolves.toBeUndefined();
  expect(peekSeen('u2', '/a')).toBeUndefined();
  await settle();
  expect([...device.values()]).not.toContainEqual({ n: 1 });
});

it('is read back from the device after a restart, and gone after signing out', async () => {
  device.set('#index', { userId: 'u1', build: '', at: { '/a': 1 } });
  device.set('/a', { n: 1 });
  const { load } = slow<{ n: number }>();
  const { result } = renderHook(() => useLastSeen('/a', load));
  await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
  expect(result.current.waited).toBe(false);
  usePlayerStore.getState().clearAuthToken();
  await settle();
  expect(peekSeen('u1', '/a')).toBeUndefined();
  expect(device.size).toBe(0);
});

it('throws away what another build kept', async () => {
  device.set('#index', { userId: 'u1', build: '/assets/index-old.js', at: { '/a': 1 } });
  device.set('/a', { old: 'shape' });
  await expect(readSeen('u1', '/a')).resolves.toBeUndefined();
  expect(device.has('/a')).toBe(false);
});

it('stays bounded on the device, oldest first', async () => {
  const at = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`/old/${i}`, i + 1]));
  device.set('#index', { userId: 'u1', build: '', at });
  device.set('/old/0', 1);
  rememberSeen('u1', '/new', { n: 1 });
  await settle();
  const kept = Object.keys((device.get('#index') as { at: object }).at);
  expect(kept.length).toBeLessThanOrEqual(400);
  expect(kept).toContain('/new');
  expect(device.has('/old/0')).toBe(false);
});

it('joins the request made as the card was pressed', async () => {
  const fetchMock = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: { n: 1 } }) }));
  global.fetch = fetchMock as never;
  prefetchV1('/albums/9');
  const { result } = renderHook(() => useLastSeenV1<{ n: number }>('/albums/9'));
  await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
