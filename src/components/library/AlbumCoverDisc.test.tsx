import { act, render } from '@testing-library/react';
import { AlbumCoverDisc } from './AlbumCoverDisc';

jest.mock('../AlbumArt', () => ({ AlbumArt: ({ onShown }: { onShown?: () => void }) => { coverShown = onShown; return <img alt="" />; } }));
let coverShown: (() => void) | undefined;
const disc = { mediumUrl: undefined as string | undefined, frontUrl: undefined };
jest.mock('../../hooks/useDiscImage', () => ({ useDiscImage: () => disc }));

const rendered = (media?: string | null) => render(<AlbumCoverDisc artUrl="/api/art/x" artist="A" album="B" media={media} />).container.querySelector('.album-disc')!;

it('makes the made-up disc a CD when the files are tagged as one, a record otherwise', () => {
  expect(rendered('CD').getAttribute('data-medium')).toBe('cd');
  expect(rendered('Enhanced CD').getAttribute('data-medium')).toBe('cd');
  expect(rendered('12" Vinyl').getAttribute('data-medium')).toBeNull();
  expect(rendered('Digital Media').getAttribute('data-medium')).toBeNull();
  expect(rendered(undefined).getAttribute('data-medium')).toBeNull();
});

it('keeps a real disc scan whatever the medium', () => {
  disc.mediumUrl = 'https://coverartarchive.org/release/x/medium.jpg';
  const el = rendered('CD');
  expect(el.getAttribute('data-synthetic')).toBe('false');
  expect(el.getAttribute('data-medium')).toBeNull();
  disc.mediumUrl = undefined;
});

describe('the roll-out', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const frames = () => act(() => { jest.advanceTimersByTime(100); });
  const page = (albumId: string, artUrl?: string) => <AlbumCoverDisc albumId={albumId} artUrl={artUrl} artist="A" album="B" />;
  const sleeve = (container: HTMLElement) => (container.querySelector('.album-cover-disc') as HTMLElement).dataset;

  it('waits, unseen, until the cover has faded in, for each album', () => {
    const { container, rerender } = render(page('1', '/api/art/x'));
    frames();
    expect(sleeve(container)).toMatchObject({ rolled: 'false', coverShown: 'false' });
    act(() => coverShown!());
    frames();
    expect(sleeve(container)).toMatchObject({ rolled: 'true', coverShown: 'true' });
    rerender(page('2', '/api/art/y'));
    frames();
    expect(sleeve(container)).toMatchObject({ rolled: 'false', coverShown: 'false' });
  });

  it('has nothing to wait for without a cover', () => {
    const { container } = render(page('1'));
    frames();
    expect(sleeve(container).rolled).toBe('true');
  });
});
