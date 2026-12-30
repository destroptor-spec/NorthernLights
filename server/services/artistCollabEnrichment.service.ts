// Collaborations from MusicBrainz (database/artistCollabs.ts): MusicBrainz
// relates an act like "Macklemore & Ryan Lewis" to each of its people with a
// "collaboration" relation. When every one of them is an artist in the
// library, Norsona links them itself; otherwise the review asks.
//
// The relations come with the artist lookups Norsona already makes
// (metadata/index.ts asks for artist-rels). Collaboration names with a
// MusicBrainz id that leads tracks of its own are also checked once in the
// background, at MusicBrainz's pace (scheduleCollabBackfill).

import {
  clearEntityCaches,
  getSystemSetting,
  initDB,
  normalizeArtistIdentityKey,
  setSystemSetting,
  JOINED_CREDIT_KEY_PREFIX,
} from '../database';
import { linkCollabMembers, collabMemberNames } from '../database/artistCollabs';
import { mbGetArtist } from './metadata/providers/musicbrainz';
import { isShuttingDown } from '../shutdown';

export interface CollabRelationArtist { mbid: string | null; name: string }

const keyOf = (name: string) => normalizeArtistIdentityKey(name) || name.toLowerCase();

/**
 * The people a MusicBrainz artist's relations name as its collaborators
 * (the relation points backward, from each person to the act).
 */
export function collabRelationMembers(relations: unknown): CollabRelationArtist[] {
  if (!Array.isArray(relations)) return [];
  const members: CollabRelationArtist[] = [];
  for (const relation of relations) {
    const targetType = relation?.['target-type'] || relation?.target_type;
    if (targetType !== 'artist' || relation?.type !== 'collaboration' || relation?.direction !== 'backward') continue;
    const name = typeof relation.artist?.name === 'string' ? relation.artist.name.trim() : '';
    if (!name || members.some(member => keyOf(member.name) === keyOf(name))) continue;
    members.push({ mbid: typeof relation.artist?.id === 'string' ? relation.artist.id : null, name });
  }
  return members;
}

/**
 * Links an artist to the collaborators MusicBrainz names for it, when it is
 * one (two or more), every one is an artist in the library, and the owner
 * hasn't answered a review question about it. True when linked.
 */
export async function noteArtistCollaborations(artistId: string | null | undefined, relations: unknown): Promise<boolean> {
  if (!artistId) return false;
  const people = collabRelationMembers(relations);
  if (people.length < 2) return false;
  const db = await initDB();
  const collab = (await db.query(`
    SELECT a.id, a.name FROM artists a
    WHERE a.id = $1 AND a.merged_into IS NULL
      AND NOT EXISTS (SELECT 1 FROM artist_collab_members m WHERE m.collab_id = a.id AND m.source = 'review')
      AND NOT EXISTS (
        SELECT 1 FROM artist_duplicate_reviews r
        WHERE r.canonical_artist_id = a.id OR r.artist_ids ? a.id::text OR r.candidate_key = $2
      )
  `, [artistId, `${JOINED_CREDIT_KEY_PREFIX}${keyOf(await nameOf(artistId))}`])).rows[0];
  if (!collab) return false;

  const ids: string[] = [];
  for (const person of people) {
    const row = (await db.query(`
      SELECT COALESCE(a.merged_into, a.id) AS id FROM artists a
      WHERE (a.mbid = $1 OR lower(a.name) = lower($2) OR a.normalized_key = $3)
      ORDER BY (a.mbid = $1) DESC NULLS LAST, (a.merged_into IS NULL) DESC
      LIMIT 1
    `, [person.mbid, person.name, keyOf(person.name)])).rows[0];
    if (!row || String(row.id) === String(collab.id)) return false;
    ids.push(String(row.id));
  }
  // In the order the name gives them ("Macklemore & Ryan Lewis").
  const order = (collabMemberNames(collab.name) || []).map(keyOf);
  const ranked = people.map((person, i) => ({ id: ids[i], rank: order.indexOf(keyOf(person.name)) }))
    .sort((a, b) => (a.rank < 0 ? 99 : a.rank) - (b.rank < 0 ? 99 : b.rank));
  const linked = await linkCollabMembers(db, String(collab.id), ranked.map(r => r.id), 'musicbrainz');
  if (linked) clearEntityCaches();
  if (linked) console.log(`[Artists] "${collab.name}" is a collaboration of ${people.map(p => p.name).join(', ')} (MusicBrainz)`);
  return linked;
}

async function nameOf(artistId: string): Promise<string> {
  const db = await initDB();
  return String((await db.query('SELECT name FROM artists WHERE id = $1', [artistId])).rows[0]?.name || '');
}

// ─── One-time check of collaboration names ──────────────────────────────────

/** MusicBrainz ids already checked: each is asked once. */
const CHECKED_SETTING = 'musicBrainzCollabsChecked';
const PAUSE_MS = 1100;
let running = false;

async function musicBrainzEnabled(): Promise<boolean> {
  const value = await getSystemSetting('musicBrainzEnabled');
  return value === true || value === 'true';
}

/**
 * Artists named like a collaboration ("A & B", "A, B and C") that carry a
 * MusicBrainz id and lead tracks of their own, unlinked and unanswered: their
 * relations are read once each, then remembered.
 */
export function scheduleCollabBackfill(): void {
  if (process.env.NODE_ENV === 'test' || running) return;
  running = true;
  void (async () => {
    try {
      if (!(await musicBrainzEnabled())) return;
      const db = await initDB();
      const checkedRaw = await getSystemSetting(CHECKED_SETTING);
      const checked = new Set<string>(Array.isArray(checkedRaw) ? checkedRaw.map(String) : []);
      const rows = (await db.query(`
        SELECT a.id, a.mbid FROM artists a
        WHERE a.merged_into IS NULL AND a.mbid IS NOT NULL
          AND (a.name ~* '\\s(&|\\+|and|x|with)\\s' OR a.name LIKE '%,%')
          AND EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = a.id)
          AND NOT EXISTS (SELECT 1 FROM artist_collab_members m WHERE m.collab_id = a.id)
      `)).rows.filter((row: any) => !checked.has(String(row.mbid)));
      let linked = 0;
      for (const row of rows) {
        if (isShuttingDown() || !(await musicBrainzEnabled())) break;
        try {
          const artist = await mbGetArtist(String(row.mbid));
          if (artist && await noteArtistCollaborations(String(row.id), artist.relations)) linked += 1;
          checked.add(String(row.mbid));
          await setSystemSetting(CHECKED_SETTING, [...checked]);
        } catch (error) {
          // MusicBrainz busy or down: the rest wait for the next run.
          console.warn('[Artists] collaboration check paused:', error instanceof Error ? error.message : error);
          break;
        }
        await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
      }
      if (linked > 0) console.log(`[Artists] ${linked} collaboration(s) linked from MusicBrainz`);
    } catch (error) {
      console.warn('[Artists] collaboration check failed:', error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  })();
}
