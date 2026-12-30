/** @jest-environment jsdom */
import { installPressFeedback } from '../pressFeedback';

let remove: () => void;
const card = () => document.querySelector('.card-press')!;
const pressed = () => card().classList.contains('is-pressed');
const pointer = (type: string, on: Element, at = 0) => {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: at, clientY: 0 });
  on.dispatchEvent(event);
};

beforeEach(() => {
  jest.useFakeTimers();
  document.body.innerHTML = '<div class="card-press"><span>Title</span><button>Play</button><a data-card-link href="#">Open</a></div>';
  remove = installPressFeedback();
});
afterEach(() => { remove(); jest.useRealTimers(); });

it('shows a quick tap, and lets go again', () => {
  pointer('pointerdown', document.querySelector('span')!);
  pointer('pointerup', document.querySelector('span')!);
  expect(pressed()).toBe(true);
  jest.advanceTimersByTime(400);
  expect(pressed()).toBe(false);
});

it('shows a held finger', () => {
  pointer('pointerdown', document.querySelector('a')!);
  jest.advanceTimersByTime(50);
  expect(pressed()).toBe(true);
});

it('lights nothing when the finger scrolls', () => {
  pointer('pointerdown', card());
  pointer('pointermove', card(), 30);
  jest.advanceTimersByTime(500);
  expect(pressed()).toBe(false);
  pointer('pointerdown', card());
  pointer('pointercancel', card());
  jest.advanceTimersByTime(500);
  expect(pressed()).toBe(false);
});

it('leaves the card alone when a button in it is pressed', () => {
  pointer('pointerdown', document.querySelector('button')!);
  pointer('pointerup', document.querySelector('button')!);
  expect(pressed()).toBe(false);
});
