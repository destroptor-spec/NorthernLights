import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { usePlayerStore } from '../store';
import type { Track } from '../api/norsonaApi';
import { Hub } from './Hub';
// Resolve react-router through Jest's CommonJS loader, as the other component tests do.
const { MemoryRouter } = require('react-router-dom') as typeof import('react-router-dom');

/**
 * The Hub moved from /api/hub/* to API v1: collections arrive as a bare array
 * in the v1 envelope, tracks as v1 Track DTOs, and POSTs need an explicit JSON
 * content type (norsonaApiRequest doesn't add one; without it the body is
 * never parsed and v1 answers 400).
 */
const apiTrack = (id: string): Track => ({
  id, title: `Song ${id}`, artist: 'Artist', albumArtist: null, artists: ['Artist'], album: 'Album',
  genre: null, genres: [], durationSeconds: 100, trackNumber: null, discNumber: null, year: null,
  releaseType: null, compilation: false, bitrate: null, format: 'FLAC', lossless: true, fileSize: null,
  mediaEtag: null, artistId: null, albumId: null, genreId: null, loved: false, rating: 0, playCount: 0,
  lastPlayedAt: null, artworkId: null, artworkUrl: null,
  musicBrainz: { recordingId: null, trackId: null, albumId: null, artistId: null, albumArtistId: null, releaseGroupId: null, workId: null },
});

const emptySmart = {
  jumpBackIn: [], onRepeat: null, repeatRewind: null, daylist: null, artistRadios: [],
  seasonalRewind: null, yearRewind: null, wrappedYear: null, wrappedSeason: null,
};

let routes: Record<string, unknown>;
const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
  const key = `${init?.method || 'GET'} ${url.split('?')[0]}`;
  const body = key in routes ? routes[key] : {};
  return { ok: true, status: 200, json: async () => ({ data: body }), headers: { get: () => null } };
});
const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method || 'GET'} ${url}`);
const callTo = (key: string) => fetchMock.mock.calls.find(([url, init]) => `${init?.method || 'GET'} ${url}` === key);

// jsdom has no ResizeObserver; the smart-section rails use one.
(global as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const setPlaylist = jest.fn();
beforeEach(() => {
  fetchMock.mockClear();
  setPlaylist.mockClear();
  global.fetch = fetchMock as never;
  routes = {
    'GET /api/v1/hub': [{ id: 'c1', title: 'Late Night Jazz', isLlmGenerated: true, tracks: [apiTrack('t1')] }],
    'GET /api/v1/hub/smart': emptySmart,
  };
  usePlayerStore.setState({
    library: [], artists: [], albums: [{ id: 'al1', title: 'Album' }], playlists: [], isLibraryLoading: false,
    authToken: 'jwt', mediaAccessToken: 'media', streamingQuality: 'auto',
    aiConfigured: true, toasts: [],
    setPlaylist, fetchPlaylistsFromServer: jest.fn(async () => {}),
  } as never);
});

const renderHub = () => render(<MemoryRouter><Hub /></MemoryRouter>);

it('loads and plays hub collections before any library entity page arrives', async () => {
  usePlayerStore.setState({ library: [], albums: [], artists: [], isLibraryLoading: true });
  renderHub();
  const card = await screen.findByLabelText('play Late Night Jazz');
  fireEvent.click(within(card).getByLabelText('play'));
  expect(setPlaylist).toHaveBeenCalled();
  expect(calls()).toEqual(expect.arrayContaining(['GET /api/v1/hub', 'GET /api/v1/hub/smart']));
  expect(screen.queryByText('scan music into your library first')).toBeNull();
});

it('loads both hub feeds from v1 and nothing from the legacy routes', async () => {
  renderHub();
  await screen.findByLabelText('play Late Night Jazz');
  expect(calls()).toEqual(expect.arrayContaining(['GET /api/v1/hub', 'GET /api/v1/hub/smart']));
  expect(calls().filter((c) => c.includes('/api/hub'))).toEqual([]);
});

it('plays a collection with v1 tracks converted to playable ones', async () => {
  renderHub();
  const card = await screen.findByLabelText('play Late Night Jazz');
  fireEvent.click(within(card).getByLabelText('play'));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalled());
  const [tracks] = setPlaylist.mock.calls[0];
  expect(tracks.map((t: { id: string }) => t.id)).toEqual(['t1']);
  expect(tracks[0].url).toContain('/api/stream/t1/');
  expect(tracks[0].url).toContain('token=media');
});

it('fills the discover rail with the system mixes from v1 and plays them', async () => {
  routes['GET /api/v1/hub'] = [
    { id: 'engine_genre-stale_trance', title: 'Rediscover Trance', isSystem: true, isLlmGenerated: false, tracks: [apiTrack('t2')] },
    { id: 'engine_vault_x', title: 'The Vault', isSystem: true, isLlmGenerated: false, tracks: [apiTrack('t3')] },
  ];
  renderHub();
  const rail = await screen.findByLabelText('discover');
  const card = await within(rail).findByText('Rediscover Trance');
  expect(within(rail).queryByText('The Vault')).toBeNull();
  const cardRoot = card.closest('[role="button"]') as HTMLElement;
  fireEvent.click(within(cardRoot).getByLabelText('play'));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalled());
  expect(setPlaylist.mock.calls[0][0].map((t: { id: string }) => t.id)).toEqual(['t2']);
  expect(setPlaylist.mock.calls[0][0][0].url).toContain('token=media');
});

it('regenerates through v1 with a JSON body and shows why it was skipped', async () => {
  routes['GET /api/v1/hub'] = [];
  routes['POST /api/v1/hub/regenerate'] = { skipped: true, reason: 'Refresh already running', generated: 0 };
  renderHub();
  fireEvent.click(await screen.findByLabelText('generate playlists'));
  await screen.findByText(/Refresh already running/);
  const [, init] = callTo('POST /api/v1/hub/regenerate')!;
  expect(new Headers(init!.headers).get('Content-Type')).toBe('application/json');
  expect(JSON.parse(String(init!.body))).toEqual({ force: true });
});

it('toasts when regeneration starts and how many playlists it made', async () => {
  routes['POST /api/v1/hub/regenerate'] = { skipped: false, reason: null, generated: 4 };
  renderHub();
  fireEvent.click(await screen.findByLabelText('refresh hub'));
  const messages = () => usePlayerStore.getState().toasts.map((t) => t.message);
  expect(messages()).toContain('Regenerating hub playlists… this can take a minute.');
  await waitFor(() => expect(messages()).toContain('Hub refreshed. 4 playlists generated.'));
});

it('opens an artist radio through v1 with a JSON body', async () => {
  routes['GET /api/v1/hub/smart'] = {
    ...emptySmart,
    artistRadios: [{ artistId: 'a1', artistName: 'Tove Lo', imageUrl: null, recentPlays: 3, withArtists: [] }],
  };
  routes['POST /api/v1/hub/artist-radio'] = { id: 'radio1', title: 'Tove Lo radio', tracks: [] };
  renderHub();
  fireEvent.click(await screen.findByText('Tove Lo radio'));
  await waitFor(() => expect(callTo('POST /api/v1/hub/artist-radio')).toBeTruthy());
  const [, init] = callTo('POST /api/v1/hub/artist-radio')!;
  expect(new Headers(init!.headers).get('Content-Type')).toBe('application/json');
  expect(JSON.parse(String(init!.body))).toEqual({ artistId: 'a1' });
});

const jumpArtist = { type: 'artist', id: 'artist-1', title: 'Test Artist', subtitle: 'Artist', imageUrl: null, lastPlayedAt: 123 };

it.each(['image_url', 'artwork_url'] as const)('updates Jump back in when a later artist page supplies %s', async field => {
  routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [jumpArtist] };
  renderHub();
  const tile = await screen.findByLabelText('open Test Artist');
  expect(tile.querySelector('img')).toBeNull();
  const requestsBefore = fetchMock.mock.calls.length;
  act(() => usePlayerStore.setState({ artists: [{ id: 'artist-1', name: 'Test Artist', [field]: '/portrait.jpg' }] }));
  await waitFor(() => expect(tile.querySelector('img')?.getAttribute('src')).toBe('/portrait.jpg'));
  expect(fetchMock.mock.calls).toHaveLength(requestsBefore);
});

it("shows a tile's cover from the Hub's own answer, before the album list is there", async () => {
  routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [{ type: 'album', id: 'al1', title: 'North', subtitle: 'A', imageUrl: null, artHash: 'abc', lastPlayedAt: 1 }] };
  usePlayerStore.setState({ albums: [], mediaAccessToken: null });
  renderHub();
  const tile = await screen.findByLabelText('open North');
  expect(tile.querySelector('img')?.getAttribute('src')).toBe('/api/art?hash=abc&size=256');
});

it('keeps a supplied Hub portrait ahead of entity and track fallbacks', async () => {
  routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [{ ...jumpArtist, imageUrl: '/hub.jpg' }] };
  usePlayerStore.setState({ artists: [{ id: 'artist-1', name: 'Test Artist', image_url: '/entity.jpg' }] });
  renderHub();
  const tile = await screen.findByLabelText('open Test Artist');
  expect(tile.querySelector('img')?.getAttribute('src')).toBe('/hub.jpg');
});

it('accepts a portrait-only Hub refresh without another play', async () => {
  jest.useFakeTimers();
  try {
    routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [jumpArtist] };
    const view = renderHub();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByLabelText('open Test Artist').querySelector('img')).toBeNull();
    routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [{ ...jumpArtist, imageUrl: '/new-portrait.jpg' }] };
    await act(async () => { await jest.advanceTimersByTimeAsync(30000); });
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    expect(screen.getByLabelText('open Test Artist').querySelector('img')?.getAttribute('src')).toBe('/new-portrait.jpg');
    view.unmount();
  } finally {
    jest.useRealTimers();
  }
});

describe('the header while something plays', () => {
  const playing = (artistId?: string) => usePlayerStore.setState({
    playlist: [{ id: 'p1', title: 'Ghost Assassin', artist: 'Maduk', album: 'Never Give Up', artistId, artUrl: '/art/cover.jpg' }],
    currentIndex: 0, resumeStalenessDays: 0,
  } as never);

  it('fills with a picture of the playing artist, one of theirs at random, never the cover', async () => {
    playing('ar-maduk');
    usePlayerStore.setState({ artists: [{ id: 'ar-maduk', name: 'Maduk', artwork_url: 'https://assets.fanart.tv/banner.jpg' }] } as never);
    routes['GET /api/v1/artists/ar-maduk/hero-images'] = { images: [
      { url: 'https://assets.fanart.tv/one.jpg', provider: 'fanarttv', label: null },
      { url: 'https://assets.fanart.tv/two.jpg', provider: 'fanarttv', label: null },
    ] };
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.75);
    try {
      renderHub();
      await screen.findByText('Ghost Assassin');
      const header = document.querySelector('.hub-header')!;
      // Straight to the picked picture: the stored banner never shows first.
      const layers = () => [...header.querySelectorAll('.hub-header-backdrop img')].map((img) => img.getAttribute('src'));
      await waitFor(() => expect(layers()).toEqual([
        `/api/providers/external/proxy-image?url=${encodeURIComponent('https://assets.fanart.tv/two.jpg')}`,
      ]));
      expect([...header.querySelectorAll('img')].map((img) => img.getAttribute('src'))).not.toContain(
        expect.stringContaining('cover.jpg'),
      );
    } finally {
      random.mockRestore();
    }
  });

  it('uses the artist\'s stored banner when the providers have no pictures, and nothing without one', async () => {
    playing('ar-maduk');
    usePlayerStore.setState({ artists: [{ id: 'ar-maduk', name: 'Maduk', artwork_url: 'https://assets.fanart.tv/banner.jpg' }] } as never);
    routes['GET /api/v1/artists/ar-maduk/hero-images'] = { images: [] };
    const { unmount } = renderHub();
    await screen.findByText('Ghost Assassin');
    await waitFor(() => expect(document.querySelector('.hub-header-backdrop img')?.getAttribute('src')).toBe('https://assets.fanart.tv/banner.jpg'));
    unmount();

    playing(undefined);
    renderHub();
    await screen.findByText('Ghost Assassin');
    expect(document.querySelector('.hub-header-backdrop')).toBeNull();
  });
});

it('keeps the last artist\'s picture until the next artist\'s pictures arrive, then changes once', async () => {
  const song = (artistId: string) => usePlayerStore.setState({
    playlist: [{ id: `p-${artistId}`, title: `Song by ${artistId}`, artist: artistId, album: 'A', artistId }],
    currentIndex: 0, resumeStalenessDays: 0,
  } as never);
  usePlayerStore.setState({ artists: [
    { id: 'ar1', name: 'One', artwork_url: 'https://x/one-banner.jpg' },
    { id: 'ar2', name: 'Two', artwork_url: 'https://x/two-banner.jpg' },
  ] } as never);
  routes['GET /api/v1/artists/ar1/hero-images'] = { images: [{ url: 'https://x/one-bg.jpg', provider: 'fanarttv', label: null }] };
  let answer: (value: unknown) => void = () => {};
  const late = new Promise((resolve) => { answer = resolve; });
  const plain = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/artists/ar2/hero-images')) {
      await late;
      return { ok: true, status: 200, json: async () => ({ data: { images: [{ url: 'https://x/two-bg.jpg', provider: 'fanarttv', label: null }] } }), headers: { get: () => null } };
    }
    return plain(url, init);
  });
  try {
    song('ar1');
    renderHub();
    const proxied = (url: string) => `/api/providers/external/proxy-image?url=${encodeURIComponent(url)}`;
    const layers = () => [...document.querySelectorAll('.hub-header-backdrop img')].map((img) => img.getAttribute('src'));
    await waitFor(() => expect(layers()).toEqual([proxied('https://x/one-bg.jpg')]));
    act(() => { song('ar2'); });
    await screen.findByText('Song by ar2');
    // Two's banner is known at once, but it doesn't flash in before their pick.
    expect(layers()).toEqual([proxied('https://x/one-bg.jpg')]);
    await act(async () => { answer(null); });
    await waitFor(() => expect(layers()).toEqual([proxied('https://x/one-bg.jpg'), proxied('https://x/two-bg.jpg')]));
  } finally {
    fetchMock.mockImplementation(plain);
  }
});

describe('the header with nothing queued', () => {
  const newAlbums = () => usePlayerStore.setState({
    playlist: [], currentIndex: null, lastOpenedAlbum: null,
    albums: [
      { id: 'al-new', title: 'Fresh Album', artist_name: 'Newcomer', art_hash: 'hnew', created_at: new Date().toISOString() },
      { id: 'al-old', title: 'Older Album', artist_name: 'Veteran', art_hash: 'hold', created_at: '2026-01-02T00:00:00Z' },
    ],
    artists: [],
  } as never);

  it('shows the newest albums one after another, with no arrows or dots, and opens one', async () => {
    jest.useFakeTimers();
    try {
      newAlbums();
      renderHub();
      expect(await screen.findByText('Fresh Album')).toBeTruthy();
      expect(screen.getByText('new album')).toBeTruthy();
      expect(screen.getByText('added today')).toBeTruthy();
      expect(document.querySelector('.hub-header-backdrop img')!.getAttribute('src')).toBe('/api/art?hash=hnew&token=media');
      expect(screen.queryByRole('button', { name: /next|previous|slide/i })).toBeNull();
      // 14 s later the next slide; its picture fades in over the last one.
      act(() => { jest.advanceTimersByTime(14_000); });
      expect(screen.getByText('Older Album')).toBeTruthy();
      expect([...document.querySelectorAll('.hub-header-backdrop img')].map((img) => img.getAttribute('src')))
        .toEqual(['/api/art?hash=hnew&token=media', '/api/art?hash=hold&token=media']);
      // The pointer on it holds it.
      fireEvent.mouseEnter(document.querySelector('.hub-slides')!);
      act(() => { jest.advanceTimersByTime(30_000); });
      expect(screen.getByText('Older Album')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'open Older Album by Veteran' }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('is the song again once something is queued', async () => {
    newAlbums();
    usePlayerStore.setState({
      playlist: [{ id: 'p1', title: 'Ghost Assassin', artist: 'Maduk', album: 'Never Give Up', artUrl: '/art/cover.jpg' }],
      currentIndex: 0, resumeStalenessDays: 0,
    } as never);
    renderHub();
    expect(await screen.findByText('Ghost Assassin')).toBeTruthy();
    expect(screen.queryByText('Fresh Album')).toBeNull();
  });
});

it('marks the playing song with the bars on its cover (phones) and the chip beside the words (wider screens)', async () => {
  usePlayerStore.setState({
    playlist: [{ id: 'p1', title: 'Ghost Assassin', artist: 'Maduk', album: 'Never Give Up', artUrl: '/art/cover.jpg' }],
    currentIndex: 0, resumeStalenessDays: 0, playbackState: 'playing',
  } as never);
  renderHub();
  await screen.findByText('Ghost Assassin');
  // Both are in the page; CSS shows the bars on phones and the chip from 768 px up.
  const onCover = document.querySelector('.hub-resume-art .hub-resume-art-bars .np-bars')!;
  expect(onCover.getAttribute('data-state')).toBe('playing');
  expect(onCover.closest('.hub-resume-art-bars')!.textContent).toBe('');
  expect(document.querySelector('.hub-resume-status--playing .np-badge')!.textContent).toBe('now playing');
});

describe('the Hub cards\' menus (right-click, the menu key, a long press)', () => {
  const addTracksToQueue = jest.fn();
  beforeEach(() => {
    addTracksToQueue.mockClear();
    usePlayerStore.setState({ addTracksToQueue, addToast: jest.fn(), getAuthHeader: () => ({}) } as never);
  });

  it('gives a "for you" playlist Play, Add to Queue and Pin', async () => {
    renderHub();
    const card = await screen.findByLabelText('play Late Night Jazz');
    fireEvent.contextMenu(card, { clientX: 40, clientY: 50 });
    expect(await screen.findByText('Add to Queue')).toBeTruthy();
    expect(screen.getByText('Pin')).toBeTruthy();
    fireEvent.click(screen.getByText('Add to Queue'));
    await waitFor(() => expect(addTracksToQueue).toHaveBeenCalled());
    const [queued, options] = addTracksToQueue.mock.calls[0];
    expect(queued.map((t: { id: string }) => t.id)).toEqual(['t1']);
    expect(options).toMatchObject({ undo: true, message: 'Added "Late Night Jazz" to queue.' });
    // Left click still opens it, with no menu in the way.
    expect(screen.queryByText('Add to Queue')).toBeNull();
  });

  it('plays an artist tile from its menu, with the artist as the source', async () => {
    routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [{ type: 'artist', id: 'ar1', title: 'Maduk', subtitle: 'artist', imageUrl: null, lastPlayedAt: null }] };
    routes['GET /api/v1/artists/ar1'] = { tracks: [apiTrack('a1'), apiTrack('a2')] };
    renderHub();
    fireEvent.contextMenu(await screen.findByLabelText('open Maduk'), { clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByText('Play'));
    await waitFor(() => expect(setPlaylist).toHaveBeenCalled());
    const [tracks, index, source] = setPlaylist.mock.calls[0] as unknown as [Array<{ id: string }>, number, unknown];
    expect(tracks.map((t) => t.id)).toEqual(['a1', 'a2']);
    expect(index).toBe(0);
    expect(source).toEqual({ kind: 'artist', id: 'ar1', name: 'Maduk' });
  });

  it('gives an album tile the album menu', async () => {
    routes['GET /api/v1/hub/smart'] = { ...emptySmart, jumpBackIn: [{ type: 'album', id: 'al9', title: 'Kid A', subtitle: 'Radiohead', imageUrl: null, lastPlayedAt: null }] };
    renderHub();
    fireEvent.contextMenu(await screen.findByLabelText('open Kid A'), { clientX: 10, clientY: 10 });
    expect(await screen.findByText('Play Album')).toBeTruthy();
    expect(screen.getAllByText('Radiohead')).toHaveLength(2); // the tile, and the menu's header
  });

  it('makes an artist radio only when its menu asks to play it', async () => {
    routes['GET /api/v1/hub/smart'] = { ...emptySmart, artistRadios: [{ artistId: 'ar2', artistName: 'ATB', imageUrl: null, withArtists: [] }] };
    routes['POST /api/v1/hub/artist-radio'] = { id: 'radio-1' };
    usePlayerStore.setState({
      fetchPlaylistsFromServer: jest.fn(async () => {
        usePlayerStore.setState({ playlists: [{ id: 'radio-1', title: 'ATB radio', tracks: [{ id: 'r1', path: '/r1' }] }] } as never);
      }),
    } as never);
    renderHub();
    fireEvent.contextMenu(await screen.findByLabelText('open ATB radio'), { clientX: 10, clientY: 10 });
    expect(callTo('POST /api/v1/hub/artist-radio')).toBeUndefined();
    fireEvent.click(await screen.findByText('Play Radio'));
    await waitFor(() => expect(setPlaylist).toHaveBeenCalled());
    expect(callTo('POST /api/v1/hub/artist-radio')).toBeTruthy();
  });
});

describe('with the Hub as last seen', () => {
  const { clearHubSnapshot, saveHubSnapshot } = jest.requireActual<typeof import('../utils/hubSnapshot')>('../utils/hubSnapshot');
  beforeEach(() => usePlayerStore.setState({ currentUser: { id: 'u1', username: 'u', role: 'user' } } as never));
  afterEach(() => { clearHubSnapshot(); usePlayerStore.setState({ currentUser: null } as never); });

  it('is complete on the first frame, with no skeleton', () => {
    saveHubSnapshot('u1', { collections: [{ id: 'c0', title: 'Yesterday Mix', isLlmGenerated: true, tracks: [apiTrack('t1')] }], smart: emptySmart });
    const { container } = renderHub();
    expect(screen.queryByLabelText('play Yesterday Mix')).not.toBeNull();
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  it('settles on the server\'s answer behind it', async () => {
    saveHubSnapshot('u1', { collections: [{ id: 'c0', title: 'Yesterday Mix', isLlmGenerated: true, tracks: [apiTrack('t1')] }], smart: emptySmart });
    renderHub();
    await screen.findByLabelText('play Late Night Jazz');
    expect(screen.queryByLabelText('play Yesterday Mix')).toBeNull();
  });

  it('never shows another account\'s Hub', () => {
    saveHubSnapshot('u2', { collections: [{ id: 'c0', title: 'Yesterday Mix', isLlmGenerated: true, tracks: [apiTrack('t1')] }] });
    renderHub();
    expect(screen.queryByLabelText('play Yesterday Mix')).toBeNull();
  });
});
