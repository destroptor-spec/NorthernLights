import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { usePlayerStore } from '../store';
const { MemoryRouter } = require('react-router-dom') as typeof import('react-router-dom');

jest.mock('../hooks/usePWAInstall', () => ({ usePWAInstall: () => ({ canInstall: false, isInstalled: true, platform: 'native-prompt', install: jest.fn() }) }));
jest.mock('../utils/routePrefetch', () => ({ prefetchForTabPath: jest.fn() }));
// The search tab itself is GlobalSearch's (tested there); here only its place in the bar.
jest.mock('./GlobalSearchSlot', () => ({
  GlobalSearchSlot: ({ variant }: { variant?: string }) => <button type="button" data-variant={variant}>Search</button>,
}));
const MobileBottomTabs = (require('./MobileBottomTabs') as typeof import('./MobileBottomTabs')).default;

const onOpenSettings = jest.fn();
const onToggleScanner = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  act(() => {
    usePlayerStore.setState({ currentUser: { id: 'u1', username: 'listener', role: 'admin' }, isScanning: false, sleepTimerEndsAt: null } as never);
  });
});

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <MobileBottomTabs onOpenSettings={onOpenSettings} isScannerVisible={false} onToggleScanner={onToggleScanner} />
  </MemoryRouter>,
);

it('is Hub, Playlists, Browse, Search and Profile, Browse in the centre', () => {
  renderAt('/library/album/a1');
  const bar = screen.getByRole('navigation');
  const items = Array.from(bar.querySelectorAll('a, button')).map(el => el.getAttribute('aria-label') || el.textContent);
  expect(items).toEqual(['Hub', 'Playlists', 'Browse', 'Search', 'Profile']);
  expect(screen.getByRole('link', { name: 'Browse' }).getAttribute('href')).toBe('/library/genres');
  expect(screen.getByRole('link', { name: 'Browse' }).hasAttribute('data-active')).toBe(true);
  // Icons only: the names are for screen readers.
  expect(screen.getByRole('link', { name: 'Browse' }).textContent).toBe('');
  expect(screen.getByRole('link', { name: 'Hub' }).hasAttribute('data-active')).toBe(false);
  expect(screen.getByRole('button', { name: 'Search' }).getAttribute('data-variant')).toBe('tab');
});

it('Profile opens the menu with Settings and the sleep timer', () => {
  renderAt('/library');
  fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
  expect(screen.getByRole('button', { name: 'Sleep timer' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /scan progress/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(onOpenSettings).toHaveBeenCalled();
});

it('while a scan runs, an admin finds its progress under Profile', () => {
  act(() => { usePlayerStore.setState({ isScanning: true } as never); });
  renderAt('/library');
  fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show scan progress' }));
  expect(onToggleScanner).toHaveBeenCalled();
});
