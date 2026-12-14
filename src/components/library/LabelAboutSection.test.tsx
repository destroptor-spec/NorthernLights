import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LabelAboutSection } from './LabelAboutSection';
import type { LabelAbout } from '../../../shared/api/v1';

jest.mock('../../hooks/useDominantColor', () => ({ useDominantColor: () => ({ colors: [] }) }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const empty: LabelAbout = {
  movedTo: null, musicBrainzId: null, logo: null, type: null, area: null, founded: null, dissolved: null, labelCode: null,
  description: null, links: [], partOf: [], formerly: [], renamedTo: [], imprints: [], founders: [],
};

const renderAbout = (about: LabelAbout | null) => render(
  <MemoryRouter><LabelAboutSection name="Warner Bros. Records" about={about} coverUrl="/cover.jpg" /></MemoryRouter>,
);

test('shows facts, owners, the rename, founders, imprints and links, linking what the library has', () => {
  renderAbout({
    ...empty,
    musicBrainzId: 'c595c289-47ce-4fba-b999-b87503e8cb71',
    logo: { url: 'https://assets.fanart.tv/wb.png', monochrome: true, width: 400, height: 270, provider: 'fanarttv' },
    type: 'Imprint', area: 'United States', founded: '1958-03-19', dissolved: '2019-05-28', labelCode: 392,
    description: { text: 'Warner Records Inc. is an American record label.', source: 'wikipedia', url: 'https://en.wikipedia.org/wiki/Warner_Records' },
    links: [
      { url: 'https://www.facebook.com/WarnerBrosRecords', type: 'social network' },
      { url: 'http://www.warnerbrosrecords.com/', type: 'official site' },
      { url: 'https://musicbrainz.org/label/c595c289-47ce-4fba-b999-b87503e8cb71', type: 'musicbrainz' },
    ],
    partOf: [{ name: 'Warner Bros. Records Inc.', labelId: null }],
    renamedTo: [{ name: 'Warner Records', labelId: 'l-warner' }],
    founders: [{ name: 'Prince', artistId: 'ar-prince' }, { name: 'Someone Else', artistId: null }],
    imprints: [{ name: 'Paisley Park', labelId: 'l-paisley' }],
  });
  const card = within(screen.getByRole('region', { name: 'About Warner Bros. Records' }));
  expect(card.getByText('Imprint · United States')).toBeTruthy();
  expect(card.getByText('Active from 19 March 1958 to 28 May 2019. Its label code is LC 00392.')).toBeTruthy();
  expect(card.getByRole('link', { name: 'Wikipedia' }).getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Warner_Records');
  // A related label the library doesn't have is plain text.
  expect(card.getByText('Warner Bros. Records Inc.').closest('a')).toBeNull();
  expect(card.getByRole('link', { name: 'Warner Records' }).getAttribute('href')).toBe('/library/label/l-warner');
  expect(card.getByRole('link', { name: 'Paisley Park' }).getAttribute('href')).toBe('/library/label/l-paisley');
  expect(card.getByRole('link', { name: 'Prince' }).getAttribute('href')).toBe('/library/artist/ar-prince');
  const founders = card.getByRole('heading', { name: 'Founded by' }).nextElementSibling!;
  expect(founders.textContent).toBe('Prince and Someone Else');
  expect(within(founders as HTMLElement).getAllByRole('link')).toHaveLength(1);
  // The label's own site first, one link per site.
  const links = within(card.getByRole('list', { name: 'Warner Bros. Records on the web' })).getAllByRole('link').map(a => a.textContent);
  expect(links).toEqual(['Official site', 'Facebook', 'MusicBrainz']);
  // A one-colour logo is a mask in the text colour, in the card's picture frame.
  const logo = document.querySelector('.label-logo-frame .label-logo') as HTMLElement;
  expect(logo.dataset.mono).toBe('');
  expect(logo.style.getPropertyValue('--label-logo')).toBe('url("https://assets.fanart.tv/wb.png")');
});

test('shows nothing when no provider knows the label', () => {
  const { container } = renderAbout(empty);
  expect(container.textContent).toBe('');
  expect(renderAbout(null).container.textContent).toBe('');
});
