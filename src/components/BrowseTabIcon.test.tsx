import React from 'react';
import { act, render } from '@testing-library/react';
import { BrowseTabIcon } from './BrowseTabIcon';
import { emitBrowseSwipe } from '../utils/browseSwipeSignal';

const icon = (container: HTMLElement) => (container.querySelector('.mobile-tab__flip') as HTMLElement).dataset.icon;
const ring = (container: HTMLElement) => container.querySelector('.mobile-tab__ring path') as SVGPathElement;

it('shows the view it is in: Browse for genres (and styles, labels), Artists, Albums', () => {
  const { container, rerender } = render(<BrowseTabIcon section="genres" active />);
  expect(icon(container)).toBe('genres');
  rerender(<BrowseTabIcon section="artists" active />);
  expect(icon(container)).toBe('artists');
  rerender(<BrowseTabIcon section="albums" active />);
  expect(icon(container)).toBe('albums');
  expect(container.querySelector('.lucide-disc-3, .lucide-disc3')).toBeTruthy();
});

it('rings up from the top centre as a swipe goes, closes on going through, and falls back on a cancel', () => {
  jest.useFakeTimers();
  const { container, rerender } = render(<BrowseTabIcon section="genres" active />);
  const path = ring(container);
  expect(path.style.opacity).toBe('0');

  act(() => emitBrowseSwipe({ type: 'progress', progress: 0.5 }));
  expect(path.style.strokeDasharray.replace(/px/g, '')).toBe('25 50 25');
  expect(path.style.opacity).toBe('1');

  act(() => emitBrowseSwipe({ type: 'cancel' }));
  expect(path.style.strokeDasharray.replace(/px/g, '')).toBe('0 100 0');
  expect(path.style.opacity).toBe('0');

  act(() => emitBrowseSwipe({ type: 'progress', progress: 0.8 }));
  act(() => emitBrowseSwipe({ type: 'commit' }));
  expect(path.style.strokeDasharray.replace(/px/g, '')).toBe('50 0 50');
  // The view changes: the icon turns to Albums, then the ring goes.
  rerender(<BrowseTabIcon section="albums" active />);
  expect(icon(container)).toBe('albums');
  expect(path.style.opacity).toBe('0');
  act(() => { jest.advanceTimersByTime(300); });
  expect(path.style.strokeDasharray.replace(/px/g, '')).toBe('0 100 0');
  jest.useRealTimers();
});
