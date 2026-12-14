import { POPULARITY_GUARDS, popularityScore, rankByPopularity } from './popularity';

const item = (title: string, artistKey: string, listeners: number | null, plays: number | null = null) => ({ title, artistKey, listeners, plays });

describe('what popular means', () => {
  it('on one artist\'s page: most listeners first', () => {
    const ranked = rankByPopularity([item('B', 'x', 9_000), item('A', 'x', 20_000), item('C', 'x', 600)], 'lastfm');
    expect(ranked.map((t) => t.title)).toEqual(['A', 'B', 'C']);
  });

  it('across artists: the share of the artist\'s listeners, weighted by the artist\'s size', () => {
    const known = new Map([['big', 2_500_000], ['small', 20_000]]);
    // 250,000 of 2.5M (10 %) against 12,000 of 20,000 (60 %).
    const ranked = rankByPopularity([item('Big deep cut', 'big', 250_000), item('Small hit', 'small', 12_000)], 'lastfm', known);
    expect(ranked.map((t) => t.title)).toEqual(['Small hit', 'Big deep cut']);
    // The big artist's real hit still leads.
    const withHit = rankByPopularity([item('Big hit', 'big', 1_500_000), item('Small hit', 'small', 12_000)], 'lastfm', known);
    expect(withHit[0].title).toBe('Big hit');
  });

  it('guards low counts: too few listeners go last, and a tiny audience counts as the floor', () => {
    const guards = POPULARITY_GUARDS.listenbrainz;
    expect(popularityScore(item('x', 'a', 5), 5, guards)).toEqual({ score: expect.any(Number), enough: false });
    // 50 listeners of a 50-listener artist is half of the floor of 100, not all of it.
    expect(popularityScore(item('x', 'a', 50), 50, guards).score).toBeLessThan(0.5);
    const ranked = rankByPopularity([item('Tiny', 'a', 5), item('Real', 'b', 40)], 'listenbrainz', new Map([['a', 5], ['b', 5_000]]));
    expect(ranked.map((t) => t.title)).toEqual(['Real', 'Tiny']);
  });

  it('guards high counts: size stops growing at the cap', () => {
    const guards = POPULARITY_GUARDS.lastfm;
    // The same 10 % share at the cap and at four times it scores the same.
    const atCap = popularityScore(item('x', 'a', 300_000), guards.sizeCap, guards).score;
    expect(popularityScore(item('x', 'a', 1_200_000), guards.sizeCap * 4, guards).score).toBeCloseTo(atCap, 10);
    expect(atCap).toBeCloseTo(0.1, 10);
  });

  it('estimates an artist\'s audience from its best track here when the provider has no count', () => {
    const ranked = rankByPopularity([item('Second', 'a', 2_000), item('First', 'a', 8_000)], 'lastfm');
    expect(ranked.map((t) => t.title)).toEqual(['First', 'Second']);
  });

  it('leaves out songs with no counts at all', () => {
    expect(rankByPopularity([item('Silent', 'a', null, null), item('Heard', 'a', 0, 10)], 'listenbrainz').map((t) => t.title)).toEqual(['Heard']);
  });
});
