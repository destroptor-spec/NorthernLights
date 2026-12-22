import { addRecentSearch, normaliseRecentSearches, removeRecentSearch, RECENT_SEARCH_LIMIT } from './recentSearches';

it('puts a search first, once (case aside), tidied, within the limit', () => {
  let list: string[] = [];
  list = addRecentSearch(list, 'daft punk');
  list = addRecentSearch(list, '  Moby ');
  list = addRecentSearch(list, 'Daft   Punk');
  expect(list).toEqual(['Daft Punk', 'Moby']);
  for (let i = 0; i < 20; i++) list = addRecentSearch(list, `t${i}`);
  expect(list).toHaveLength(RECENT_SEARCH_LIMIT);
  expect(list[0]).toBe('t19');
  expect(addRecentSearch(['a'], '   ')).toEqual(['a']);
});

it('keeps accents apart, and forgets exactly what is listed', () => {
  expect(addRecentSearch(['Bjork'], 'Björk')).toEqual(['Björk', 'Bjork']);
  expect(removeRecentSearch(['a', 'b'], 'a')).toEqual(['b']);
});

it('reads anything stored as a clean list', () => {
  expect(normaliseRecentSearches(null)).toEqual([]);
  expect(normaliseRecentSearches('nope')).toEqual([]);
  expect(normaliseRecentSearches(['x', 3, ' x ', '', 'y'])).toEqual(['x', 'y']);
});
