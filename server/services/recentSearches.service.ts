import { getAlbumCardsByIds, getArtistCardsByIds, getUserSetting, updateUserSetting } from '../database';
import { getLabelRefsByIds } from '../database/labels';
import { getApiV1TracksByIds, mapAlbumSummaryV1, mapArtistSummaryV1 } from './apiV1Dto.service';
import { addRecentSearch, normaliseRecentSearches, removeRecentSearch, type RecentSearchRef } from '../../shared/recentSearches';
import type { RecentSearch } from '../../shared/api/v1';

// "Your last searches" (user setting `recentSearches`): the results a user
// chose from a search, newest first, the same on every device. Kept as
// references ({type, id}); every answer reads them as they are now (current
// name, picture), leaving out what has left the library. The list rule is
// shared with the web app (shared/recentSearches.ts).

const SETTING = 'recentSearches';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const idsOf = (refs: RecentSearchRef[], type: RecentSearchRef['type'], uuidOnly: boolean) =>
  refs.filter((ref) => ref.type === type && (!uuidOnly || UUID_RE.test(ref.id))).map((ref) => ref.id);

/** The references as results, in order; any that no longer resolve are left out. */
export async function resolveRecentSearches(userId: string, refs: RecentSearchRef[]): Promise<RecentSearch[]> {
  const [artists, albums, tracks, labels] = await Promise.all([
    getArtistCardsByIds(idsOf(refs, 'artist', true)),
    getAlbumCardsByIds(idsOf(refs, 'album', true)),
    getApiV1TracksByIds(userId, idsOf(refs, 'track', false)),
    getLabelRefsByIds(idsOf(refs, 'label', true)),
  ]);
  const artistById = new Map(artists.map((row: any) => [String(row.id), mapArtistSummaryV1(row)]));
  const albumById = new Map(albums.map((row: any) => [String(row.id), mapAlbumSummaryV1(row)]));
  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const labelById = new Map(labels.map((label) => [label.id, label]));
  return refs.flatMap((ref): RecentSearch[] => {
    const key = ref.id.toLowerCase();
    if (ref.type === 'artist') { const item = artistById.get(key) ?? artistById.get(ref.id); return item ? [{ type: 'artist', item }] : []; }
    if (ref.type === 'album') { const item = albumById.get(key) ?? albumById.get(ref.id); return item ? [{ type: 'album', item }] : []; }
    if (ref.type === 'label') { const item = labelById.get(key) ?? labelById.get(ref.id); return item ? [{ type: 'label', item }] : []; }
    const item = trackById.get(ref.id);
    return item ? [{ type: 'track', item }] : [];
  });
}

const stored = async (userId: string) => normaliseRecentSearches(await getUserSetting(userId, SETTING));

export async function getRecentSearches(userId: string): Promise<RecentSearch[]> {
  return resolveRecentSearches(userId, await stored(userId));
}

export async function rememberRecentSearch(userId: string, ref: RecentSearchRef): Promise<RecentSearch[]> {
  const list = await updateUserSetting(userId, SETTING, (current) => addRecentSearch(normaliseRecentSearches(current), { type: ref.type, id: ref.id }));
  return resolveRecentSearches(userId, list);
}

export async function forgetRecentSearch(userId: string, ref: RecentSearchRef): Promise<RecentSearch[]> {
  const list = await updateUserSetting(userId, SETTING, (current) => removeRecentSearch(normaliseRecentSearches(current), ref));
  return resolveRecentSearches(userId, list);
}

export async function clearRecentSearches(userId: string): Promise<RecentSearch[]> {
  await updateUserSetting(userId, SETTING, () => [] as RecentSearchRef[]);
  return [];
}
