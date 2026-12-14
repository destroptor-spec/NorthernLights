import { fireEvent, render } from '@testing-library/react';
import { CrossfadeBackdrop } from './CrossfadeBackdrop';

const images = () => [...document.querySelectorAll('.crossfade-backdrop img')] as HTMLImageElement[];
const state = () => images().map((img) => `${img.getAttribute('src')}${img.classList.contains('is-shown') ? '*' : ''}`);

it('fades a new picture in over the old one over 6 s, then lets the old one go', () => {
  const { rerender } = render(<CrossfadeBackdrop src="/a.jpg" />);
  fireEvent.load(images()[0]);
  expect(state()).toEqual(['/a.jpg*']);
  expect(images()[0].style.transitionDuration).toBe('6000ms');

  rerender(<CrossfadeBackdrop src="/b.jpg" />);
  // Until it has loaded, the old picture stays alone in view.
  expect(state()).toEqual(['/a.jpg*', '/b.jpg']);
  fireEvent.load(images()[1]);
  expect(state()).toEqual(['/a.jpg*', '/b.jpg*']);
  fireEvent.transitionEnd(images()[1]);
  expect(state()).toEqual(['/b.jpg*']);
});

it('keeps the last good picture when the next one fails to load', () => {
  const { rerender } = render(<CrossfadeBackdrop src="/a.jpg" />);
  fireEvent.load(images()[0]);
  rerender(<CrossfadeBackdrop src="/broken.jpg" />);
  fireEvent.error(images()[1]);
  expect(state()).toEqual(['/a.jpg*']);
});

it('skips a picture still loading when a newer one is ready first', () => {
  const { rerender } = render(<CrossfadeBackdrop src="/a.jpg" />);
  fireEvent.load(images()[0]);
  rerender(<CrossfadeBackdrop src="/slow.jpg" />);
  rerender(<CrossfadeBackdrop src="/c.jpg" />);
  fireEvent.load(images()[2]);
  expect(state()).toEqual(['/a.jpg*', '/c.jpg*']);
});
