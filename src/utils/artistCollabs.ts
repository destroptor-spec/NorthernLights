// Collaborations on an artist page (server/database/artistCollabs.ts): a
// collaboration's releases sit with each member's own releases, marked with
// the other members ("with Ryan Lewis").
import type { ArtistDetail } from '../../shared/api/v1';
import { normalizeArtistIdentityKey } from './artistUtils';

export type ArtistCollaboration = ArtistDetail['collaborations'][number];
export type CollabArtist = ArtistDetail['collaborationMembers'][number];

const keyOf = (name: string) => normalizeArtistIdentityKey(name) || name.toLowerCase();

/**
 * Each collaboration the page's artist is in, by its id and by its name's
 * key (an album credits it by name), → the other members' names.
 */
export function collabPartners(collaborations: readonly ArtistCollaboration[], artistId: string | undefined): Map<string, string[]> {
  const partners = new Map<string, string[]>();
  for (const collab of collaborations) {
    const others = collab.members.filter(member => member.id !== artistId).map(member => member.name);
    if (others.length === 0) continue;
    partners.set(collab.id, others);
    partners.set(`name:${keyOf(collab.name)}`, others);
  }
  return partners;
}

/** The other members of the collaboration a release belongs to, or null for the artist's own. */
export function releasePartners(
  partners: Map<string, string[]>,
  tracks: ReadonlyArray<{ artistId?: string | null }>,
  albumOwner: string,
): string[] | null {
  if (partners.size === 0) return null;
  for (const track of tracks) {
    const found = track.artistId ? partners.get(track.artistId) : undefined;
    if (found) return found;
  }
  return partners.get(`name:${keyOf(albumOwner)}`) || null;
}

/** "with Ryan Lewis", "with A and B". */
export function withPartners(names: readonly string[]): string {
  const list = names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `with ${list}`;
}
