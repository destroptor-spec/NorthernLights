import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TextDecoder, TextEncoder } from 'util';

Object.assign(globalThis, { TextDecoder, TextEncoder });

const { MemoryRouter, Route, Routes, useLocation } = require('react-router-dom') as typeof import('react-router-dom');

var mockStoreState: Record<string, any>;

jest.mock('../store', () => {
  const usePlayerStore = (selector: (state: Record<string, any>) => unknown) => selector(mockStoreState);
  usePlayerStore.getState = () => mockStoreState;
  return { usePlayerStore };
});

jest.mock('./AlbumArt', () => ({
  AlbumArt: () => <span data-testid="album-art" />,
}));

jest.mock('./LoveButton', () => ({
  LoveButton: () => <button type="button" aria-label="Like track" />,
}));

const { GlobalSearch } = require('./GlobalSearch') as typeof import('./GlobalSearch');

// A complete API v1 Track; search now returns these instead of raw rows.
const v1Track = (overrides: Record<string, unknown>) => ({
  id: 'track-1', title: 'Track', artist: null, albumArtist: null, artists: [], album: null,
  genre: null, genres: [], durationSeconds: 100, trackNumber: null, discNumber: null, year: null,
  releaseType: null, compilation: false, bitrate: null, format: 'FLAC', lossless: true, fileSize: null,
  mediaEtag: null, artistId: null, albumId: null, genreId: null, loved: false, rating: 0, playCount: 0,
  lastPlayedAt: null, artworkId: null, artworkUrl: null,
  musicBrainz: { recordingId: null, trackId: null, albumId: null, artistId: null, albumArtistId: null, releaseGroupId: null, workId: null },
  ...overrides,
});
const v1Ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data, meta: { requestId: 'test' } }), headers: { get: () => null } });

const LocationProbe = () => {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
};

function renderGlobalSearch(initialPath = '/library') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="*" element={<><GlobalSearch /><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

function groupedTrackResponse() {
  return v1Ok({
    artists: [],
    albums: [],
    tracks: [v1Track({ id: 'track-1', title: 'Exact Track', artist: 'NTO', artists: ['NTO'], album: 'Exact Album', albumId: 'album-1' })],
  });
}

describe('GlobalSearch navigation', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));
    mockStoreState = {
      setPlaylist: jest.fn(),
      openContextMenu: jest.fn(),
      hydrateTracks: (tracks: unknown[]) => tracks,
      getAuthHeader: () => ({ Authorization: 'Bearer token' }),
      artists: [{ id: 'artist-1', name: 'NTO' }],
    };
    globalThis.fetch = jest.fn() as jest.Mock;
  });

  afterEach(() => {
    document.body.style.overflow = '';
  });

  it("as the phone's bottom-bar tab it opens the full-screen search at any width, and reads as open on /search", () => {
    render(
      <MemoryRouter initialEntries={['/search?q=nto']}>
        <GlobalSearch variant="tab" />
      </MemoryRouter>,
    );
    const tab = screen.getByRole('button', { name: 'Search' });
    expect(tab.className).toBe('mobile-tab');
    expect(tab.hasAttribute('data-active')).toBe(true);
    fireEvent.click(tab);
    const dialog = screen.getByRole('dialog', { name: 'Library search' });
    // It grows out of the button: the circle's centre and radius are set.
    expect(dialog.style.getPropertyValue('--search-x')).toMatch(/px$/);
    expect(dialog.style.getPropertyValue('--search-r')).toMatch(/px$/);
    // The field is at the bottom, after the results.
    expect(dialog.lastElementChild?.contains(screen.getByRole('searchbox', { name: 'Search library' }))).toBe(true);
    expect(dialog.firstElementChild?.className).toBe('global-search-mobile-results');
  });

  it('remembers the result chosen (not the words typed), and lists it under "Your last searches" before typing', async () => {
    const { resetRecentSearchesCache } = require('../utils/recentSearches') as typeof import('../utils/recentSearches');
    localStorage.clear();
    resetRecentSearchesCache();
    mockStoreState.currentUser = { id: 'u1', username: 'listener', role: 'user' };
    const chase = { id: 'artist-cs', name: 'Chase & Status', imageUrl: 'https://img/cs.jpg', artworkUrl: null, genres: [], artistType: null, area: null, lifeSpanBegin: null };
    // The server keeps the chosen results; everything else is the search.
    let kept: Array<{ type: string; id: string }> = [];
    const posted: unknown[] = [];
    (globalThis.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit = {}) => {
      if (!String(url).startsWith('/api/v1/me/recent-searches')) return v1Ok({ artists: [chase], albums: [], tracks: [], labels: [] });
      const query = new URL(String(url), 'http://x').searchParams;
      if (init.method === 'POST') {
        const ref = JSON.parse(String(init.body));
        posted.push(ref);
        kept = [ref, ...kept.filter(old => old.id !== ref.id)];
      }
      if (init.method === 'DELETE') kept = query.get('id') === null ? [] : kept.filter(old => old.id !== query.get('id'));
      return v1Ok({ searches: kept.map(() => ({ type: 'artist', item: chase })) });
    });
    render(
      <MemoryRouter initialEntries={['/library']}>
        <GlobalSearch variant="tab" />
        <LocationProbe />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.queryByText('Your last searches')).toBeNull();

    // Typing alone, or "See all results", records nothing.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Chase and' } });
    fireEvent.click(await screen.findByRole('link', { name: /See all results/ }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    expect(posted).toEqual([]);

    // Choosing the artist records the artist.
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Chase and ' } });
    fireEvent.click(await screen.findByRole('button', { name: /Chase & Status/ }));
    expect(screen.getByTestId('location').textContent).toBe('/library/artist/artist-cs');
    expect(posted).toEqual([{ type: 'artist', id: 'artist-cs' }]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });

    // Before typing, it is listed as the artist, with its picture.
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Your last searches')).toBeTruthy();
    const list = screen.getByRole('list');
    expect(list.textContent).toContain('Chase & Status');
    expect(list.textContent).toContain('Artist');
    expect(list.textContent).not.toContain('Chase and');
    expect(list.querySelector('img')?.getAttribute('src')).toBe('https://img/cs.jpg');

    // Choosing it again opens the artist and moves it up; × forgets it.
    fireEvent.click(screen.getByRole('button', { name: /^Chase & Status/ }));
    expect(posted).toHaveLength(2);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Chase & Status from your last searches' }));
    expect(screen.queryByText('Your last searches')).toBeNull();
    expect(screen.getByText('Search artists, albums & tracks')).toBeTruthy();
    await act(async () => { await Promise.resolve(); });
    expect(kept).toEqual([]);
  });

  it('opens the dedicated results route only when the search is submitted', () => {
    renderGlobalSearch();
    fireEvent.click(screen.getByText('Search'));
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'NTO' } });

    expect(screen.getByTestId('location').textContent).toBe('/library');
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(screen.getByTestId('location').textContent).toBe('/search?q=NTO');
  });

  it('opens a selectable route query and returns focus on Escape', () => {
    renderGlobalSearch('/search?q=Pablo+Honey');
    const trigger = screen.getByRole('button', { name: 'Search' });
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByRole('searchbox') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('Pablo Honey');
    expect(input.selectionEnd).toBe(input.value.length);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search' }));
  });

  it('removes stale actions while typing, even when aborted requests resolve late', async () => {
    let finish!: (data: unknown) => void;
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce(groupedTrackResponse())
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(v1Ok({ tracks: [], albums: [], artists: [] }));
    renderGlobalSearch();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'first' } });
    expect(await screen.findByRole('button', { name: 'Play Exact Track' })).toBeTruthy();
    fireEvent.change(input, { target: { value: 'second' } });
    expect(screen.queryByRole('button', { name: 'Play Exact Track' })).toBeNull();
    expect(screen.getByText('Searching…')).toBeTruthy();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    fireEvent.change(input, { target: { value: 'third' } });
    await act(async () => finish(groupedTrackResponse()));
    expect(await screen.findByText(/No results found for.*third/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play Exact Track' })).toBeNull();
  });

  it('retries a failed request and opens all results on click', async () => {
    (globalThis.fetch as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(groupedTrackResponse());
    renderGlobalSearch();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NTO' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Play Exact Track' })).toBeTruthy();
    expect(screen.getByText(/· Exact Album/)).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'See all results for “NTO”' }));
    expect(screen.getByTestId('location').textContent).toBe('/search?q=NTO');
  });

  it('lists record labels as their own group and opens the label page', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValue(v1Ok({
      artists: [{ id: 'artist-1', name: 'Liquicity', imageUrl: null }], albums: [], tracks: [],
      labels: [{ id: 'label-1', name: 'Liquicity' }],
    }));
    renderGlobalSearch();
    fireEvent.click(screen.getByText('Search'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Liquicity' } });
    expect(await screen.findByText('Record labels')).toBeTruthy();
    const label = screen.getByRole('link', { name: /Liquicity\s*Record label/ });
    expect(label.getAttribute('href')).toBe('/library/label/label-1');
    // The same-name artist stays a result of its own.
    expect(screen.getByRole('button', { name: /Liquicity/ })).toBeTruthy();
    fireEvent.click(label);
    expect(screen.getByTestId('location').textContent).toBe('/library/label/label-1');
  });

  it('plays from artwork without navigating away', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValue(groupedTrackResponse());
    renderGlobalSearch();
    fireEvent.click(screen.getByText('Search'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NTO' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Play Exact Track' }));
    expect(String((globalThis.fetch as jest.Mock).mock.calls[0][0])).toBe('/api/v1/search?q=NTO&artistLimit=5&albumLimit=5&trackLimit=10&labelLimit=3&types=artist,album,track,label');
    expect(mockStoreState.setPlaylist).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'track-1' }),
    ], 0);
    expect(screen.getByTestId('location').textContent).toBe('/library');
  });

  it('opens and targets a track album from the live result text', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValue(groupedTrackResponse());
    renderGlobalSearch();
    fireEvent.click(screen.getByText('Search'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NTO' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Open Exact Album and highlight Exact Track' }));
    expect(screen.getByTestId('location').textContent).toBe('/library/album/album-1?track=track-1');
    expect(mockStoreState.setPlaylist).not.toHaveBeenCalled();
  });

  it('shows year and length for recordings with identical artist, title and album', async () => {
    const same = { title: 'Echo', artist: 'NTO', album: 'Live' };
    (globalThis.fetch as jest.Mock).mockResolvedValue(v1Ok({ tracks: [
      v1Track({ ...same, id: 'a', year: 2011, durationSeconds: 180 }),
      v1Track({ ...same, id: 'b', year: 2020, durationSeconds: 245 }),
    ] }));
    renderGlobalSearch();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Echo' } });
    expect(await screen.findByText(/Live · 2011 · 3:00/)).toBeTruthy();
    expect(screen.getByText(/Live · 2020 · 4:05/)).toBeTruthy();
  });

  it('links a live track artist to the artist page', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValue(groupedTrackResponse());
    renderGlobalSearch();
    fireEvent.click(screen.getByText('Search'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NTO' } });

    fireEvent.click(await screen.findByRole('link', { name: 'NTO' }));
    expect(screen.getByTestId('location').textContent).toBe('/library/artist/artist-1');
    expect(mockStoreState.setPlaylist).not.toHaveBeenCalled();
  });

  it('collapses back to the pill on outside click when no results dropdown is shown (#16)', () => {
    renderGlobalSearch();
    fireEvent.click(screen.getByText('Search'));
    expect(screen.queryByRole('searchbox')).not.toBeNull(); // expanded

    // Empty query → no results dropdown is mounted. Clicking outside the field
    // must still collapse it back to the pill (regression: it used to stay open
    // because the outside-click check required a mounted dropdown ref).
    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole('searchbox')).toBeNull(); // collapsed
    expect(screen.getByText('Search')).toBeTruthy();     // pill restored
  });
});
