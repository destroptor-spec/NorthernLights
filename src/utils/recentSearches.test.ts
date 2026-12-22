import { clearRecentSearches, forgetSearch, rememberSearch, resetRecentSearchesCache } from './recentSearches';

const stored = (userId: string) => JSON.parse(localStorage.getItem(`aurora.recentSearches.${userId}`) || '[]');

beforeEach(() => {
  localStorage.clear();
  resetRecentSearchesCache();
});

it('keeps the newest first, once each (case aside), tidied, at most eight, per user', () => {
  rememberSearch('u1', 'daft punk');
  rememberSearch('u1', '  Moby  ');
  rememberSearch('u1', 'Daft   Punk');
  expect(stored('u1')).toEqual(['Daft Punk', 'Moby']);
  for (let i = 0; i < 10; i++) rememberSearch('u1', `term ${i}`);
  expect(stored('u1')).toHaveLength(8);
  expect(stored('u1')[0]).toBe('term 9');
  expect(stored('u2')).toEqual([]);
});

it('ignores blanks and signed-out moments; forgets one or all', () => {
  rememberSearch('u1', '   ');
  rememberSearch(null, 'nobody');
  expect(localStorage.length).toBe(0);
  rememberSearch('u1', 'a');
  rememberSearch('u1', 'b');
  forgetSearch('u1', 'a');
  expect(stored('u1')).toEqual(['b']);
  clearRecentSearches('u1');
  expect(localStorage.getItem('aurora.recentSearches.u1')).toBeNull();
});

it('survives a damaged entry', () => {
  localStorage.setItem('aurora.recentSearches.u1', '{not json');
  rememberSearch('u1', 'ok');
  expect(stored('u1')).toEqual(['ok']);
});
