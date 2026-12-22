import { addRecentSearch, normaliseRecentSearches, removeRecentSearch, RECENT_SEARCH_LIMIT, type RecentSearchRef } from './recentSearches';

const artist = (id: string): RecentSearchRef => ({ type: 'artist', id });

it('puts a pick first, once, and keeps the last 30', () => {
  let list: RecentSearchRef[] = [];
  list = addRecentSearch(list, artist('a'));
  list = addRecentSearch(list, { type: 'album', id: 'a' });
  list = addRecentSearch(list, artist('a'));
  expect(list).toEqual([artist('a'), { type: 'album', id: 'a' }]);
  for (let i = 0; i < 40; i++) list = addRecentSearch(list, artist(`x${i}`));
  expect(RECENT_SEARCH_LIMIT).toBe(30);
  expect(list).toHaveLength(30);
  expect(list[0]).toEqual(artist('x39'));
  expect(list[29]).toEqual(artist('x10'));
});

it('forgets one result, and keeps extra fields on the entries it is given', () => {
  const shown = [{ type: 'artist' as const, id: 'a', name: 'A' }, { type: 'track' as const, id: 't', name: 'T' }];
  expect(removeRecentSearch(shown, artist('a'))).toEqual([{ type: 'track', id: 't', name: 'T' }]);
});

it('reads anything stored as clean references (an old list of typed words included)', () => {
  expect(normaliseRecentSearches(null)).toEqual([]);
  expect(normaliseRecentSearches(['chase and', 'moby'])).toEqual([]);
  expect(normaliseRecentSearches([artist('a'), { type: 'genre', id: 'g' }, { type: 'album', id: '' }, artist('a'), { type: 'label', id: 'l', extra: 1 }]))
    .toEqual([artist('a'), { type: 'label', id: 'l' }]);
});
