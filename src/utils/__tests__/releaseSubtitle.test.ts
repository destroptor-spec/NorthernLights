import { appearsOnSubtitle, releaseSubtitle, releaseYear } from '../releaseSubtitle';

describe('the line under a release card', () => {
  it('reads year and type, after the collaboration when it is one', () => {
    expect(releaseSubtitle('Album', 2026)).toBe('2026 Album');
    expect(releaseSubtitle('EP', null)).toBe('EP');
    expect(releaseSubtitle('Album', 2012, 'Macklemore & Ryan Lewis')).toBe('Macklemore & Ryan Lewis · 2012 Album');
  });

  it("takes the year most tracks carry, the earlier on a tie", () => {
    expect(releaseYear([{ year: 2012 }, { year: 2012 }, { year: 2013 }])).toBe(2012);
    expect(releaseYear([{ year: 2013 }, { year: 2012 }])).toBe(2012);
    expect(releaseYear([{ year: 0 }, {}])).toBeNull();
  });

  it('puts the year before the credited artist under Also appears on', () => {
    expect(appearsOnSubtitle('Macklemore', 2012)).toBe('2012 · Macklemore');
    expect(appearsOnSubtitle('Macklemore', null)).toBe('Macklemore');
  });
});
