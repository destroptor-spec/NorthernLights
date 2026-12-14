import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LabelDetail } from './LabelDetail';
import { usePlayerStore } from '../../store';

jest.mock('../../hooks/useInView', () => ({ useInView: () => [() => {}, false] }));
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
const setPlaylist = jest.fn(async () => {});

beforeEach(() => {
  popular = ok({ source: 'listenbrainz', tracks: [{ track: track('p1'), listens: 1200, listeners: 80 }] });
  fetchMock = jest.fn(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path === '/api/v1/labels/l1') {
      return ok({ label: { id: 'l1', name: 'Liquicity' }, trackCount: 297, releaseCount: 22, artistCount: 1, artworkId: null });
    }
    if (path === '/api/v1/labels/gone') return missing();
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
    return ok({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  setPlaylist.mockClear();
  usePlayerStore.setState({ addToast: jest.fn(), setPlaylist, hasPopularTracks: true, newBrowseEnabled: true } as never);
});
afterEach(() => { global.fetch = originalFetch; });

const renderLabel = (id = 'l1') => render(
  <MemoryRouter initialEntries={[`/library/label/${id}`]}>
    <Routes><Route path="/library/label/:labelId" element={<LabelDetail />} /></Routes>
  </MemoryRouter>,
);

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

test('Play queues the catalogue and Shuffle a shuffled sample, both as the label', async () => {
  renderLabel();
  fireEvent.click(await screen.findByRole('button', { name: 'Play Liquicity' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalledTimes(1));
  expect(setPlaylist).toHaveBeenLastCalledWith([track('t1'), track('t2')], 0, { kind: 'label', id: 'l1', name: 'Liquicity' });

  fireEvent.click(screen.getByRole('button', { name: 'Shuffle Liquicity' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalledTimes(2));
  expect(setPlaylist).toHaveBeenLastCalledWith([track('s1'), track('s2')], 0, { kind: 'label', id: 'l1', name: 'Liquicity' });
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
