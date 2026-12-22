import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { BrowseHome } from './BrowseHome';
import { BrowseGenrePage } from './BrowseGenrePage';
import { BrowseStylePage } from './BrowseStylePage';
import { BrowseUnsorted } from './BrowseUnsorted';
import { COVER_GRADIENTS, coverGradientFor } from './AuroraCard';
import { usePlayerStore } from '../../store';
import type { BrowseGenreDetail, BrowseGenres, BrowseStyleDetail } from '../../../shared/api/v1';

jest.mock('../../hooks/useExternalImage', () => ({ useExternalImage: () => ({ imageUrl: undefined, isLoading: false, error: null }) }));
jest.mock('../../hooks/useInView', () => ({ useInView: () => [() => {}, false] }));
// The v1 → playable conversion has its own tests; here the tracks pass through.
jest.mock('../../utils/playableTracks', () => ({ toPlayableTracks: (tracks: unknown[]) => tracks }));

const ok = (data: unknown, page?: { nextCursor: string | null }) =>
  ({ ok: true, status: 200, json: async () => (page ? { data, page, meta: {} } : { data, meta: {} }) }) as Response;
const originalFetch = global.fetch;

const style = (id: number, name: string, trackCount: number, genre = 'Electronic') => ({ id, genre, name, trackCount });
const genres: BrowseGenres = {
  genres: [
    { name: 'Electronic', hidden: false, trackCount: 9734, styles: [style(92, 'House', 2823), style(140, 'Trance', 2215), style(58, 'Drum n Bass', 1089)], artworkIds: [] },
    { name: 'Rock', hidden: false, trackCount: 11778, styles: [style(300, 'Alternative Rock', 3085, 'Rock')], artworkIds: [] },
    { name: 'Non-Music', hidden: true, trackCount: 26, styles: [], artworkIds: [] },
  ],
  unsorted: { trackCount: 57, tagCount: 6 },
};
const electronic: BrowseGenreDetail = {
  genre: { name: 'Electronic', hidden: false, trackCount: 9734 },
  styles: Array.from({ length: 8 }, (_, i) => style(100 + i, `Style ${i + 1}`, 800 - i * 10)),
  noStyleTrackCount: 748,
  albums: [],
  artists: [],
  labels: [
    { label: { id: 'l1', name: 'DAYS like NIGHTS' }, releaseCount: 63, trackCount: 377, artworkId: 'dln' },
    { label: { id: 'l2', name: 'Good Looking Records' }, releaseCount: 1, trackCount: 40, artworkId: null },
  ],
  labelCount: 3,
  decades: [{ decade: 1990, trackCount: 372 }, { decade: 2000, trackCount: 3330 }],
  countries: [{ country: 'US', trackCount: 4100 }, { country: 'DK', trackCount: 640 }],
  vocals: [{ value: 'female', trackCount: 2300 }, { value: 'male', trackCount: 900 }],
  moods: [{ value: 'chill', trackCount: 800 }],
};

const grunge = (soundsCloseTo: BrowseStyleDetail['soundsCloseTo']): BrowseStyleDetail => ({
  style: style(51, 'Grunge', 151, 'Rock'), albums: [], artists: [], labels: [], labelCount: 0, decades: [], countries: [], vocals: [], moods: [], soundsCloseTo,
});
let grungeDetail = grunge([]);
const nuMetal = { genre: 'Rock', styleId: 61, style: 'Nu Metal', score: 0.002, fromTags: ['Nu Metal'] };
const altRock = { genre: 'Rock', styleId: 30, style: 'Alternative Rock', score: 0.004, fromTags: ['Alternative Rock'] };
const disputedRow = (trackId: string, title: string, styles = [nuMetal]) => ({
  trackId, title, artist: 'Linkin Park', album: 'Minutes to Midnight', artworkId: null, styles,
});
const disputedPage = () => ({ total: 2, styles: 3, items: [disputedRow('d1', 'Wake'), disputedRow('d2', 'Jornada Del Muerto', [nuMetal, altRock])] });
let disputed = disputedPage();

const track = (id: string) => ({ id, title: id, artists: [], album: null, durationMs: 1000, artworkUrl: null });
const fetchMock = jest.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
  const path = String(url);
  if (path.startsWith('/api/v1/browse/genres?') || path === '/api/v1/browse/genres') return ok(genres);
  if (path === '/api/v1/browse/genres/Electronic') return ok(electronic);
  // Narrowed: fewer styles, and how many tracks match.
  if (path.startsWith('/api/v1/browse/genres/Electronic?')) {
    return ok({ ...electronic, selectionTrackCount: 372, styles: electronic.styles.slice(0, 2), noStyleTrackCount: 12 });
  }
  if (path.startsWith('/api/v1/browse/labels?genre=Electronic')) {
    return ok([...electronic.labels, { label: { id: 'l3', name: 'Lofi Records' }, releaseCount: 1, trackCount: 2, artworkId: null }], { nextCursor: null });
  }
  if (path === '/api/v1/browse/styles/51') return ok(grungeDetail);
  if (path.startsWith('/api/v1/browse/styles/51?')) return ok({ ...grungeDetail, selectionTrackCount: 0 });
  if (path === '/api/v1/browse/unsorted') return ok({ tags: [], untaggedTrackCount: 0 });
  if (path.startsWith('/api/library/track-styles/disputed')) return { ok: true, json: async () => disputed } as Response;
  if (path.startsWith('/api/library/track-styles/')) return { ok: true, json: async () => ({ status: 'saved' }) } as Response;
  if (path.startsWith('/api/v1/browse/mix')) return ok([track('t1'), track('t2'), track('t3')]);
  return ok({});
});

const setPlaylist = jest.fn(async () => {});
beforeEach(() => {
  fetchMock.mockClear();
  setPlaylist.mockClear();
  usePlayerStore.setState({ setPlaylist, addToast: jest.fn(), mediaAccessToken: 'm' } as never);
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => { global.fetch = originalFetch; });

const Where = () => <span data-testid="where">{decodeURIComponent(useLocation().pathname)}</span>;
const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/library/genres" element={<><BrowseHome /><Where /></>} />
      <Route path="/library/browse/genre/:genre" element={<><BrowseGenrePage /><Where /></>} />
      <Route path="/library/browse/style/:styleId" element={<><BrowseStylePage /><Where /></>} />
      <Route path="/library/browse/unsorted" element={<BrowseUnsorted />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);

test('genre cards carry the name and one line: track count and biggest style; hidden genres wait behind a toggle; unsorted is last', async () => {
  renderAt('/library/genres');
  const card = (await screen.findByText('Electronic')).closest('a')!;
  expect(card.getAttribute('href')).toBe('/library/browse/genre/Electronic');
  expect(within(card).getByText('9,734 tracks · House')).toBeTruthy();
  expect(screen.queryByLabelText('Find a genre or style')).toBeNull();
  expect(screen.queryByText('Non-Music')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show Non-Music' }));
  expect(screen.getByText('Non-Music')).toBeTruthy();
  expect(screen.getByText('57 tracks without a genre yet').closest('a')!.getAttribute('href')).toBe('/library/browse/unsorted');
});

test('a genre page shows its biggest styles as tiles, every other style in an index, and plays the genre', async () => {
  renderAt('/library/browse/genre/Electronic');
  expect(await screen.findByRole('heading', { level: 1, name: 'Electronic' })).toBeTruthy();
  expect(screen.getByText('9,734 tracks, 8 styles')).toBeTruthy();
  // 6 tiles, then the rest and the tracks without a style in the index.
  const styleCard = screen.getByText('Style 6').closest('a')!;
  expect(styleCard.getAttribute('href')).toBe('/library/browse/style/105');
  expect(within(styleCard).getByText('750 tracks')).toBeTruthy();
  const index = screen.getByRole('list');
  expect(within(index).getByText('Style 7')).toBeTruthy();
  expect(within(index).queryByText('Style 1')).toBeNull();
  expect(within(index).getByText('Electronic, no specific style')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Play Electronic' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalledTimes(1));
  expect(String(fetchMock.mock.calls.find(([u]) => String(u).startsWith('/api/v1/browse/mix'))![0])).toBe('/api/v1/browse/mix?genre=Electronic');
  // The server picks and orders the mix; the client plays it as it comes.
  expect(((setPlaylist.mock.calls[0] as unknown[])[0] as Array<{ id: string }>).map(t => t.id)).toEqual(['t1', 't2', 't3']);
});

test('a genre page filters what it shows by decade, country, vocals and mood, and Play plays the selection', async () => {
  renderAt('/library/browse/genre/Electronic');
  expect(await screen.findByRole('heading', { level: 1, name: 'Electronic' })).toBeTruthy();
  const filters = within(screen.getByRole('toolbar', { name: 'Filter Electronic' }));
  expect(filters.getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Decade', 'Country', 'Vocals', 'Mood']);
  expect(screen.queryByRole('region', { name: 'Active filters' })).toBeNull();

  // One decade: the page asks for the narrowed genre and Play plays what it shows.
  fireEvent.click(filters.getByRole('button', { name: 'Decade' }));
  fireEvent.click(await screen.findByRole('option', { name: /1990s/ }));
  expect(await screen.findByText('372 of 9,734 tracks, 2 styles')).toBeTruthy();
  expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/browse/genres/Electronic?decade=1990')).toBe(true);
  expect(filters.getByRole('button', { name: 'Decade, 1990s' })).toBeTruthy();
  expect(screen.getByText('Style 1').closest('a')!.getAttribute('href')).toBe('/library/browse/style/100?decade=1990');
  fireEvent.click(screen.getByRole('button', { name: 'Play current selection' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalledTimes(1));
  expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/browse/mix?genre=Electronic&decade=1990')).toBe(true);

  // A second filter adds to it; its chip takes it off again.
  fireEvent.click(filters.getByRole('button', { name: 'Country' }));
  fireEvent.click(await screen.findByRole('option', { name: /Denmark/ }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/browse/genres/Electronic?decade=1990&country=DK')).toBe(true));
  const chips = within(screen.getByRole('region', { name: 'Active filters' }));
  expect(chips.getByText('1990s')).toBeTruthy();
  fireEvent.click(chips.getByRole('button', { name: 'Remove 1990s filter' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/browse/genres/Electronic?country=DK')).toBe(true));

  // Choosing the same mood twice clears it; Clear all clears the rest.
  fireEvent.click(filters.getByRole('button', { name: 'Mood' }));
  fireEvent.click(await screen.findByRole('option', { name: /Chill/ }));
  await waitFor(() => expect(filters.getByRole('button', { name: 'Mood, Chill' })).toBeTruthy());
  fireEvent.click(filters.getByRole('button', { name: 'Mood, Chill' }));
  fireEvent.click(await screen.findByRole('option', { name: /Chill/ }));
  await waitFor(() => expect(filters.getByRole('button', { name: 'Mood' })).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
  expect(await screen.findByRole('button', { name: 'Play Electronic' })).toBeTruthy();
  expect(await screen.findByText('9,734 tracks, 8 styles')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Active filters' })).toBeNull();
});

test('a genre page opened with filters in its address starts narrowed', async () => {
  renderAt('/library/browse/genre/Electronic?vocals=female&decade=1990');
  expect(await screen.findByRole('button', { name: 'Play current selection' })).toBeTruthy();
  expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/browse/genres/Electronic?decade=1990&vocals=female')).toBe(true);
  expect(within(screen.getByRole('region', { name: 'Active filters' })).getByText('Female')).toBeTruthy();
});

test('a genre page shows two full rows of style boxes at every width, the rest in the index', async () => {
  const original = window.matchMedia;
  const widths: Array<[number, number]> = [[1440, 8], [1100, 6], [800, 4], [390, 6]];
  try {
    for (const [width, boxes] of widths) {
      window.matchMedia = ((query: string) => ({
        matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Infinity),
        addEventListener: () => {}, removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia;
      const { unmount } = renderAt('/library/browse/genre/Electronic');
      const grid = within(await screen.findByRole('region', { name: 'Biggest styles' }));
      expect(grid.getAllByRole('link')).toHaveLength(boxes);
      // Every style is somewhere: the boxes, then the index.
      const index = screen.getByRole('list');
      expect(within(index).queryAllByRole('link').filter(a => a.textContent?.startsWith('Style'))).toHaveLength(8 - boxes);
      unmount();
    }
  } finally {
    window.matchMedia = original;
  }
});

test('a genre page lists its labels after the artists, each opening the label narrowed to the genre', async () => {
  renderAt('/library/browse/genre/Electronic');
  const labels = within(await screen.findByRole('region', { name: 'Labels' }));
  const dln = labels.getByRole('link', { name: /DAYS like NIGHTS/ });
  expect(dln.getAttribute('href')).toBe('/library/label/l1?genre=Electronic');
  expect(within(dln).getByText('63 releases')).toBeTruthy();
  expect(labels.getByText('1 release')).toBeTruthy();
  fireEvent.click(labels.getByRole('button', { name: 'Show all 3 labels' }));
  expect(await labels.findByText('Lofi Records')).toBeTruthy();
  expect(labels.queryByRole('button', { name: /Show all/ })).toBeNull();
  const sections = [...document.querySelectorAll('.browse-section__title')].map(h => h.textContent);
  expect(sections.indexOf('Labels')).toBeGreaterThan(sections.indexOf('Artists'));
});

test('a card takes one of the Hub cover gradients, the same one for a name every time', () => {
  for (const name of ['Rock', 'Pop', 'Funk / Soul', 'Electronic', 'Trip Hop']) {
    const gradient = coverGradientFor(name);
    expect(COVER_GRADIENTS.map(token => `var(${token})`)).toContain(gradient);
    expect(coverGradientFor(name)).toBe(gradient);
  }
});

test("a card's Play shuffles that genre and stays on the page; the button is beside the link, not in it", async () => {
  renderAt('/library/genres');
  const play = await screen.findByRole('button', { name: 'Shuffle Rock' });
  expect(play.closest('a')).toBeNull();
  fireEvent.click(play);
  await waitFor(() => expect(setPlaylist).toHaveBeenCalledTimes(1));
  expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/v1/browse/mix?genre=Rock')).toBe(true);
  expect(screen.getByTestId('where').textContent).toBe('/library/genres');
});

test('a style page shows what sounds close to it, with the genre on each card, once it has a centroid', async () => {
  grungeDetail = grunge([style(52, 'Punk', 107, 'Rock'), style(92, 'House', 2823)]);
  const { unmount } = renderAt('/library/browse/style/51');
  const section = await screen.findByRole('region', { name: 'Sounds close to' });
  const house = within(section).getByText('House').closest('a')!;
  expect(house.getAttribute('href')).toBe('/library/browse/style/92');
  expect(within(house).getByText('Electronic')).toBeTruthy();
  unmount();

  // Without a centroid there is nothing to say yet.
  grungeDetail = grunge([]);
  renderAt('/library/browse/style/51');
  expect(await screen.findByRole('heading', { level: 1, name: 'Grunge' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Sounds close to' })).toBeNull();
});

test('a style page narrowed to nothing says so and offers to clear the filters', async () => {
  grungeDetail = grunge([]);
  renderAt('/library/browse/style/51?decade=1950');
  expect(await screen.findByText('0 of 151 tracks')).toBeTruthy();
  expect(screen.getByText('Nothing in Grunge matches these filters.')).toBeTruthy();
  // A filter in use stays offered, though the style has no decades to list.
  expect(screen.getByRole('button', { name: 'Decade, 1950s' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(await screen.findByRole('button', { name: 'Play Grunge' })).toBeTruthy();
  expect(await screen.findByText('151 tracks')).toBeTruthy();
});

test('admins review disputed tags on Unsorted: Remove writes the correction, drops the row and offers Undo; listeners see none', async () => {
  const addToast = jest.fn();
  usePlayerStore.setState({ currentUser: { role: 'admin' }, addToast } as never);
  disputed = disputedPage();
  const { unmount } = renderAt('/library/browse/unsorted');
  const section = await screen.findByRole('region', { name: 'Disputed tags' });
  expect(await within(section).findByText('2 tracks to review')).toBeTruthy();
  expect(within(section).getByText('Jornada Del Muerto').closest('a')!.getAttribute('href')).toBe('/library/rays/d2');

  // One row per track: both of its disputed styles, answered together.
  fireEvent.click(within(section).getByRole('button', { name: 'Remove Nu Metal and Alternative Rock from Jornada Del Muerto' }));
  await waitFor(() => expect(within(section).queryByText('Jornada Del Muerto')).toBeNull());
  const posts = fetchMock.mock.calls.filter(([u]) => String(u) === '/api/library/track-styles/d2').map(([, init]) => JSON.parse(String(init!.body)));
  expect(posts).toEqual([{ genre: 'Rock', styleId: 61, action: 'remove' }, { genre: 'Rock', styleId: 30, action: 'remove' }]);
  expect(addToast.mock.calls[0][0]).toBe('Removed Nu Metal and Alternative Rock from Jornada Del Muerto');
  expect(addToast.mock.calls[0][2].actionLabel).toBe('Undo');
  expect(within(section).getByText('1 track to review')).toBeTruthy();

  fireEvent.click(within(section).getByRole('button', { name: 'Keep Nu Metal on Wake' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([u, init]) => String(u) === '/api/library/track-styles/d1'
    && JSON.parse(String(init!.body)).action === 'add')).toBe(true));
  unmount();

  usePlayerStore.setState({ currentUser: { role: 'listener' } } as never);
  renderAt('/library/browse/unsorted');
  expect(await screen.findByRole('heading', { level: 1, name: 'Unsorted' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Disputed tags' })).toBeNull();
});
