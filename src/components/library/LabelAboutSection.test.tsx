import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LabelAboutSection } from './LabelAboutSection';
import type { LabelAbout } from '../../../shared/api/v1';
import { labelLinks } from '../../utils/labelAbout';

jest.mock('../../hooks/useDominantColor', () => ({ useDominantColor: () => ({ colors: [] }) }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const empty: LabelAbout = {
  movedTo: null, musicBrainzId: null, logo: null, type: null, area: null, founded: null, dissolved: null, labelCode: null,
  description: null, links: [], partOf: [], formerly: [], renamedTo: [], imprints: [], founders: [], signedArtists: [],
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
  // Links live in the page header's Links menu, not the card: its own site first, one per site.
  expect(card.queryByRole('link', { name: 'Facebook' })).toBeNull();
  expect(labelLinks([
    { url: 'https://www.facebook.com/WarnerBrosRecords', type: 'social network' },
    { url: 'http://www.warnerbrosrecords.com/', type: 'official site' },
    { url: 'https://www.facebook.com/wbr', type: 'social network' },
  ]).map(link => link.label)).toEqual(['Official site', 'Facebook']);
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

test('lists the library artists signed to it, the first twelve by name and how many more', () => {
  const signed = Array.from({ length: 14 }, (_, i) => ({ name: `Artist ${String(i + 1).padStart(2, '0')}`, artistId: `a${i + 1}`, from: null, to: null }));
  renderAbout({ ...empty, signedArtists: signed });
  const block = screen.getByRole('heading', { name: 'Signed artists in your library' }).nextElementSibling as HTMLElement;
  expect(within(block).getAllByRole('link')).toHaveLength(12);
  expect(within(block).getAllByRole('link')[0].getAttribute('href')).toBe('/library/artist/a1');
  expect(block.textContent).toMatch(/Artist 11, Artist 12 and 2 more$/);
});
