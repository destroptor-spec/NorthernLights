import { getUserSetting, updateUserSetting } from '../database';
import { addRecentSearch, normaliseRecentSearches, removeRecentSearch } from '../../shared/recentSearches';

// "Your last searches" (user setting `recentSearches`): what a user searched
// and then chose a result from, newest first, the same on every device.
// The rule for the list is shared with the web app (shared/recentSearches.ts).

const SETTING = 'recentSearches';

export async function getRecentSearches(userId: string): Promise<string[]> {
  return normaliseRecentSearches(await getUserSetting(userId, SETTING));
}

export function rememberRecentSearch(userId: string, term: string): Promise<string[]> {
  return updateUserSetting(userId, SETTING, current => addRecentSearch(normaliseRecentSearches(current), term));
}

export function forgetRecentSearch(userId: string, term: string): Promise<string[]> {
  return updateUserSetting(userId, SETTING, current => removeRecentSearch(normaliseRecentSearches(current), term));
}

export function clearRecentSearches(userId: string): Promise<string[]> {
  return updateUserSetting(userId, SETTING, () => [] as string[]);
}
