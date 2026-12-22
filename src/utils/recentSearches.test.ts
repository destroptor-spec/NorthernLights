import { act, renderHook } from '@testing-library/react';
import { addRecentSearch, removeRecentSearch, type RecentSearchRef } from '../../shared/recentSearches';
import type { RecentSearch } from '../../shared/api/v1';
import {
  artistEntryFromLink, clearRecentSearches, forgetSearch, refreshRecentSearches, rememberSearch, resetRecentSearchesCache,
  toRecentSearchEntry, useRecentSearches, type RecentSearchEntry,
} from './recentSearches';

jest.mock('../store/index', () => ({
  usePlayerStore: { getState: () => ({ mediaAccessToken: 'media', authToken: 'jwt', streamingQuality: 'auto' }) },
}));

const AUTH = { Authorization: 'Bearer t' };
const CHASE: RecentSearchEntry = { type: 'artist', id: 'a1', name: 'Chase & Status' };
const RAM: RecentSearchEntry = { type: 'label', id: 'l1', name: 'Ram Records' };
const asServer = (ref: RecentSearchRef): RecentSearch =>
  ref.type === 'label' ? { type: 'label', item: { id: ref.id, name: `Label ${ref.id}` } }
    : { type: 'artist', item: { id: ref.id, name: `Artist ${ref.id}`, imageUrl: null, artworkUrl: null, genres: [], artistType: null, area: null, lifeSpanBegin: null } };

let server: RecentSearchRef[];
let calls: Array<{ method: string; url: string; body?: string }>;
let hold: Array<() => void> | null;

beforeEach(() => {
  localStorage.clear();
  resetRecentSearchesCache();
  server = [];
  calls = [];
  hold = null;
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body as string | undefined });
    const before = server;
    if (hold) await new Promise<void>(resolve => hold!.push(resolve));
    const query = new URL(url, 'http://x').searchParams;
    if (method === 'POST') server = addRecentSearch(server, JSON.parse(String(init.body)));
    if (method === 'DELETE') server = query.get('id') === null ? [] : removeRecentSearch(server, { type: query.get('type') as RecentSearchRef['type'], id: query.get('id')! });
    const searches = (method === 'GET' ? before : server).map(asServer);
    return { ok: true, status: 200, json: async () => ({ data: { searches }, meta: { requestId: 'r' } }) };
  }) as unknown as typeof fetch;
});

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it('reads the results from the server when the search opens, as the search shows them', async () => {
  server = [{ type: 'artist', id: 'a9' }, { type: 'label', id: 'l9' }];
  const { result } = renderHook(() => useRecentSearches('u1'));
  expect(result.current).toEqual([]);
  await act(() => refreshRecentSearches('u1', AUTH));
  expect(result.current).toEqual([
    { type: 'artist', id: 'a9', name: 'Artist a9', imageUrl: undefined },
    { type: 'label', id: 'l9', name: 'Label l9' },
  ]);
  expect(calls).toEqual([{ method: 'GET', url: '/api/v1/me/recent-searches', body: undefined }]);
});

it('shows a chosen result at once and sends its type and id: remember, forget one, clear', async () => {
  const { result } = renderHook(() => useRecentSearches('u1'));
  act(() => rememberSearch('u1', CHASE, AUTH));
  expect(result.current).toEqual([CHASE]);
  await flush();
  expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/v1/me/recent-searches', body: JSON.stringify({ type: 'artist', id: 'a1' }) });
  act(() => rememberSearch('u1', RAM, AUTH));
  await flush();
  act(() => forgetSearch('u1', { type: 'artist', id: 'a1' }, AUTH));
  expect(result.current.map(entry => entry.id)).toEqual(['l1']);
  await flush();
  expect(calls[2]).toMatchObject({ method: 'DELETE', url: '/api/v1/me/recent-searches?type=artist&id=a1' });
  act(() => clearRecentSearches('u1', AUTH));
  expect(result.current).toEqual([]);
  await flush();
  expect(calls[3]).toMatchObject({ method: 'DELETE', url: '/api/v1/me/recent-searches' });
  expect(server).toEqual([]);
});

it("doesn't let a slower, older answer undo a newer change", async () => {
  server = [{ type: 'label', id: 'old' }];
  const { result } = renderHook(() => useRecentSearches('u1'));
  hold = [];
  const reading = refreshRecentSearches('u1', AUTH);
  await flush();
  act(() => rememberSearch('u1', CHASE, AUTH));
  await flush();
  // The read is answered with the list from before the change: it must not win.
  await act(async () => { for (const release of hold!.splice(0)) release(); await reading; });
  await flush();
  expect(result.current.map(entry => entry.id)).toEqual(['a1', 'old']);
});

it('keeps what is shown when the server cannot be reached, ignores signed-out moments, and drops the old typed-words list', async () => {
  localStorage.setItem('aurora.recentSearches.u1', JSON.stringify(['chase and']));
  (globalThis.fetch as jest.Mock).mockRejectedValue(new TypeError('offline'));
  const { result } = renderHook(() => useRecentSearches('u1'));
  act(() => rememberSearch('u1', CHASE, AUTH));
  await flush();
  expect(result.current).toEqual([CHASE]);
  rememberSearch(null, RAM, AUTH);
  await act(() => refreshRecentSearches(undefined, AUTH));
  expect((globalThis.fetch as jest.Mock).mock.calls).toHaveLength(1);
  await act(() => refreshRecentSearches('u1', AUTH));
  expect(localStorage.getItem('aurora.recentSearches.u1')).toBeNull();
  expect(result.current).toEqual([CHASE]);
});

it('turns server results into rows: covers by art hash, tracks playable', () => {
  expect(toRecentSearchEntry({
    type: 'album',
    item: { id: 'b1', title: 'No More Idols', artistName: 'Chase & Status', year: 2011, genres: [], releaseType: 'Album', trackCount: 1, artworkId: 'hash1', imageUrl: null, compilation: false, editionLabel: null, addedAt: null },
  } as RecentSearch)).toEqual({ type: 'album', id: 'b1', title: 'No More Idols', artist: 'Chase & Status', artUrl: '/api/art?hash=hash1&token=media' });
  expect(toRecentSearchEntry({ type: 'artist', item: { id: 'a1', name: 'Chase & Status', imageUrl: null, artworkUrl: 'https://img/x.jpg' } } as RecentSearch))
    .toMatchObject({ imageUrl: 'https://img/x.jpg' });
});

it('leaves out an entry it cannot read, not the whole list', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: { searches: [{ type: 'track', item: { id: 't' } }, asServer({ type: 'label', id: 'l1' })] } }) });
  const { result } = renderHook(() => useRecentSearches('u1'));
  await act(() => refreshRecentSearches('u1', AUTH));
  expect(result.current).toEqual([{ type: 'label', id: 'l1', name: 'Label l1' }]);
});

it('reads an artist link inside a result as that artist', () => {
  expect(artistEntryFromLink('/library/artist/a%201', 'Chase & Status')).toEqual({ type: 'artist', id: 'a 1', name: 'Chase & Status' });
  expect(artistEntryFromLink('/library/label/l1', 'x')).toBeNull();
  expect(artistEntryFromLink(null, 'x')).toBeNull();
});
