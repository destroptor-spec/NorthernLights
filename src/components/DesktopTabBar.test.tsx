import React from 'react';
import { render, screen } from '@testing-library/react';
const { MemoryRouter } = require('react-router-dom') as typeof import('react-router-dom');

jest.mock('../store/index', () => ({
  usePlayerStore: (selector: (state: object) => unknown) => selector({ currentUser: { role: 'user' }, isScanning: false }),
}));
jest.mock('./UserMenu', () => ({ UserMenu: () => null }));
jest.mock('./GlobalSearchSlot', () => ({ GlobalSearchSlot: () => null }));
jest.mock('../utils/routePrefetch', () => ({ prefetchForTabPath: jest.fn() }));
const { DesktopTabBar } = require('./DesktopTabBar') as typeof import('./DesktopTabBar');

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <DesktopTabBar onOpenSettings={() => {}} isScannerVisible={false} onToggleScanner={() => {}} />
  </MemoryRouter>,
);

const browsePill = () => screen.getByRole('link', { name: 'Browse' }).parentElement as HTMLElement;
const current = () => document.querySelector('[aria-current="page"]')?.textContent;

it('has Hub, Playlists and Browse; Browse opens Genres and stays shut outside Browse', () => {
  renderAt('/library');
  expect(screen.getByRole('link', { name: 'Hub' }).getAttribute('href')).toBe('/library');
  expect(screen.getByRole('link', { name: 'Playlists' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Browse' }).getAttribute('href')).toBe('/library/genres');
  expect(current()).toBe('Hub');
  expect(browsePill().hasAttribute('data-open')).toBe(false);
  expect(screen.getByRole('link', { name: 'Albums' }).closest('[inert]')).toBeTruthy();
});

it.each([
  ['/library/genres', 'Browse'],
  ['/library/browse/genre/Electronic', 'Browse'],
  ['/library/label/7', 'Browse'],
  ['/library/albums', 'Albums'],
  ['/library/album/a1', 'Albums'],
  ['/library/artists', 'Artists'],
  ['/library/artist/r1', 'Artists'],
])('on %s Browse is open with %s chosen', (path, chosen) => {
  renderAt(path);
  expect(browsePill().hasAttribute('data-open')).toBe(true);
  expect(current()).toBe(chosen);
  expect(screen.getByRole('link', { name: 'Albums' }).closest('[inert]')).toBeNull();
  expect(screen.getByRole('link', { name: 'Albums' }).getAttribute('href')).toBe('/library/albums');
  expect(screen.getByRole('link', { name: 'Artists' }).getAttribute('href')).toBe('/library/artists');
});
