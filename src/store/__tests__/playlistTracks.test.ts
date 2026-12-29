import { usePlayerStore, type Playlist } from '../index';
import { playlistCovers, playlistTrackCount } from '../../utils/playlistTracks';

/**
 * The playlist list has no tracks; the store reads a playlist's when they are
 * needed. The server takes a playlist's whole track list, so a list that
 * was never loaded must not be saved: it would empty the playlist.
 */
const fields = { title: 'Mine', description: null, ownerUsername: null, isOwner: true, isSystem: false, isGenerated: false, generationSource: 'manual', pinned: false, private: false, readOnly: false, createdAt: null };
const summary = (id: string, trackCount: number) => ({ id, ...fields, trackCount, coverUrls: ['/api/art?hash=x&sig=1'] });
const apiTrack = (id: string) => ({ id, title: id, artist: 'A', album: 'B', artists: [], artworkUrl: `/api/art?hash=${id}&sig=1`, musicBrainz: {}, genres: [] });
const full = (id: string, ids: string[]) => ({ id, ...fields, tracks: ids.map((t) => ({ track: apiTrack(t), addedAt: null })) });

type Answer = unknown | (() => unknown);
let answers: Record<string, Answer>;
let calls: Array<{ key: string; body: any }>;
const store = () => usePlayerStore.getState();
const mine = () => store().playlists.find((p) => p.id === 'p1') as Playlist;
const ids = () => mine().tracks?.map((t) => t.id);
const puts = () => calls.filter((c) => c.key.startsWith('PUT')).map((c) => c.body.trackIds);

beforeEach(() => {
  calls = [];
  answers = { 'GET /playlists/summaries': [summary('p1', 2)], 'GET /playlists/p1': full('p1', ['a', 'b']) };
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${String(url).replace(/^.*\/api\/v1/, '')}`;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    let answer = key in answers ? answers[key] : key.startsWith('PUT') ? full('p1', body.trackIds) : undefined;
    if (typeof answer === 'function') answer = await answer();
    const ok = answer !== undefined;
    return { ok, status: ok ? 200 : 503, headers: { get: () => 'application/json' }, json: async () => (ok ? { data: answer } : { error: { code: 'X', message: 'no' } }), text: async () => '' };
  }) as never;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  usePlayerStore.setState({ authToken: 'jwt', mediaAccessToken: 'm', playlists: [], discoverPlaylists: [], library: [] });
});
afterEach(() => jest.restoreAllMocks());

test('the list has counts and covers, and the tracks come when asked, once for two askers', async () => {
  await store().fetchPlaylistsFromServer();
  expect(mine().tracks).toBeUndefined();
  expect(playlistTrackCount(mine())).toBe(2);
  expect(playlistCovers(mine())[0]).toContain('/api/art?hash=x&sig=1&token=m');

  const [one, two] = await Promise.all([store().loadPlaylistTracks('p1'), store().loadPlaylistTracks('p1')]);
  expect([one, two].map((list) => list.map((t) => t.id))).toEqual([['a', 'b'], ['a', 'b']]);
  await store().loadPlaylistTracks('p1');
  expect(calls.filter((c) => c.key === 'GET /playlists/p1')).toHaveLength(1);
});

test('after the list is read again the tracks still show, and are read again before use', async () => {
  await store().fetchPlaylistsFromServer();
  await store().loadPlaylistTracks('p1');
  answers['GET /playlists/summaries'] = [summary('p1', 3)];
  answers['GET /playlists/p1'] = full('p1', ['a', 'b', 'c']);
  await store().fetchPlaylistsFromServer();
  expect(ids()).toEqual(['a', 'b']);
  expect(playlistTrackCount(mine())).toBe(3);
  expect((await store().loadPlaylistTracks('p1')).map((t) => t.id)).toEqual(['a', 'b', 'c']);
});

test('adding to a playlist that was never opened keeps its tracks', async () => {
  await store().fetchPlaylistsFromServer();
  await store().addTracksToUserPlaylist('p1', ['new']);
  expect(puts()).toEqual([['a', 'b', 'new']]);
  expect(ids()).toEqual(['a', 'b', 'new']);
});

test('nothing is saved when the tracks could not be read', async () => {
  await store().fetchPlaylistsFromServer();
  delete answers['GET /playlists/p1'];
  await expect(store().addTracksToUserPlaylist('p1', ['new'])).rejects.toBeTruthy();
  expect(puts()).toEqual([]);
});

test('two adds at once keep both', async () => {
  usePlayerStore.setState({ library: ['x', 'y'].map((id) => ({ id, path: `/${id}` })) as never });
  await store().fetchPlaylistsFromServer();
  await Promise.all([store().addTracksToUserPlaylist('p1', ['x']), store().addTracksToUserPlaylist('p1', ['y'])]);
  expect(puts().at(-1)).toEqual(['a', 'b', 'x', 'y']);
  expect(ids()).toEqual(['a', 'b', 'x', 'y']);
});

test('a read that started before a change does not undo it', async () => {
  await store().fetchPlaylistsFromServer();
  await store().loadPlaylistTracks('p1');
  let answerRead!: (value: unknown) => void;
  answers['GET /playlists/p1'] = () => new Promise((resolve) => { answerRead = resolve; });
  const read = store().fetchPlaylistFromServer('p1');
  await store().replaceTracksInUserPlaylist('p1', ['b']);
  answerRead(full('p1', ['a', 'b']));
  await read;
  expect(ids()).toEqual(['b']);
});

test('a change the server refuses is taken back', async () => {
  await store().fetchPlaylistsFromServer();
  await store().loadPlaylistTracks('p1');
  answers['PUT /playlists/p1/tracks'] = undefined;
  await expect(store().replaceTracksInUserPlaylist('p1', ['b'])).rejects.toBeTruthy();
  expect(ids()).toEqual(['a', 'b']);
});

test('a fresh start shows the playlists as last seen, without tracks, until the server answers', async () => {
  usePlayerStore.setState({ currentUser: { id: 'u1', username: 'u1', role: 'user' } });
  await store().fetchPlaylistsFromServer();
  usePlayerStore.setState({ playlists: [], mediaAccessToken: 'new' });
  let answer = (_: unknown) => {};
  answers['GET /playlists/summaries'] = () => new Promise((resolve) => { answer = resolve; });
  const asking = store().fetchPlaylistsFromServer();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(playlistTrackCount(mine())).toBe(2);
  expect(mine().tracks).toBeUndefined();
  expect(playlistCovers(mine())[0]).toContain('token=new');
  answer([summary('p1', 3)]);
  await asking;
  expect(playlistTrackCount(mine())).toBe(3);
  usePlayerStore.setState({ currentUser: null });
});
