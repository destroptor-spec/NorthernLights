// Collaborations on an artist page (server/database/artistCollabs.ts): a
// collaboration's releases sit with each member's own releases, credited to
// the collaboration ("Macklemore & Ryan Lewis").
import type { ArtistDetail } from '../../shared/api/v1';
import { normalizeArtistIdentityKey } from './artistUtils';

export type ArtistCollaboration = ArtistDetail['collaborations'][number];
export type CollabArtist = ArtistDetail['collaborationMembers'][number];

const keyOf = (name: string) => normalizeArtistIdentityKey(name) || name.toLowerCase();

/**
 * The collaborations the page's artist is in, by id and by their name's key
 * (an album credits one by name), → the collaboration's name.
 */
export function collabCredits(collaborations: readonly ArtistCollaboration[]): Map<string, string> {
  const credits = new Map<string, string>();
  for (const collab of collaborations) {
    credits.set(collab.id, collab.name);
    credits.set(`name:${keyOf(collab.name)}`, collab.name);
  }
  return credits;
}

/** The collaboration a release on a member's page belongs to, or null for the artist's own. */
export function releaseCollab(
  credits: Map<string, string>,
  tracks: ReadonlyArray<{ artistId?: string | null }>,
  albumOwner: string,
): string | null {
  if (credits.size === 0) return null;
  for (const track of tracks) {
    const found = track.artistId ? credits.get(track.artistId) : undefined;
    if (found) return found;
  }
  return credits.get(`name:${keyOf(albumOwner)}`) || null;
}

/** "with Ryan Lewis", "with A and B": a member's collaboration in About. */
export function withPartners(names: readonly string[]): string {
  const list = names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `with ${list}`;
}
