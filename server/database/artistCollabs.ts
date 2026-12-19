// Collaborations: an artist of its own made of artists who also stand alone
// ("Macklemore & Ryan Lewis"). The collaboration keeps its page; its releases
// also sit with each member's own releases, marked "with …", and the members
// and the collaboration link to each other in About. Kept out of each other's
// Similar artists.
//
// The link is a library decision, like a merge: the files keep their credits.
// The review sets it ("Collaboration of A and B", source 'review'), and so
// does MusicBrainz's "collaboration" relation when every member is an artist
// in the library (source 'musicbrainz', artistCollabEnrichment.service.ts).

import type { Pool, PoolClient } from 'pg';
import { artistImageSql } from '../utils/artistImage';
import { joinedCreditSplits, listedPeople } from '../../shared/artistCredit';

export type CollabSource = 'review' | 'musicbrainz';

export interface CollabArtist {
  id: string;
  name: string;
  imageUrl: string | null;
}

export interface ArtistCollab extends CollabArtist {
  members: CollabArtist[];
}

type Db = Pool | PoolClient;

/**
 * The people a collaboration's name lists: "Macklemore & Ryan Lewis" →
 * [Macklemore, Ryan Lewis]; "A, B & C" → [A, B, C]. Null for a name with no
 * joiner. Which names are artists of their own is the caller's to check.
 */
export function collabMemberNames(name: string | null | undefined): string[] | null {
  return listedPeople(name) || joinedCreditSplits(name)[0] || null;
}

/**
 * Makes `collabId` a collaboration of `memberIds`, in that order. The review's
 * answer replaces the members; MusicBrainz's adds to them but never turns a
 * review link back into a MusicBrainz one. Fewer than two members links nothing.
 */
export async function linkCollabMembers(db: Db, collabId: string, memberIds: string[], source: CollabSource): Promise<boolean> {
  const ids = [...new Set(memberIds.map(String))].filter(id => id !== collabId);
  if (ids.length < 2) return false;
  if (source === 'review') {
    await db.query('DELETE FROM artist_collab_members WHERE collab_id = $1 AND NOT (member_id = ANY($2::uuid[]))', [collabId, ids]);
  }
  await db.query(`
    INSERT INTO artist_collab_members (collab_id, member_id, position, source)
    SELECT $1, m.id, (m.ord - 1)::smallint, $3
    FROM unnest($2::uuid[]) WITH ORDINALITY AS m(id, ord)
    ON CONFLICT (collab_id, member_id) DO UPDATE SET
      position = EXCLUDED.position,
      source = CASE WHEN artist_collab_members.source = 'review' THEN 'review' ELSE EXCLUDED.source END
  `, [collabId, ids, source]);
  return true;
}

export async function unlinkCollab(db: Db, collabId: string): Promise<void> {
  await db.query('DELETE FROM artist_collab_members WHERE collab_id = $1', [collabId]);
}

/** A collaboration's members, in order; empty for an artist that isn't one. */
export async function getCollabMembers(db: Db, collabId: string): Promise<CollabArtist[]> {
  const res = await db.query(`
    SELECT a.id, a.name, ${artistImageSql('a')} AS image_url
    FROM artist_collab_members m JOIN artists a ON a.id = m.member_id
    WHERE m.collab_id = $1 AND a.merged_into IS NULL
    ORDER BY m.position, a.name
  `, [collabId]);
  return res.rows.map(toArtist);
}

/** The collaborations an artist is a member of, each with all its members. */
export async function getMemberCollabs(db: Db, memberId: string): Promise<ArtistCollab[]> {
  const res = await db.query(`
    SELECT c.id, c.name, ${artistImageSql('c')} AS image_url,
           (SELECT COALESCE(json_agg(json_build_object('id', a.id, 'name', a.name, 'imageUrl', ${artistImageSql('a')})
                    ORDER BY o.position, a.name), '[]'::json)
              FROM artist_collab_members o JOIN artists a ON a.id = o.member_id
             WHERE o.collab_id = c.id AND a.merged_into IS NULL) AS members
    FROM artist_collab_members m JOIN artists c ON c.id = m.collab_id
    WHERE m.member_id = $1 AND c.merged_into IS NULL
    ORDER BY c.name
  `, [memberId]);
  return res.rows.map((row: any) => ({
    ...toArtist(row),
    members: (row.members || []).map((member: any) => ({
      id: String(member.id), name: String(member.name), imageUrl: member.imageUrl || null,
    })),
  }));
}

/** Every collaboration with its members in order (the track menu's Go to Artist lists them). */
export async function listCollaborations(db: Db): Promise<Array<{ id: string; name: string; members: Array<{ id: string; name: string }> }>> {
  const res = await db.query(`
    SELECT c.id, c.name,
           json_agg(json_build_object('id', a.id, 'name', a.name) ORDER BY m.position, a.name) AS members
      FROM artist_collab_members m
      JOIN artists c ON c.id = m.collab_id AND c.merged_into IS NULL
      JOIN artists a ON a.id = m.member_id AND a.merged_into IS NULL
     GROUP BY c.id, c.name
     ORDER BY c.name`);
  return res.rows.map((row: any) => ({
    id: String(row.id),
    name: String(row.name),
    members: (row.members || []).map((member: any) => ({ id: String(member.id), name: String(member.name) })),
  }));
}

/**
 * The artists a collaboration ties to this one: its collaborations, their
 * other members, and, for a collaboration, its members. Similar artists
 * leaves them out: About links them already.
 */
export async function getCollabLinkedArtistIds(db: Db, artistId: string): Promise<string[]> {
  const res = await db.query(`
    SELECT collab_id AS id FROM artist_collab_members WHERE member_id = $1
    UNION SELECT member_id FROM artist_collab_members WHERE collab_id = $1
    UNION SELECT other.member_id FROM artist_collab_members mine
          JOIN artist_collab_members other ON other.collab_id = mine.collab_id
          WHERE mine.member_id = $1
  `, [artistId]);
  return res.rows.map((row: any) => String(row.id)).filter(id => id !== artistId);
}

/** Every artist that is a collaboration. */
export async function getCollabIds(db: Db): Promise<Set<string>> {
  return new Set((await db.query('SELECT DISTINCT collab_id FROM artist_collab_members')).rows.map((row: any) => String(row.collab_id)));
}

/**
 * A merge moves the folded row's links to the row it was folded into; a link
 * from an artist to itself goes.
 */
export async function moveCollabLinks(db: Db, fromId: string, toId: string): Promise<void> {
  await db.query(`
    INSERT INTO artist_collab_members (collab_id, member_id, position, source, created_at)
    SELECT CASE WHEN collab_id = $1 THEN $2 ELSE collab_id END,
           CASE WHEN member_id = $1 THEN $2 ELSE member_id END,
           position, source, created_at
    FROM artist_collab_members
    WHERE (collab_id = $1 OR member_id = $1)
      AND (CASE WHEN collab_id = $1 THEN $2 ELSE collab_id END) <> (CASE WHEN member_id = $1 THEN $2 ELSE member_id END)
    ON CONFLICT (collab_id, member_id) DO NOTHING
  `, [fromId, toId]);
  await db.query('DELETE FROM artist_collab_members WHERE collab_id = $1 OR member_id = $1', [fromId]);
}

const toArtist = (row: any): CollabArtist => ({ id: String(row.id), name: String(row.name), imageUrl: row.image_url || null });
