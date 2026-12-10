import { readPendingWalks, withPendingWalk, walksToResume } from './libraryResume';

describe('libraryResume', () => {
  it('reads the stored list, ignoring bad values', () => {
    expect(readPendingWalks(['/music', '/more'])).toEqual(['/music', '/more']);
    expect(readPendingWalks('["/music"]')).toEqual(['/music']);
    expect(readPendingWalks(null)).toEqual([]);
    expect(readPendingWalks('not json')).toEqual([]);
    expect(readPendingWalks(['/music', 3, '', null])).toEqual(['/music']);
  });

  it('adds a folder once when its walk starts and removes it when the walk finishes', () => {
    const started = withPendingWalk(['/music'], '/more', true);
    expect(started).toEqual(['/music', '/more']);
    expect(withPendingWalk(started, '/more', true)).toEqual(['/music', '/more']);
    expect(withPendingWalk(started, '/music', false)).toEqual(['/more']);
    expect(withPendingWalk(null, '/music', false)).toEqual([]);
  });

  it('walks again only folders still mapped, in mapped order', () => {
    expect(walksToResume(['/b', '/gone', '/a'], ['/a', '/b', '/c'])).toEqual(['/a', '/b']);
    expect(walksToResume(null, ['/a'])).toEqual([]);
  });
});
