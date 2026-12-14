import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { TrackRays } from './TrackRays';
import { usePlayerStore } from '../../store';
import type { TrackRays as Rays } from '../../../shared/api/v1';

// The artist's portrait and banner come from the provider cache; here, none.
jest.mock('../../hooks/useArtistData', () => ({ useArtistData: () => ({ imageUrl: undefined, artworkUrl: undefined }) }));
jest.mock('../../hooks/useInView', () => ({ useInView: () => [() => {}, false] }));
// The v1 → playable conversion has its own tests; the fixture track is partial.
jest.mock('../../utils/playableTracks', () => ({ toPlayableTracks: (tracks: unknown[]) => tracks }));

// The credits rail measures itself; the test DOM has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data, meta: {} }) }) as Response;
const originalFetch = global.fetch;

const rays = (): Rays => ({
  track: { id: 't1', title: 'Finally Moving', artist: 'Pretty Lights', year: 2006, format: 'flac', lossless: true, bitrate: 900000, discNumber: 1, explicit: true, musicBrainz: { recordingId: 'rec-1' } } as Rays['track'],
  credits: [
    { role: 'artist', artistId: 'a3', name: 'Pretty Lights', detail: null, imageUrl: null },
    { role: 'featured', artistId: null, name: 'Guest Unknown', detail: null, imageUrl: null },
    { role: 'performer', artistId: 'a2', name: 'John Shanks', detail: 'guitar', imageUrl: null },
    { role: 'performer', artistId: 'a2', name: 'John Shanks', detail: 'bass guitar', imageUrl: null },
    { role: 'composer', artistId: 'a2', name: 'John Shanks', detail: null, imageUrl: null },
    { role: 'producer', artistId: 'a2', name: 'John Shanks', detail: null, imageUrl: null },
    { role: 'producer', artistId: 'a1', name: 'Derek Vincent Smith', detail: null, imageUrl: '/img/derek.jpg' },
    { role: 'engineer', artistId: 'a2', name: 'John Shanks', detail: null, imageUrl: null },
  ],
  tags: ['Electric Hip Hop Soul'],
  styles: [
    { genre: 'Electronic', styleId: null, style: null, source: 'tag', strength: 1, fromTags: ['Electric Hip Hop Soul'], disputed: false },
    { genre: 'Electronic', styleId: 78, style: 'Glitch', source: 'audio', strength: 0.4, fromTags: [], disputed: false },
    { genre: 'Electronic', styleId: 92, style: 'House', source: 'tag', strength: 0.3, fromTags: ['House'], disputed: true },
  ],
  sound: { energy: 0.8, danceability: 0.9, acousticness: 0.1, instrumentalness: 0.7, brightness: 0.4, percussiveness: 0.6, bpm: 74,
    closestStyles: [{ genre: 'Electronic', styleId: 78, style: 'Glitch', score: 0.5 }, { genre: 'Electronic', styleId: 56, style: 'Downtempo', score: 0.31 }],
    genreMix: [{ genre: 'Electronic', share: 0.7 }, { genre: 'Hip Hop', share: 0.2 }, { genre: 'Funk / Soul', share: 0.1 }] },
  album: { id: 'al1', title: 'Taking Up Your Precious Time', artworkId: 'hash1', entries: [
    { genre: 'Electronic', styleId: null, style: null, share: 1, trackCount: 15 },
    { genre: 'Electronic', styleId: 56, style: 'Downtempo', share: 0.6, trackCount: 9 },
  ] },
  artist: { id: 'ar1', name: 'Pretty Lights', imageUrl: null, artworkUrl: null, musicBrainzId: null, entries: [], listenerTags: ['electronic', 'downtempo'] },
  labels: [{ id: 'lab1', name: 'Pretty Lights Music', otherReleaseCount: 4, logo: null, entries: [] }],
  otherArtists: [
    { role: 'featured', id: 'ar5', name: 'Guest Star', imageUrl: null, artworkUrl: null, musicBrainzId: null, entries: [], listenerTags: [] },
    { role: 'remixer', id: 'ar7', name: 'Remix Person', imageUrl: null, artworkUrl: null, musicBrainzId: null,
      entries: [{ genre: 'Electronic', styleId: 56, style: 'Downtempo', share: 0.8, trackCount: 4, albumCount: 1 }], listenerTags: ['chillout'] },
  ],
  soundsCloseTo: null,
  fingerprint: {
    ranks: { energy: 0.82, danceability: 0.9, acousticness: 0.12, instrumentalness: 0.7, brightness: 0.4, percussiveness: 0.99, loudness: 0.64 },
    genre: { name: 'Electronic', trackCount: 10592, ranks: { energy: 0.61, danceability: 0.73, acousticness: 0.31, instrumentalness: 0.69, brightness: 0.54, percussiveness: 0.48, loudness: 0.57 } },
  },
  soundMap: null,
  release: {
    label: 'Pretty Lights Music', labels: [{ id: 'lab1', name: 'Pretty Lights Music' }], releaseDate: '2014-03-04', originalDate: '2006', media: 'Digital Media',
    catalogNumber: 'PLM006', barcode: '0700261412345', releaseStatus: 'official', copyright: '℗ 2006 Pretty Lights Music',
    discSubtitle: null, isrc: 'USA2P0600001',
    links: [
      { url: 'https://www.prettylightsmusic.com/', type: 'official homepage' },
      { url: 'https://www.discogs.com/release/123-Pretty-Lights-Taking-Up', type: 'discogs' },
    ],
  },
  otherAlbums: [{ trackId: 't9', albumId: 'al9', albumTitle: 'Best Of', artistName: 'Pretty Lights', year: 2015, artworkId: 'hash9' }],
});

let fetchMock: jest.Mock;
beforeEach(() => {
  fetchMock = jest.fn(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path === '/api/v1/tracks/t1/rays') return ok(rays());
    if (path === '/api/library/genre-reviews/taxonomy') return { ok: true, json: async () => ({ genres: ['Electronic'], styles: [] }) } as Response;
    if (path.startsWith('/api/library/track-styles/')) return { ok: true, json: async () => ({ status: 'saved' }) } as Response;
    if (path === '/api/v1/albums/al1/styles') return ok({ entries: [{ genre: 'Electronic', styleId: 56, style: 'Downtempo', share: 0.6, trackCount: 9 }] });
    return ok({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  usePlayerStore.setState({ addToast: jest.fn(), currentUser: { role: 'listener' }, newBrowseEnabled: true } as never);
});
afterEach(() => { global.fetch = originalFetch; });

const renderRays = () => render(
  <MemoryRouter initialEntries={['/library/rays/t1']}>
    <Routes><Route path="/library/rays/:trackId" element={<TrackRays />} /></Routes>
  </MemoryRouter>,
);

test('says where each genre and style came from, groups credits by person, and sets the track in its album', async () => {
  renderRays();
  const heading = await screen.findByRole('heading', { level: 1 });
  expect(heading.textContent).toBe('Aurora rays from Finally Moving');
  // One card per person in the credits rail: every role in order, then the
  // instruments; the first role is the badge; the stored image when there is one.
  expect(screen.getAllByText('John Shanks')).toHaveLength(1);
  const shanks = screen.getByRole('link', { name: 'John Shanks: Performer · Composer · Producer · Engineer, guitar, bass guitar' });
  expect(within(shanks).getByText('performer')).toBeTruthy();
  // The billed artists come first; a featured name without a library artist is a card, not a link.
  expect(screen.getByRole('link', { name: 'Pretty Lights: Artist' }).getAttribute('href')).toBe('/library/artist/a3');
  expect(screen.getByRole('group', { name: 'Guest Unknown: Featured' }).closest('a')).toBeNull();
  const derek = screen.getByRole('link', { name: 'Derek Vincent Smith: Producer' });
  expect(derek.getAttribute('href')).toBe('/library/artist/a1');
  expect(derek.querySelector('img')!.getAttribute('src')).toBe('/img/derek.jpg');
  // Sections in order: Credits, In context, Release, Sound and style, Also on.
  expect([...document.querySelectorAll('section')].map(el => el.getAttribute('aria-label')))
    .toEqual(['Credits', 'In context', 'Release', 'Sound and style', 'Also on']);
  // The model's scores: Glitch is one of the track's styles (check), Downtempo only close to it.
  const glitchBar = screen.getByTitle("Glitch (Electronic): strong, model score 0.50, one of this track's styles");
  expect(within(glitchBar).getByText('Strong')).toBeTruthy();
  expect(glitchBar.getAttribute('data-member')).toBe('true');
  expect(within(glitchBar).getByLabelText("One of this track's styles")).toBeTruthy();
  expect(screen.getByTitle('Downtempo (Electronic): clear, model score 0.31').getAttribute('data-member')).toBeNull();
  // The score fills on the full scale, like the Sound meters: 0.50 fills half.
  expect((glitchBar.querySelector('.rays-bar__fill') as HTMLElement).style.width).toBe('50%');
  // The Fingerprint card beside them: library ranks on the radar, over the main genre's average.
  const fingerprint = screen.getByRole('group', { name: 'Fingerprint' });
  expect(within(fingerprint).getByRole('img').getAttribute('aria-label')).toBe(
    'Library ranks of Finally Moving: Energy 82, Loudness 64, Percussion 99, Danceability 90, Brightness 40, Instrumental 70, Acoustic 12.');
  expect(within(fingerprint).getByText('Electronic average')).toBeTruthy();
  expect(screen.getByRole('meter', { name: 'Brightness' }).getAttribute('aria-valuenow')).toBe('40');
  expect(screen.getByText('Glitch, where Downtempo leads Taking Up Your Precious Time (60 %).')).toBeTruthy();
  expect(screen.getByRole('meter', { name: 'Character' }).getAttribute('aria-valuenow')).toBe('90');
  expect(screen.getByText('Best Of').closest('a')!.getAttribute('href')).toBe('/library/album/al9');
  // In context: a card per album and artist, the context line in the album's card.
  const albumCard = screen.getByText('Taking Up Your Precious Time', { selector: '.rays-context-card__title' }).closest('article')!;
  expect(within(albumCard).getByText('Taking Up Your Precious Time', { selector: 'a' }).getAttribute('href')).toBe('/library/album/al1');
  expect(within(albumCard).getByText('Glitch, where Downtempo leads Taking Up Your Precious Time (60 %).')).toBeTruthy();
  // After the album and the artist: a card per featured artist and remixer, saying which.
  const contextCards = [...document.querySelectorAll('.rays-context-card')];
  expect(contextCards.map(c => c.querySelector('.rays-context-card__info')!.textContent))
    .toEqual(['The album', 'The artist', 'The label', 'Featured artist', 'Remixer']);
  const labelCard = contextCards[2] as HTMLElement;
  expect(within(labelCard).getByText('Pretty Lights Music', { selector: 'a' }).getAttribute('href')).toBe('/library/label/lab1');
  expect(within(labelCard).getByText('4 other releases in your library')).toBeTruthy();
  // No logo: the label's initials, never a release cover.
  expect(labelCard.querySelector('.rays-context-card__art img')).toBeNull();
  expect(labelCard.querySelector('.rays-label-cover__initials')!.textContent).toBe('PL');
  const remixCard = contextCards[4] as HTMLElement;
  expect(within(remixCard).getByText('Remix Person', { selector: 'a' }).getAttribute('href')).toBe('/library/artist/ar7');
  expect(within(remixCard).getByText('Downtempo')).toBeTruthy();
  expect(within(contextCards[3] as HTMLElement).getByText('No genres or styles of their own in your library yet.')).toBeTruthy();
  // Sound and style: a Sound card and a Styles card; the track's genres and
  // styles wait behind Advanced at the foot of the Styles card.
  const styles = screen.getByRole('group', { name: 'Styles' });
  expect(within(styles).queryByText('Genres and styles')).toBeNull();
  const advanced = within(styles).getByRole('button', { name: 'Advanced' });
  expect(advanced.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(advanced);
  expect(advanced.getAttribute('aria-expanded')).toBe('true');
  const headings = [...styles.querySelectorAll('h3, h4, figcaption .rays-chart__title')].map(el => el.textContent);
  expect(headings[headings.length - 1]).toBe('Genres and styles');
  expect(screen.getByText('From the file tag “Electric Hip Hop Soul”')).toBeTruthy();
  expect(screen.getByText('From the sound')).toBeTruthy();
  // A tag the sound disputes says so.
  expect(screen.getByText('From the file tag “House”. The sound disagrees')).toBeTruthy();
  expect(screen.getByText('Electronic › Glitch').closest('a')!.getAttribute('href')).toBe('/library/browse/style/78');
  expect(within(screen.getByRole('group', { name: 'Sound' })).getByRole('meter', { name: 'Energy' })).toBeTruthy();
  // Listeners can't change genres: no Remove, and the bars open the style.
  expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
  expect(glitchBar.tagName).toBe('A');
});

test('the label card shows the label\'s logo when it has one', async () => {
  fetchMock.mockImplementation(async (url: RequestInfo | URL) => String(url) === '/api/v1/tracks/t1/rays'
    ? ok({ ...rays(), labels: [{ id: 'lab1', name: 'Pretty Lights Music', otherReleaseCount: 4, entries: [],
        logo: { url: 'https://assets.fanart.tv/plm.png', monochrome: false, width: 800, height: 310, provider: 'fanarttv' } }] })
    : ok({}));
  renderRays();
  await screen.findByRole('heading', { level: 1 });
  const art = screen.getByText('The label').closest('article')!.querySelector('.rays-context-card__art')!;
  expect(art.querySelector('img.label-logo')!.getAttribute('src')).toBe('https://assets.fanart.tv/plm.png');
  expect(art.querySelector('.rays-label-cover__initials')).toBeNull();
});

test('when this is the track playing, the page says so and Play becomes Pause, then Resume', async () => {
  const pause = jest.fn();
  const resume = jest.fn(async () => {});
  usePlayerStore.setState({ playlist: [{ id: 't1' }], currentIndex: 0, playbackState: 'playing', pause, resume } as never);
  renderRays();
  fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
  expect(pause).toHaveBeenCalled();
  expect(screen.getByText('now playing')).toBeTruthy();

  usePlayerStore.setState({ playbackState: 'paused' } as never);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
  expect(resume).toHaveBeenCalled();
  usePlayerStore.setState({ playlist: [], currentIndex: null, playbackState: 'stopped' } as never);
});

test('an admin removes a style from the track, with Undo', async () => {
  usePlayerStore.setState({ currentUser: { role: 'admin' } } as never);
  renderRays();
  fireEvent.click(await screen.findByRole('button', { name: 'Advanced' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Electronic › Glitch from this track' }));
  await waitFor(() => expect(usePlayerStore.getState().addToast).toHaveBeenCalled());
  const call = fetchMock.mock.calls.find(([u]) => String(u).startsWith('/api/library/track-styles/'))!;
  expect(JSON.parse(String(call[1].body))).toEqual({ genre: 'Electronic', styleId: 78, action: 'remove' });
  expect((usePlayerStore.getState().addToast as jest.Mock).mock.calls[0][0]).toBe('Removed Electronic › Glitch');
  expect((usePlayerStore.getState().addToast as jest.Mock).mock.calls[0][2].actionLabel).toBe('Undo');
});

test('an admin toggles a style on the track from its bar', async () => {
  usePlayerStore.setState({ currentUser: { role: 'admin' } } as never);
  renderRays();
  const posted = () => fetchMock.mock.calls
    .filter(([u]) => String(u).startsWith('/api/library/track-styles/'))
    .map(([, init]) => JSON.parse(String(init.body)));

  // Downtempo isn't one of its styles: selecting it adds it.
  const downtempo = await screen.findByTitle('Downtempo (Electronic): clear, model score 0.31. Add it to this track');
  expect(downtempo.tagName).toBe('BUTTON');
  expect(downtempo.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(downtempo);
  await waitFor(() => expect(posted()).toEqual([{ genre: 'Electronic', styleId: 56, action: 'add' }]));
  await waitFor(() => expect((usePlayerStore.getState().addToast as jest.Mock).mock.calls[0][0]).toBe('Added Electronic › Downtempo'));

  // Glitch is: selecting it takes it off.
  const glitch = screen.getByTitle('Glitch (Electronic): strong, model score 0.50. Take it off this track');
  expect(glitch.getAttribute('aria-pressed')).toBe('true');
  await waitFor(() => expect((glitch as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(glitch);
  await waitFor(() => expect(posted()[1]).toEqual({ genre: 'Electronic', styleId: 78, action: 'remove' }));
});

test('sounds close to: nearby styles as cards, and nearby tracks that play from the one picked', async () => {
  const setPlaylist = jest.fn(async () => {});
  usePlayerStore.setState({ setPlaylist } as never);
  const near = (id: string, title: string) => ({ id, title, artist: `${title} Artist`, album: 'A', artworkId: null } as Rays['track']);
  fetchMock.mockImplementation(async (url: RequestInfo | URL) => String(url) === '/api/v1/tracks/t1/rays'
    ? ok({ ...rays(), soundsCloseTo: { styles: [{ id: 51, genre: 'Rock', name: 'Grunge', trackCount: 151 }], tracks: [near('n1', 'First'), near('n2', 'Second')] } })
    : ok({}));
  renderRays();
  const section = await screen.findByRole('region', { name: 'Sounds close to' });
  expect(within(section).getByText('Grunge').closest('a')!.getAttribute('href')).toBe('/library/browse/style/51');
  expect(within(within(section).getByText('Grunge').closest('a')!).getByText('Rock')).toBeTruthy();
  fireEvent.click(within(section).getByRole('button', { name: 'Play Second by Second Artist' }));
  await waitFor(() => expect(setPlaylist).toHaveBeenCalled());
  expect((setPlaylist.mock.calls[0] as unknown[])[1]).toBe(1);
  expect(((setPlaylist.mock.calls[0] as unknown[])[0] as Array<{ id: string }>).map(t => t.id)).toEqual(['n1', 'n2']);
  // Sections in order: Sounds close to sits between Sound and style and Also on.
  expect([...document.querySelectorAll('section')].map(el => el.getAttribute('aria-label')))
    .toEqual(['Credits', 'In context', 'Release', 'Sound and style', 'Sounds close to', 'Also on']);
});

test('shows the release the file is tagged with, its links about the recording, and the explicit rating', async () => {
  renderRays();
  const release = await screen.findByRole('region', { name: 'Release' });
  const facts = within(release);
  // A reissue: this release's date, and when the music first came out.
  expect(facts.getByText('4 March 2014')).toBeTruthy();
  expect(facts.getByText('First released 2006')).toBeTruthy();
  // The label with its catalog number; the medium by name; the file from the library row.
  expect(facts.getByRole('link', { name: 'Pretty Lights Music' }).getAttribute('href')).toBe('/library/label/lab1');
  expect(facts.getByText('PLM006')).toBeTruthy();
  expect(facts.getByText('Digital')).toBeTruthy();
  expect(facts.getByText('FLAC')).toBeTruthy();
  expect(facts.getByText('Lossless')).toBeTruthy();
  expect(facts.getByText('USA2P0600001')).toBeTruthy();
  // Official is the usual: no status fact.
  expect(facts.queryByText('Status')).toBeNull();
  // The label's page, then MusicBrainz's recording and the Discogs release; the artist's homepage stays off.
  const links = facts.getAllByRole('link').map(a => a.getAttribute('href'));
  expect(links).toEqual(['/library/label/lab1', 'https://musicbrainz.org/recording/rec-1', 'https://www.discogs.com/release/123-Pretty-Lights-Taking-Up']);
  expect(facts.getByText('℗ 2006 Pretty Lights Music')).toBeTruthy();
  expect(screen.getByLabelText('Explicit')).toBeTruthy();
});

test('the Styles card keeps to the five styles the model hears most', async () => {
  const many = rays();
  many.sound!.closestStyles = Array.from({ length: 12 }, (_, i) => ({ genre: 'Electronic', styleId: 100 + i, style: `Style ${i + 1}`, score: 0.6 - i * 0.04 }));
  fetchMock.mockImplementation(async (url: RequestInfo | URL) => (String(url) === '/api/v1/tracks/t1/rays' ? ok(many) : ok({})));
  renderRays();
  const styles = await screen.findByRole('group', { name: 'Styles' });
  expect(within(styles).getAllByText(/^Style \d+$/).map(el => el.textContent)).toEqual(['Style 1', 'Style 2', 'Style 3', 'Style 4', 'Style 5']);
  expect(within(styles).getByRole('button', { name: /Advanced/ })).toBeTruthy();
});
