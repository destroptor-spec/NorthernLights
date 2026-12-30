// Collaborations on an artist page (server/database/artistCollabs.ts): a
// collaboration's releases sit with each member's own releases, credited to
// the collaboration ("Macklemore & Ryan Lewis").
import { norsonaApiRequest } from '../api/norsonaApi';
import type { ArtistCollaborationList } from '../../shared/api/v1';
import { useEffect, useState } from 'react';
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

// ── Collaborations for the track menu's Go to Artist ──────────────────────

type Member = { id: string; name: string };
/** A collaboration's members, by its id and by its lower-cased name. */
export type CollabMemberIndex = Map<string, Member[]>;

const COLLAB_LIST_FRESH_MS = 5 * 60_000;
let collabList: { at: number; index: Promise<CollabMemberIndex> } | null = null;

function loadCollabIndex(auth: Record<string, string>): Promise<CollabMemberIndex> {
  if (collabList && Date.now() - collabList.at < COLLAB_LIST_FRESH_MS) return collabList.index;
  const index = norsonaApiRequest<ArtistCollaborationList>('/artists/collaborations', auth)
    .then(({ collaborations }) => {
      const byKey: CollabMemberIndex = new Map();
      for (const collab of collaborations) {
        byKey.set(collab.id, collab.members);
        byKey.set(collab.name.toLowerCase(), collab.members);
      }
      return byKey;
    })
    .catch(() => {
      collabList = null;
      return new Map() as CollabMemberIndex;
    });
  collabList = { at: Date.now(), index };
  return index;
}

/** Collaborations' members, read once and kept five minutes; empty until read or when off. */
export function useCollabMemberIndex(auth: () => Record<string, string>, enabled: boolean): CollabMemberIndex {
  const [index, setIndex] = useState<CollabMemberIndex>(() => new Map());
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadCollabIndex(auth()).then((loaded) => { if (live) setIndex(loaded); });
    return () => { live = false; };
  }, [auth, enabled]);
  return index;
}

/**
 * A track's artists for Go to Artist: each credited artist, and after a
 * collaboration its members ("Macklemore & Ryan Lewis", Macklemore, Ryan
 * Lewis), each once.
 */
export function withCollabMembers(
  artists: ReadonlyArray<{ id: string | null; name: string }>,
  index: CollabMemberIndex,
): Array<{ id: string | null; name: string }> {
  const out: Array<{ id: string | null; name: string }> = [];
  const seen = new Set<string>();
  const add = (artist: { id: string | null; name: string }) => {
    const key = artist.name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(artist);
  };
  for (const artist of artists) {
    add(artist);
    const members = (artist.id && index.get(artist.id)) || index.get(artist.name.toLowerCase()) || [];
    for (const member of members) add(member);
  }
  return out;
}
