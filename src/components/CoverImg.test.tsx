import { act, fireEvent, render } from '@testing-library/react';
import { CoverImg } from './CoverImg';

const picture = (container: HTMLElement) => container.querySelector('img')!;
afterEach(() => jest.restoreAllMocks());

it('fades in a picture that had to be fetched', () => {
  const onLoad = jest.fn();
  const { container } = render(<CoverImg src="/a" alt="" className="mine" onLoad={onLoad} />);
  expect(picture(container).dataset.cover).toBe('waiting');
  expect(picture(container).className).toBe('cover-img mine');
  fireEvent.load(picture(container));
  expect(picture(container).dataset.cover).toBe('fading');
  expect(onLoad).toHaveBeenCalled();
});

it('shows a picture the browser already holds without a fade', () => {
  jest.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
  jest.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(300);
  const { container } = render(<CoverImg src="/a" alt="" />);
  fireEvent.load(picture(container));
  expect(picture(container).dataset.cover).toBe('shown');
});

it('starts the fade once the picture is decoded', async () => {
  let decoded = () => {};
  const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
  image.decode = () => new Promise<void>((resolve) => { decoded = resolve; });
  try {
    const { container } = render(<CoverImg src="/a" alt="" />);
    fireEvent.load(picture(container));
    expect(picture(container).dataset.cover).toBe('waiting');
    await act(async () => decoded());
    expect(picture(container).dataset.cover).toBe('fading');
  } finally { delete image.decode; }
});

it('does not hide the picture again when it changes', () => {
  const { container, rerender } = render(<CoverImg src="/a" alt="" />);
  fireEvent.load(picture(container));
  rerender(<CoverImg src="/b" alt="" />);
  fireEvent.load(picture(container));
  expect(picture(container).dataset.cover).toBe('fading');
});

it('never stays invisible after an error', () => {
  const onError = jest.fn();
  const { container } = render(<CoverImg src="/a" alt="Cover" onError={onError} />);
  fireEvent.error(picture(container));
  expect(picture(container).dataset.cover).toBe('shown');
  expect(onError).toHaveBeenCalled();
});

it('says it is shown only once the fade is over', async () => {
  let finish = () => {};
  const element = HTMLElement.prototype as unknown as { getAnimations?: () => { finished: Promise<void> }[] };
  element.getAnimations = () => [{ finished: new Promise<void>((resolve) => { finish = resolve; }) }];
  try {
    const onShown = jest.fn();
    const { container } = render(<CoverImg src="/a" alt="" onShown={onShown} />);
    fireEvent.load(picture(container));
    await act(async () => {});
    expect(onShown).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(onShown).toHaveBeenCalledTimes(1);
  } finally { delete element.getAnimations; }
});

it('says it is shown at once when nothing fades (reduced motion)', () => {
  const onShown = jest.fn();
  const { container } = render(<CoverImg src="/a" alt="" onShown={onShown} />);
  expect(onShown).not.toHaveBeenCalled();
  fireEvent.load(picture(container));
  expect(onShown).toHaveBeenCalled();
});
