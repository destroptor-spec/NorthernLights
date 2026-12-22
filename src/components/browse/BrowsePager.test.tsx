import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
const { MemoryRouter, Routes, Route, useLocation } = require('react-router-dom') as typeof import('react-router-dom');

jest.mock('../../utils/routePrefetch', () => ({ prefetchForTabPath: jest.fn() }));
const { prefetchForTabPath } = require('../../utils/routePrefetch') as { prefetchForTabPath: jest.Mock };
const { BrowsePager } = require('./BrowsePager') as typeof import('./BrowsePager');

let phone = true;
beforeEach(() => {
  phone = true;
  prefetchForTabPath.mockClear();
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px') ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1; });
});
afterEach(() => jest.restoreAllMocks());

const Where: React.FC = () => <p data-testid="where">{useLocation().pathname}</p>;

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <BrowsePager>
      <Routes>
        <Route path="*" element={<div data-testid="page"><button type="button">Card</button><Where /></div>} />
      </Routes>
    </BrowsePager>
  </MemoryRouter>,
);

/** A touch pointer event (the test DOM has no PointerEvent). */
const touch = (target: Element, type: string, x: number, y = 300, timeStamp?: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: y });
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  act(() => { target.dispatchEvent(event); });
};

const swipe = (from: number, to: number, y = 300) => {
  const card = screen.getByText('Card');
  touch(card, 'pointerdown', from, y, 0);
  touch(card, 'pointermove', from + (to - from) / 2, y, 100);
  touch(card, 'pointermove', to, y, 200);
  touch(card, 'pointerup', to, y, 200);
};

it('shows Artists, Genres and Albums tabs on a phone, Genres chosen, and warms the views beside', () => {
  renderAt('/library/genres');
  const tabs = screen.getAllByRole('tab');
  expect(tabs.map(tab => tab.textContent)).toEqual(['Artists', 'Genres', 'Albums']);
  expect(screen.getByRole('tab', { name: 'Genres' }).getAttribute('aria-selected')).toBe('true');
  expect(prefetchForTabPath).toHaveBeenCalledWith('/library/artists');
  expect(prefetchForTabPath).toHaveBeenCalledWith('/library/albums');
});

it('a tab tap opens that view', () => {
  renderAt('/library/genres');
  fireEvent.click(screen.getByRole('tab', { name: 'Albums' }));
  expect(screen.getByTestId('where').textContent).toBe('/library/albums');
  expect(screen.getByRole('tab', { name: 'Albums' }).getAttribute('aria-selected')).toBe('true');
});

it('swiping left from Genres opens Albums, swiping right opens Artists', () => {
  renderAt('/library/genres');
  swipe(300, 100);
  expect(screen.getByTestId('where').textContent).toBe('/library/albums');
  swipe(100, 300);
  swipe(100, 300);
  expect(screen.getByTestId('where').textContent).toBe('/library/artists');
});

it('tells the bottom bar how far a swipe has gone, and whether it went through', () => {
  const { onBrowseSwipe } = require('../../utils/browseSwipeSignal') as typeof import('../../utils/browseSwipeSignal');
  const events: string[] = [];
  const stop = onBrowseSwipe(event => events.push(event.type === 'progress' ? `progress ${event.progress > 0 ? '+' : '0'}` : event.type));
  renderAt('/library/genres');
  swipe(300, 100);
  expect(events).toContain('progress +');
  expect(events.at(-1)).toBe('commit');
  events.length = 0;
  swipe(100, 300); // back to Genres
  const card = screen.getByText('Card');
  touch(card, 'pointerdown', 200, 300, 0);
  touch(card, 'pointermove', 170, 300, 400);
  touch(card, 'pointerup', 170, 300, 800);
  expect(events.at(-1)).toBe('cancel');
  stop();
});

it('a short slow drag, a vertical scroll or a pull past the last view stays put', () => {
  renderAt('/library/artists');
  // Past the first view: nothing to the left of Artists.
  swipe(100, 350);
  expect(screen.getByTestId('where').textContent).toBe('/library/artists');
  // Mostly vertical: the page scrolls, no swipe.
  const card = screen.getByText('Card');
  touch(card, 'pointerdown', 200, 300, 0);
  touch(card, 'pointermove', 170, 100, 100);
  touch(card, 'pointerup', 120, 50, 200);
  expect(screen.getByTestId('where').textContent).toBe('/library/artists');
  // A short, slow drag springs back.
  touch(card, 'pointerdown', 200, 300, 0);
  touch(card, 'pointermove', 170, 300, 400);
  touch(card, 'pointerup', 170, 300, 800);
  expect(screen.getByTestId('where').textContent).toBe('/library/artists');
});

it('a swipe that ends on a card does not tap it', () => {
  renderAt('/library/genres');
  const onClick = jest.fn();
  screen.getByText('Card').addEventListener('click', onClick);
  swipe(300, 100);
  fireEvent.click(screen.getByText('Card'));
  expect(onClick).not.toHaveBeenCalled();
});

it('leaves desktop, detail pages and mouse drags alone', () => {
  phone = false;
  const { unmount } = renderAt('/library/genres');
  expect(screen.queryByRole('tablist')).toBeNull();
  swipe(300, 100);
  expect(screen.getByTestId('where').textContent).toBe('/library/genres');
  unmount();

  phone = true;
  renderAt('/library/album/a1');
  expect(screen.queryByRole('tablist')).toBeNull();
  swipe(300, 100);
  expect(screen.getByTestId('where').textContent).toBe('/library/album/a1');
});
