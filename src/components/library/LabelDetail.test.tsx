import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { LabelDetail } from './LabelDetail';
import { usePlayerStore } from '../../store';

jest.mock('../../hooks/useInView', () => ({ useInView: () => [() => {}, false] }));
jest.mock('../../hooks/useDominantColor', () => ({ useDominantColor: () => ({ colors: [] }) }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
// The v1 → playable conversion has its own tests; the fixture tracks are partial.
jest.mock('../../utils/playableTracks', () => ({ toPlayableTracks: (tracks: unknown[]) => tracks }));

const ok = (data: unknown, page?: { nextCursor: string | null }) =>
  ({ ok: true, status: 200, json: async () => ({ data, ...(page ? { page } : {}), meta: {} }) }) as Response;
const missing = () => ({ ok: false, status: 404, headers: new Headers(), json: async () => ({ error: { code: 'LABEL_NOT_FOUND', message: 'Label not found.' } }) }) as Response;
const originalFetch = global.fetch;

const album = (id: string, title: string, trackCount = 10) =>
  ({ id, title, artistName: 'Maduk', year: 2015, genres: [], releaseType: 'Album', trackCount, artworkId: null, imageUrl: null, compilation: false, editionLabel: null });
const track = (id: string) => ({ id, title: `Song ${id}`, artist: 'Maduk', album: 'Never Give Up', duration: 200 });

let fetchMock: jest.Mock;
let popular: Response | null;
let about: Response;
const noAbout = {
  movedTo: null, musicBrainzId: null, logo: null, type: null, area: null, founded: null, dissolved: null, labelCode: null,
  description: null, links: [], partOf: [], formerly: [], renamedTo: [], imprints: [], founders: [], signedArtists: [],
};
const setPlaylist = jest.fn(async () => {});

beforeEach(() => {
  popular = ok({ source: 'listenbrainz', tracks: [{ track: track('p1'), listens: 1200, listeners: 80 }] });
  about = ok(noAbout);
  fetchMock = jest.fn(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path === '/api/v1/labels/l1') {
      return ok({ label: { id: 'l1', name: 'Liquicity' }, trackCount: 297, releaseCount: 22, artistCount: 1, artworkId: null });
    }
    if (path === '/api/v1/labels/gone') return missing();
    // Narrowed to Drum n Bass from Genre Browse, with a radio.
    if (path === '/api/v1/labels/l1?style=58') {
      return ok({
        label: { id: 'l1', name: 'Liquicity' }, trackCount: 120, releaseCount: 9, artistCount: 1, artworkId: null,
        filter: { genre: 'Electronic', styleId: 58, style: 'Drum n Bass' }, radioAvailable: true,
      });
    }
    if (path === '/api/v1/labels/l1?style=999') return { ok: false, status: 400, headers: new Headers(), json: async () => ({ error: { code: 'INVALID_LABEL_FILTER', message: 'x' } }) } as Response;
    if (path === '/api/v1/labels/l1/releases?style=58&limit=24') return ok([{ album: album('a9', 'Liquicity Drum & Bass'), trackCount: 12 }], { nextCursor: null });
    if (path === '/api/v1/labels/l1/play?style=58') return ok([track('d1')]);
    if (path === '/api/v1/labels/l1/radio?style=58') return ok({ title: 'Liquicity · Drum n Bass Radio', tracks: [track('r1'), track('r2')] });
    if (path.startsWith('/api/v1/labels/l1/releases?limit=24&cursor=c2')) return ok([{ album: album('a3', 'Third'), trackCount: 10 }], { nextCursor: null });
    if (path.startsWith('/api/v1/labels/l1/releases')) {
      return ok([{ album: album('a1', 'Never Give Up'), trackCount: 10 }, { album: album('a2', 'Liquicity Winter', 40), trackCount: 3 }], { nextCursor: 'c2' });
    }
    if (path.startsWith('/api/v1/labels/l1/artists')) {
      return ok([{ artist: { id: 'ar1', name: 'Maduk', imageUrl: null, artworkUrl: null, genres: [], artistType: null, area: null, lifeSpanBegin: null }, releaseCount: 5, trackCount: 30 }], { nextCursor: null });
    }
    if (path.startsWith('/api/v1/labels/l1/popular')) return popular!;
    if (path === '/api/v1/labels/l1/play?shuffle=true') return ok([track('s1'), track('s2')]);
    if (path === '/api/v1/labels/l1/play') return ok([track('t1'), track('t2')]);
    if (path === '/api/v1/labels/l1/styles') return ok({ entries: [] });
    if (path === '/api/v1/labels/l1/about') return about;
    if (path === '/api/v1/labels/old/about') return ok({ ...noAbout, movedTo: 'l1' });
    if (path === '/api/v1/labels/old') return ok({ label: { id: 'old', name: 'Liquicity Records' }, trackCount: 1, releaseCount: 1, artistCount: 1, artworkId: null });
    if (path.startsWith('/api/v1/labels/old/releases') || path.startsWith('/api/v1/labels/old/artists')) return ok([], { nextCursor: null });
    if (path === '/api/v1/labels/old/styles') return ok({ entries: [] });
    if (path.startsWith('/api/v1/labels/old/popular')) return ok({ source: null, tracks: [] });
    return ok({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  setPlaylist.mockClear();
  usePlayerStore.setState({ addToast: jest.fn(), setPlaylist, hasPopularTracks: true, newBrowseEnabled: true } as never);
});
afterEach(() => { global.fetch = originalFetch; });

const LocationProbe = () => {
  const location = useLocation();
  return <span data-testid="location">{location.pathname + location.search}</span>;
};

const renderLabel = (id = 'l1', search = '') => render(
  <MemoryRouter initialEntries={[`/library/label/${id}${search}`]}>
    <Routes><Route path="/library/label/:labelId" element={<><LabelDetail /><LocationProbe /></>} /></Routes>
  </MemoryRouter>,
);

test('narrowed from Genre Browse: shows the style, its part of the catalogue, Radio, and All releases clears it', async () => {
  renderLabel('l1', '?style=58');
  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Liquicity');
  expect(screen.getByText('Record label · 9 releases · 1 artist · 120 tracks')).toBeTruthy();
  expect(screen.getByText('Drum n Bass · Electronic')).toBeTruthy();
  const releases = within(await screen.findByRole('region', { name: 'Releases' }));
  expect(releases.getByText('Liquicity Drum & Bass')).toBeTruthy();
  expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/v1/labels/l1/popular?style=58&limit=10')).toBe(true);

  // Play follows the filter; Radio is a mix named after both, queued as radio.
  fireEvent.click(screen.getByRole('button', { name: 'Play Liquicity' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenLastCalledWith([track('d1')], 0, expect.objectContaining({ kind: 'label', name: 'Liquicity · Drum n Bass' })));
  fireEvent.click(screen.getByRole('button', { name: 'Play Liquicity · Drum n Bass radio' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenLastCalledWith([track('r1'), track('r2')], 0, { kind: 'radio', id: 'l1', name: 'Liquicity · Drum n Bass' }));
  const radioCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/v1/labels/l1/radio?style=58');
  expect(radioCall?.[1]).toMatchObject({ method: 'POST' });

  fireEvent.click(screen.getByRole('link', { name: 'All releases' }));
  expect(await screen.findByText('Record label · 22 releases · 1 artist · 297 tracks')).toBeTruthy();
  expect(screen.getByTestId('location').textContent).toBe('/library/label/l1');
  expect(screen.queryByText('Drum n Bass · Electronic')).toBeNull();
});

test('greys Radio out when the label has no sound of its own, and drops a style that no longer exists', async () => {
  renderLabel('l1', '?style=999');
  expect(await screen.findByText('Record label · 22 releases · 1 artist · 297 tracks')).toBeTruthy();
  expect(screen.getByTestId('location').textContent).toBe('/library/label/l1');
  const radio = screen.getByRole('button', { name: 'Play Liquicity radio' }) as HTMLButtonElement;
  expect(radio.disabled).toBe(true);
  expect(radio.title).toBe('Radio needs a label whose tracks share a sound');
});

test('shows the label from the files: name, counts, popular songs, releases and artists', async () => {
  renderLabel();
  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Liquicity');
  expect(screen.getByText('Record label · 22 releases · 1 artist · 297 tracks')).toBeTruthy();

  // Popular in your library, as on artist pages, with ListenBrainz's listens.
  const popularSection = await screen.findByRole('heading', { name: 'Popular in your library' });
  expect(popularSection).toBeTruthy();
  expect(screen.getByText('Song p1')).toBeTruthy();

  // Releases: a compilation shows how many of its tracks are on the label.
  const releases = within(await screen.findByRole('region', { name: 'Releases' }));
  expect(releases.getByText('Never Give Up')).toBeTruthy();
  expect(releases.getByText('Maduk · 2015 · 3 of 40 tracks')).toBeTruthy();
  fireEvent.click(releases.getByRole('button', { name: 'Show more releases' }));
  expect(await releases.findByText('Third')).toBeTruthy();
  expect(releases.queryByRole('button', { name: 'Show more releases' })).toBeNull();

  const artists = within(await screen.findByRole('region', { name: 'Artists on these releases' }));
  expect(artists.getByRole('link', { name: /Maduk/ }).getAttribute('href')).toBe('/library/artist/ar1');
  expect(artists.getByText('5 releases')).toBeTruthy();
});

test('Play queues the catalogue as the label; there is no Shuffle', async () => {
  renderLabel();
  fireEvent.click(await screen.findByRole('button', { name: 'Play Liquicity' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalledTimes(1));
  expect(setPlaylist).toHaveBeenLastCalledWith([track('t1'), track('t2')], 0, { kind: 'label', id: 'l1', name: 'Liquicity' });
  expect(screen.queryByRole('button', { name: /shuffle/i })).toBeNull();
});

test('the label\'s links are in the header\'s Links menu, as on artist pages', async () => {
  about = ok({ ...noAbout, links: [
    { url: 'https://www.facebook.com/liquicity', type: 'social network' },
    { url: 'https://liquicity.com/', type: 'official homepage' },
  ] });
  renderLabel();
  const button = await screen.findByRole('button', { name: 'Label links' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  const items = await screen.findAllByRole('menuitem');
  expect(items.map(item => item.textContent)).toEqual([
    expect.stringContaining('Official site'), expect.stringContaining('Facebook'),
  ]);
});

test('hides Popular in your library when no provider has counts, and never asks when the server has none', async () => {
  popular = ok({ source: null, tracks: [] });
  renderLabel();
  await screen.findByRole('region', { name: 'Releases' });
  await waitFor(() => expect(screen.queryByLabelText('Loading popular tracks')).toBeNull());
  expect(screen.queryByText('Popular in your library')).toBeNull();

  fetchMock.mockClear();
  usePlayerStore.setState({ hasPopularTracks: false } as never);
  renderLabel();
  await screen.findAllByRole('region', { name: 'Releases' });
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/popular'))).toBe(false);
});

test('says so when no track names the label any more', async () => {
  renderLabel('gone');
  expect(await screen.findByText('Label not found')).toBeTruthy();
});

test('fills in the logo and About card from the providers, after the catalogue', async () => {
  about = ok({
    ...noAbout, musicBrainzId: 'm1', area: 'Netherlands', founded: '2011',
    logo: { url: 'https://assets.fanart.tv/liquicity.png', monochrome: false, width: 400, height: 155, provider: 'fanarttv' },
    description: { text: 'Liquicity is a Dutch record label.', source: 'lastfm', url: 'https://www.last.fm/music/Liquicity' },
    founders: [{ name: 'Maduk', artistId: 'ar1' }],
  });
  renderLabel();
  const card = within(await screen.findByRole('region', { name: 'About Liquicity' }));
  expect(card.getByText('Record label · Netherlands')).toBeTruthy();
  expect(card.getByText('Founded in 2011.')).toBeTruthy();
  expect(card.getByRole('link', { name: 'Last.fm' }).getAttribute('href')).toBe('https://www.last.fm/music/Liquicity');
  // The hero shows the logo out of the flow, as it is (a colour logo).
  const heroLogo = document.querySelector('img.label-hero-logo') as HTMLImageElement;
  expect(heroLogo.getAttribute('src')).toBe('https://assets.fanart.tv/liquicity.png');
  // About comes before Genres and styles, after the artists.
  const order = [...document.querySelectorAll('section')].map(el => el.getAttribute('aria-label'));
  expect(order.indexOf('About Liquicity')).toBeGreaterThan(order.indexOf('Artists on these releases'));
});

test('opens the label a spelling was merged into', async () => {
  render(
    <MemoryRouter initialEntries={['/library/label/old']}>
      <Routes><Route path="/library/label/:labelId" element={<LabelDetail />} /></Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/v1/labels/l1')).toBe(true));
  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Liquicity');
});
