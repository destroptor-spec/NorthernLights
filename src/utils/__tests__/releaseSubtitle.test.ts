import { releaseSubtitle, releaseYear } from '../releaseSubtitle';

describe('the line under a release card', () => {
  it('reads type and year, after the collaboration when it is one', () => {
    expect(releaseSubtitle('Album', 2026)).toBe('Album 2026');
    expect(releaseSubtitle('EP', null)).toBe('EP');
    expect(releaseSubtitle('Album', 2012, 'Macklemore & Ryan Lewis')).toBe('Macklemore & Ryan Lewis · Album 2012');
  });

  it("takes the year most tracks carry, the earlier on a tie", () => {
    expect(releaseYear([{ year: 2012 }, { year: 2012 }, { year: 2013 }])).toBe(2012);
    expect(releaseYear([{ year: 2013 }, { year: 2012 }])).toBe(2012);
    expect(releaseYear([{ year: 0 }, {}])).toBeNull();
  });
});
