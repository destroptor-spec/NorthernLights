import { act, renderHook } from '@testing-library/react';
import { addRecentSearch, removeRecentSearch } from '../../shared/recentSearches';
import { clearRecentSearches, forgetSearch, refreshRecentSearches, rememberSearch, resetRecentSearchesCache, useRecentSearches } from './recentSearches';

const AUTH = { Authorization: 'Bearer t' };
let server: string[];
let calls: Array<{ method: string; url: string; body?: string }>;
let hold: Array<() => void> | null;

/** A stand-in for /api/v1/me/recent-searches for one user. */
const answer = (searches: string[]) => ({ ok: true, status: 200, json: async () => ({ data: { searches }, meta: { requestId: 'r' } }) });

beforeEach(() => {
  localStorage.clear();
  resetRecentSearchesCache();
  server = [];
  calls = [];
  hold = null;
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body as string | undefined });
    const reply = server;
    if (hold) await new Promise<void>(resolve => hold!.push(resolve));
    const term = new URL(url, 'http://x').searchParams.get('term');
    if (method === 'POST') server = addRecentSearch(server, JSON.parse(String(init.body)).term);
    if (method === 'DELETE') server = term === null ? [] : removeRecentSearch(server, term);
    return answer(method === 'GET' ? reply : server);
  }) as unknown as typeof fetch;
});

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it('reads the list from the server when the search opens, and shows it', async () => {
  server = ['Moby', 'Daft Punk'];
  const { result } = renderHook(() => useRecentSearches('u1'));
  expect(result.current).toEqual([]);
  await act(() => refreshRecentSearches('u1', AUTH));
  expect(result.current).toEqual(['Moby', 'Daft Punk']);
  expect(calls).toEqual([{ method: 'GET', url: '/api/v1/me/recent-searches', body: undefined }]);
});

it('shows a change at once and sends it: remember, forget one, clear', async () => {
  const { result } = renderHook(() => useRecentSearches('u1'));
  act(() => rememberSearch('u1', '  daft  punk ', AUTH));
  expect(result.current).toEqual(['daft punk']);
  await flush();
  expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/v1/me/recent-searches', body: JSON.stringify({ term: 'daft  punk' }) });
  act(() => rememberSearch('u1', 'Moby', AUTH));
  await flush();
  act(() => forgetSearch('u1', 'daft punk', AUTH));
  expect(result.current).toEqual(['Moby']);
  await flush();
  expect(calls[2]).toMatchObject({ method: 'DELETE', url: '/api/v1/me/recent-searches?term=daft%20punk' });
  act(() => clearRecentSearches('u1', AUTH));
  expect(result.current).toEqual([]);
  await flush();
  expect(calls[3]).toMatchObject({ method: 'DELETE', url: '/api/v1/me/recent-searches' });
  expect(server).toEqual([]);
});

it("doesn't let a slower, older answer undo a newer change", async () => {
  server = ['old'];
  const { result } = renderHook(() => useRecentSearches('u1'));
  hold = [];
  const reading = refreshRecentSearches('u1', AUTH);
  await flush();
  act(() => rememberSearch('u1', 'new', AUTH));
  await flush();
  // The read is answered with the list from before the change: it must not win.
  await act(async () => { for (const release of hold!.splice(0)) release(); await reading; });
  await flush();
  expect(result.current).toEqual(['new', 'old']);
});

it('keeps what is shown when the server cannot be reached; ignores blanks and signed-out moments', async () => {
  (globalThis.fetch as jest.Mock).mockRejectedValue(new TypeError('offline'));
  const { result } = renderHook(() => useRecentSearches('u1'));
  act(() => rememberSearch('u1', 'kept', AUTH));
  await flush();
  expect(result.current).toEqual(['kept']);
  rememberSearch('u1', '   ', AUTH);
  rememberSearch(null, 'nobody', AUTH);
  await act(() => refreshRecentSearches(undefined, AUTH));
  expect((globalThis.fetch as jest.Mock).mock.calls).toHaveLength(1);
});

it('moves a list this device kept before up to the server once, newest on top', async () => {
  localStorage.setItem('aurora.recentSearches.u1', JSON.stringify(['newest', 'older']));
  const { result } = renderHook(() => useRecentSearches('u1'));
  await act(() => refreshRecentSearches('u1', AUTH));
  expect(calls.map(call => call.method)).toEqual(['POST', 'POST', 'GET']);
  expect(result.current).toEqual(['newest', 'older']);
  expect(localStorage.getItem('aurora.recentSearches.u1')).toBeNull();
});
