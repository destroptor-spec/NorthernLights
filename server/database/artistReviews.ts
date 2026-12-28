// The artist review queue (Settings → Library entities): the questions about
// artist rows the scanner can't answer by rule, a preview of each answer on the
// artist pages involved, the answers, and undoing an answer for 30 days.
//
// Kinds: name variants and spellings of one MusicBrainz artist, and credit rows
// (getArtistDuplicateCandidates), plus joined credits that lead tracks of their
// own: one act or a collaboration (Grandmaster Flash & The Furious Five)? And
// comma lists stored as one name: one artist or several people ("Morten
// Hampenberg, Alexander Brown")? Their answers are stored in
// artist_duplicate_reviews like merges and dismissals, and
// splitJoinedArtistCredits() applies them after every scan.
//
// Credit rows, joined names and comma lists can also be a collaboration: an
// artist of its own credited to its people too (artistCollabs.ts). Joined
// names merged into one of their people before that answer existed are asked
// about once more (merged-collab): a collaboration, a credit of both artists
// (split, as a joined credit is), or keep the merge.

import type { Pool } from 'pg';
import {
  initDB,
  clearEntityCaches,
  normalizeArtistIdentityKey,
  getArtistDuplicateCandidates,
  getCreditedArtistNames,
  getJoinedCreditDecisions,
  getAlbumCoOwners,
  getTracksByArtist,
  getUncreditedTracksOnOwnedAlbums,
  getArtistAppearsOnTracks,
  mergeArtistDuplicateCandidate,
  dismissArtistDuplicateCandidate,
  purgeOrphanedEntities,
  runArtistCreditSplitInBackground,
  parseJoinedCreditSignature,
  getOrCreateArtist,
  JOINED_CREDIT_KEY_PREFIX,
  MERGED_COLLAB_KEY_PREFIX,
  type ArtistDuplicateCandidate,
  type JoinedCreditSignature,
} from './index';
import { listedPeople, splitJoinedCredit, splitPeopleCredit } from '../../shared/artistCredit';
import {
  ARTIST_REVIEW_UNDO_DAYS,
  type ArtistReviewArtist,
  type ArtistReviewDecision,
  type ArtistReviewEntry,
  type ArtistReviewKind,
  type ArtistReviewPreview,
} from '../../shared/artistReview';
import { applyCollab, applyNameChanges, previewArtistPages, restoreFileOwner, type NameChanges, type PreviewTrack } from '../utils/artistReviewPreview';
import { collabMemberNames, linkCollabMembers, unlinkCollab } from './artistCollabs';

export { MERGED_COLLAB_KEY_PREFIX };

interface MergedCollabSignature {
  subject: string;
  names: string[];
  /** The row it was merged into. */
  into: string;
}

const collabOutcome = (names: string[]) =>
  ({ id: 'collab', kind: 'collab' as const, label: `Collaboration of ${list(names)}` });

const keyOf = (name: string) => normalizeArtistIdentityKey(name) || name.toLowerCase();

const toArtist = (row: any): ArtistReviewArtist => ({
  id: String(row.id),
  name: String(row.name),
  mbid: row.mbid || null,
  imageUrl: row.image_url || null,
  trackCount: Number(row.track_count || 0),
  albumCount: Number(row.album_count || 0),
});

const list = (names: string[]) => names.length <= 1 ? names.join('')
  : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

// Names that lead tracks of their own and list artists the library credits on
// their own: joined names without a MusicBrainz id, and comma lists stored as
// one name, with or without one (the files give "Morten Hampenberg, Alexander
// Brown" the duo's id). A comma list without an id is asked about even when
// the library doesn't know its people yet ("Old Dominion, Hernan Zumaeta"):
// the names with a comma that are one artist (Tyler, the Creator; Earth, Wind
// & Fire) carry an id. Until answered they stay whole (wholeActNames).
async function getJoinedCreditEntries(db: Pool): Promise<ArtistReviewEntry[]> {
  const credited = await getCreditedArtistNames(db);
  const creditedKeys = new Set(credited.map(keyOf));
  const decisions = await getJoinedCreditDecisions(db);
  const rows = (await db.query(`
    SELECT a.id, a.name, a.mbid, a.image_url,
           COUNT(t.id)::int AS track_count, COUNT(DISTINCT t.album_id)::int AS album_count
    FROM artists a JOIN tracks t ON t.artist_id = a.id
    WHERE a.merged_into IS NULL
      AND ((a.mbid IS NULL AND a.name ~* '\\s(&|\\+|and)\\s') OR a.name LIKE '%,%')
      AND NOT EXISTS (SELECT 1 FROM artists r WHERE r.merged_into = a.id)
      AND NOT EXISTS (SELECT 1 FROM artist_collab_members m WHERE m.collab_id = a.id)
    GROUP BY a.id
  `)).rows;

  const proposals = rows.flatMap((row: any): Array<{ row: any; names: string[]; kind: ArtistReviewKind }> => {
    const key = keyOf(row.name);
    if (decisions.has(key)) return [];
    const isKnown = (half: string) => keyOf(half) !== key && creditedKeys.has(keyOf(half));
    const joined = row.mbid ? null : splitJoinedCredit(row.name, isKnown);
    if (joined) return [{ row, names: joined, kind: 'joined-credit' }];
    const people = splitPeopleCredit(row.name, isKnown) || (row.mbid ? null : listedPeople(row.name));
    return people ? [{ row, names: people, kind: 'people-credit' }] : [];
  });
  if (proposals.length === 0) return [];

  const halfRows = (await db.query(`
    SELECT a.id, a.name, a.mbid, a.image_url, a.normalized_key,
           COUNT(t.id)::int AS track_count, COUNT(DISTINCT t.album_id)::int AS album_count
    FROM artists a LEFT JOIN tracks t ON t.artist_id = a.id
    WHERE a.merged_into IS NULL AND a.normalized_key = ANY($1::text[])
    GROUP BY a.id
    ORDER BY COUNT(t.id) DESC
  `, [[...new Set(proposals.flatMap(p => p.names.map(keyOf)))]])).rows;
  const halfByKey = new Map<string, any>();
  for (const row of halfRows) if (!halfByKey.has(row.normalized_key)) halfByKey.set(row.normalized_key, row);

  return proposals.map(({ row, names, kind }) => {
    const signature: JoinedCreditSignature = { subject: row.name, names };
    return {
      key: `${JOINED_CREDIT_KEY_PREFIX}${keyOf(row.name)}`,
      signature: JSON.stringify(signature),
      kind,
      subject: row.name,
      artists: [toArtist(row), ...names.map(name => halfByKey.get(keyOf(name))).filter(Boolean).map(toArtist)],
      splitInto: names,
      collabMembers: names,
      totalTracks: Number(row.track_count || 0),
      outcomes: [
        { id: 'keep-together', kind: 'keep-together' as const, label: kind === 'people-credit' ? 'Keep as one artist' : 'Keep together' },
        collabOutcome(names),
        { id: 'split', kind: 'split' as const, label: `Split into ${list(names)}` },
      ],
    };
  });
}

function duplicateKind(candidate: ArtistDuplicateCandidate): ArtistReviewKind {
  if (candidate.candidateKey.startsWith('artist-amp-compound:')) return 'compound-credit';
  if (candidate.candidateKey.startsWith('artist-mbid:')) return 'same-musicbrainz';
  return 'same-identity';
}

function duplicateEntry(candidate: ArtistDuplicateCandidate): ArtistReviewEntry {
  const kind = duplicateKind(candidate);
  const artists = candidate.artists.map(artist => ({
    id: artist.id,
    name: artist.name,
    mbid: artist.mbid,
    imageUrl: artist.imageUrl || null,
    trackCount: artist.trackCount,
    albumCount: artist.albumCount,
  }));
  // A credit row is listed after the artist it would fold into.
  const subject = (kind === 'compound-credit' ? artists[1] : artists[0])?.name || candidate.normalizedKey;
  const members = kind === 'compound-credit' ? collabMemberNames(subject) : null;
  return {
    key: candidate.candidateKey,
    signature: candidate.signature,
    kind,
    subject,
    artists,
    ...(members ? { collabMembers: members } : {}),
    totalTracks: candidate.totalTracks,
    outcomes: [
      ...artists.map(artist => ({ id: `merge:${artist.id}`, kind: 'merge' as const, label: `Keep "${artist.name}"` })),
      ...(members ? [collabOutcome(members)] : []),
      { id: 'keep-apart', kind: 'keep-apart' as const, label: 'Keep apart' },
    ],
  };
}

// Joined names merged into one of their people ("Macklemore & Ryan Lewis"
// into Macklemore) before "collaboration" was an answer: asked once more.
// Merges answered in the review since then were a choice among the answers,
// so they aren't asked again; nor is a merge into a different spelling
// ("Simon and Garfunkel" into "Simon & Garfunkel"). Tracks still credit the
// name as the files spell it, so they count what it would get back.
async function getMergedCollabEntries(db: Pool): Promise<ArtistReviewEntry[]> {
  // The tracks crediting each name are counted in one pass over the tracks: a
  // count per name read them all again for every merged name (4 s on 36k).
  const rows = (await db.query(`
    WITH merged AS MATERIALIZED (
      SELECT d.id, d.name, d.mbid, d.image_url,
             c.id AS into_id, c.name AS into_name, c.mbid AS into_mbid, c.image_url AS into_image_url
      FROM artists d JOIN artists c ON c.id = d.merged_into AND c.merged_into IS NULL
      WHERE (d.name ~* '\\s(&|\\+|and)\\s' OR d.name LIKE '%,%')
        AND NOT EXISTS (SELECT 1 FROM artist_duplicate_reviews r WHERE r.candidate_key = $1 || d.id::text)
        AND NOT EXISTS (
          SELECT 1 FROM artist_duplicate_reviews r
          WHERE r.decision = 'merged' AND r.artist_ids ? d.id::text
            AND r.created_at >= COALESCE((SELECT applied_at FROM schema_migrations WHERE id = 7), NOW())
        )
    ), credited AS (
      SELECT n.name, COUNT(*)::int AS tracks
      FROM tracks t
      CROSS JOIN LATERAL (
        SELECT lower(btrim(t.artist)) AS name
        UNION
        SELECT lower(credit) FROM jsonb_array_elements_text(
          CASE WHEN btrim(t.artists) LIKE '[%' THEN t.artists::jsonb ELSE '[]'::jsonb END
        ) AS credit
      ) n
      WHERE n.name IN (SELECT lower(name) FROM merged)
      GROUP BY n.name
    )
    SELECT m.*, COALESCE(cr.tracks, 0) AS track_count,
           (SELECT COUNT(*)::int FROM tracks t WHERE t.artist_id = m.into_id) AS into_track_count
    FROM merged m LEFT JOIN credited cr ON cr.name = lower(m.name)
  `, [MERGED_COLLAB_KEY_PREFIX])).rows;

  const asked = rows.flatMap((row: any) => {
    const names = collabMemberNames(row.name);
    if (!names || names.length < 2 || !names.some(name => keyOf(name) === keyOf(row.into_name))) return [];
    if (Number(row.track_count) === 0) return [];
    return [{ row, names }];
  });
  if (asked.length === 0) return [];

  // Its other people already in the library ("Dua Lipa"), for the cards and the preview.
  const otherKeys = [...new Set(asked.flatMap(({ row, names }) => names.map(keyOf).filter(key => key !== keyOf(row.into_name))))];
  const others = new Map<string, any>();
  for (const other of (await db.query(`
    SELECT a.id, a.name, a.mbid, a.image_url, a.normalized_key,
           COUNT(t.id)::int AS track_count, COUNT(DISTINCT t.album_id)::int AS album_count
    FROM artists a LEFT JOIN tracks t ON t.artist_id = a.id
    WHERE a.merged_into IS NULL AND a.normalized_key = ANY($1::text[])
    GROUP BY a.id
    ORDER BY COUNT(t.id) DESC
  `, [otherKeys])).rows) {
    if (!others.has(other.normalized_key)) others.set(other.normalized_key, other);
  }

  return asked.map(({ row, names }): ArtistReviewEntry => {
    const signature: MergedCollabSignature = { subject: row.name, names, into: String(row.into_id) };
    return {
      key: `${MERGED_COLLAB_KEY_PREFIX}${row.id}`,
      signature: JSON.stringify(signature),
      kind: 'merged-collab',
      subject: String(row.name),
      // The merged name and the artist it went into first; keep-merged records those two.
      artists: [
        toArtist({ id: row.id, name: row.name, mbid: row.mbid, image_url: row.image_url, track_count: row.track_count, album_count: 0 }),
        toArtist({ id: row.into_id, name: row.into_name, mbid: row.into_mbid, image_url: row.into_image_url, track_count: row.into_track_count, album_count: 0 }),
        ...names.filter(name => keyOf(name) !== keyOf(row.into_name)).map(name => others.get(keyOf(name))).filter(Boolean).map(toArtist),
      ],
      collabMembers: names,
      splitInto: names,
      totalTracks: Number(row.track_count),
      outcomes: [
        collabOutcome(names),
        { id: 'split', kind: 'split', label: `Split into ${list(names)}` },
        { id: 'keep-merged', kind: 'keep-merged', label: `Keep it merged into "${row.into_name}"` },
      ],
    };
  });
}

export async function getArtistReviewEntries(): Promise<ArtistReviewEntry[]> {
  const db = await initDB();
  const [duplicates, joined, merged] = await Promise.all([
    getArtistDuplicateCandidates(), getJoinedCreditEntries(db), getMergedCollabEntries(db),
  ]);
  // A joined credit or comma list is asked about once, as that: not also as a
  // credit row, or as a spelling of the artist whose MusicBrainz id it carries.
  const joinedIds = new Set(joined.map(entry => entry.artists[0].id));
  const others = duplicates
    .filter(candidate => duplicateKind(candidate) === 'same-identity' || !candidate.artists.some(a => joinedIds.has(a.id)))
    .map(duplicateEntry);
  return [...joined, ...merged, ...others].sort((a, b) => b.totalTracks - a.totalTracks || a.subject.localeCompare(b.subject));
}

function nameChangesFor(entry: ArtistReviewEntry, outcomeId: string): NameChanges {
  if (outcomeId === 'split' && entry.splitInto) return new Map([[keyOf(entry.subject), entry.splitInto]]);
  if (outcomeId.startsWith('merge:')) {
    const canonical = entry.artists.find(artist => `merge:${artist.id}` === outcomeId);
    if (!canonical) return new Map();
    return new Map(entry.artists.filter(a => a.id !== canonical.id).map(a => [keyOf(a.name), [canonical.name]]));
  }
  return new Map();
}

// Each outcome's artist pages, from the tracks on the involved pages today.
export async function getArtistReviewPreview(key: string): Promise<ArtistReviewPreview | null> {
  const entry = (await getArtistReviewEntries()).find(candidate => candidate.key === key);
  if (!entry) return null;
  const db = await initDB();

  const lists = await Promise.all(entry.artists.flatMap(artist => [
    getTracksByArtist(artist.id),
    getUncreditedTracksOnOwnedAlbums(artist.id, artist.name),
    getArtistAppearsOnTracks(artist.id, artist.name),
  ]));
  const tracks = [...new Map(lists.flat().map((track: any) => [track.id, track])).values()];

  const ownerIds = [...new Set(tracks.map((t: any) => t.artistId).filter(Boolean))];
  const ownerNames = new Map<string, string>((await db.query(
    'SELECT id, name FROM artists WHERE id = ANY($1::uuid[])', [ownerIds],
  )).rows.map((row: any) => [String(row.id), String(row.name)]));
  const albumIds = [...new Set(tracks.map((t: any) => t.albumId).filter(Boolean))];
  const albumCredits = new Map<string, string>((await db.query(
    'SELECT id, artist_name FROM albums WHERE id = ANY($1::uuid[])', [albumIds],
  )).rows.map((row: any) => [String(row.id), String(row.artist_name || '')]));
  const coOwners = await getAlbumCoOwners(db, [...new Set(albumCredits.values())].filter(Boolean));

  const before: PreviewTrack[] = tracks.map((t: any) => {
    const artists: string[] = Array.isArray(t.artists) ? t.artists : [];
    const owner = ownerNames.get(t.artistId) || artists[0] || t.artist || '';
    const credit = albumCredits.get(t.albumId) || t.albumArtist || owner;
    return {
      id: t.id,
      albumId: t.albumId || null,
      albumTitle: t.album || '',
      year: t.year ?? null,
      isCompilation: !!t.isCompilation || /compilation/i.test(t.releaseType || ''),
      owner,
      credited: artists.filter(name => keyOf(name) !== keyOf(owner)),
      albumOwners: coOwners.get(credit.toLowerCase()) || [credit],
      fileOwner: artists[0] || t.artist || '',
      fileAlbumOwner: t.albumArtist || '',
    };
  });

  const pages = entry.artists.map(artist => ({ name: artist.name, artistId: artist.id, imageUrl: artist.imageUrl }));
  const known = new Set(pages.map(page => keyOf(page.name)));
  // A collaboration's people without a page yet get one: it shows its releases.
  const memberPages = (entry.collabMembers || [])
    .filter(name => !known.has(keyOf(name)))
    .map(name => ({ name, artistId: null, imageUrl: null }));
  // A merged name's tracks belong to it again before a collaboration or a split.
  const unmerged = (outcomeId: string) => (entry.kind === 'merged-collab' && outcomeId !== 'keep-merged'
    ? restoreFileOwner(before, entry.subject, keyOf)
    : before);
  const after = (outcomeId: string) => {
    if (outcomeId === 'collab' && entry.collabMembers) return applyCollab(unmerged(outcomeId), entry.subject, entry.collabMembers, keyOf);
    return applyNameChanges(unmerged(outcomeId), nameChangesFor(entry, outcomeId), keyOf);
  };
  const pagesFor = (outcomeId: string) => (outcomeId === 'collab' || (outcomeId === 'split' && entry.kind === 'merged-collab')
    ? [...pages, ...memberPages]
    : pages);
  return {
    key,
    outcomes: entry.outcomes.map(outcome => ({
      id: outcome.id,
      pages: previewArtistPages(pagesFor(outcome.id), before, after(outcome.id), keyOf),
    })),
  };
}

export async function decideArtistReview(opts: {
  key: string;
  signature: string;
  outcomeId: string;
  userId?: string | null;
}): Promise<{ decisionId: string; trackIdsToReread: string[] }> {
  const entry = (await getArtistReviewEntries()).find(candidate => candidate.key === opts.key);
  if (!entry || entry.signature !== opts.signature) throw new Error('This entry has changed since it was loaded');
  if (!entry.outcomes.some(outcome => outcome.id === opts.outcomeId)) throw new Error('Unknown outcome');
  const db = await initDB();
  let trackIdsToReread: string[] = [];

  if (opts.outcomeId === 'collab') {
    trackIdsToReread = await decideCollab(db, entry, opts.userId || null);
  } else if (opts.outcomeId === 'keep-merged') {
    await db.query(`
      INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, artist_ids, decided_by)
      VALUES ($1, $2, 'dismissed', $3::jsonb, $4)
    `, [entry.key, entry.signature, JSON.stringify(entry.artists.slice(0, 2).map(a => a.id)), opts.userId || null]);
  } else if (entry.kind === 'merged-collab' && opts.outcomeId === 'split') {
    // Both artists credited on every track: the split pass below splits the
    // name as it splits a joined credit (getJoinedCreditDecisions reads this
    // answer), the first person taking the tracks. The merged row only redirects.
    await db.query(`
      INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, artist_ids, decided_by)
      VALUES ($1, $2, 'split', $3::jsonb, $4)
    `, [entry.key, entry.signature, JSON.stringify([entry.artists[0].id]), opts.userId || null]);
  } else if (entry.kind === 'joined-credit' || entry.kind === 'people-credit') {
    await db.query('DELETE FROM artist_duplicate_reviews WHERE candidate_key = $1', [entry.key]);
    await db.query(`
      INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, artist_ids, decided_by)
      VALUES ($1, $2, $3, $4::jsonb, $5)
    `, [entry.key, entry.signature, opts.outcomeId === 'split' ? 'split' : 'kept', JSON.stringify([entry.artists[0].id]), opts.userId || null]);
  } else if (opts.outcomeId === 'keep-apart') {
    await dismissArtistDuplicateCandidate({
      candidateKey: entry.key, signature: entry.signature, artistIds: entry.artists.map(a => a.id), userId: opts.userId,
    });
  } else {
    const canonicalArtistId = opts.outcomeId.slice('merge:'.length);
    await mergeArtistDuplicateCandidate({
      candidateKey: entry.key,
      signature: entry.signature,
      canonicalArtistId,
      duplicateArtistIds: entry.artists.map(a => a.id).filter(id => id !== canonicalArtistId),
      userId: opts.userId,
    });
    await purgeOrphanedEntities();
  }
  await runArtistCreditSplitInBackground();
  const decision = await db.query(
    'SELECT id FROM artist_duplicate_reviews WHERE candidate_key = $1 ORDER BY created_at DESC LIMIT 1', [entry.key],
  );
  return { decisionId: String(decision.rows[0].id), trackIdsToReread };
}

// The tracks whose files credit this name, as performer or album artist.
async function tracksCreditedTo(db: Pool, name: string): Promise<string[]> {
  return (await db.query(`
    SELECT id FROM tracks
    WHERE strpos(lower(artist), lower($1)) > 0 OR strpos(lower(COALESCE(album_artist, '')), lower($1)) > 0
       OR artists ILIKE '%' || to_json($1::text)::text || '%'
  `, [name])).rows.map((r: any) => String(r.id));
}

// "Collaboration of A and B": the credit stays an artist of its own and is
// linked to its people, creating a page for one the library has only inside
// the credit ("Ryan Lewis"). A merged-away credit is its own artist again;
// its tracks' files are re-read (returned) so they find it.
async function decideCollab(db: Pool, entry: ArtistReviewEntry, userId: string | null): Promise<string[]> {
  const names = entry.collabMembers || [];
  const collab = entry.artists.find(artist => keyOf(artist.name) === keyOf(entry.subject));
  if (!collab || names.length < 2) throw new Error('This question has no collaboration to choose');
  let reread: string[] = [];
  if (entry.kind === 'merged-collab') {
    const { into } = JSON.parse(entry.signature) as MergedCollabSignature;
    await db.query('UPDATE artists SET merged_into = NULL WHERE id = $1 AND merged_into = $2', [collab.id, into]);
    clearEntityCaches();
    reread = await tracksCreditedTo(db, entry.subject);
  }
  const memberIds: string[] = [];
  for (const name of names) {
    const known = entry.artists.find(artist => artist.id !== collab.id && keyOf(artist.name) === keyOf(name));
    memberIds.push(known ? known.id : await getOrCreateArtist(name));
  }
  if (!(await linkCollabMembers(db, collab.id, memberIds, 'review'))) throw new Error('A collaboration needs two people');
  if (entry.kind === 'joined-credit' || entry.kind === 'people-credit') {
    await db.query('DELETE FROM artist_duplicate_reviews WHERE candidate_key = $1', [entry.key]);
  }
  await db.query(`
    INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, canonical_artist_id, artist_ids, decided_by)
    VALUES ($1, $2, 'collab', $3, $4::jsonb, $5)
  `, [entry.key, entry.signature, collab.id, JSON.stringify([collab.id, ...memberIds.filter(id => id !== collab.id)]), userId]);
  clearEntityCaches();
  return reread;
}

const undoableUntil = (decidedAt: Date) => new Date(decidedAt.getTime() + ARTIST_REVIEW_UNDO_DAYS * 86_400_000);

export async function getRecentArtistReviewDecisions(): Promise<ArtistReviewDecision[]> {
  const db = await initDB();
  const rows = (await db.query(`
    SELECT id, candidate_key, decision, signature, canonical_artist_id, artist_ids, created_at
    FROM artist_duplicate_reviews
    WHERE created_at > NOW() - make_interval(days => $1)
    ORDER BY created_at DESC
  `, [ARTIST_REVIEW_UNDO_DAYS])).rows;
  const ids = [...new Set(rows.flatMap((row: any) => [row.canonical_artist_id, ...(row.artist_ids || [])]).filter(Boolean))];
  const names = new Map<string, string>((await db.query(
    'SELECT id, name FROM artists WHERE id = ANY($1::uuid[])', [ids],
  )).rows.map((row: any) => [String(row.id), String(row.name)]));

  return rows.map((row: any) => {
    const joined = String(row.candidate_key).startsWith(JOINED_CREDIT_KEY_PREFIX)
      || (String(row.candidate_key).startsWith(MERGED_COLLAB_KEY_PREFIX) && row.decision === 'split');
    const signature = joined ? parseJoinedCreditSignature(row.signature) : null;
    const artistIds: string[] = (row.artist_ids || []).map(String);
    const ordered = row.canonical_artist_id
      ? [String(row.canonical_artist_id), ...artistIds.filter(id => id !== String(row.canonical_artist_id))]
      : artistIds;
    const decidedAt = new Date(row.created_at);
    // Keeping an earlier merge reads as that merge: "Merged A & B into A".
    const keptMerge = String(row.candidate_key).startsWith(MERGED_COLLAB_KEY_PREFIX) && row.decision === 'dismissed';
    if (keptMerge) ordered.reverse();
    return {
      id: String(row.id),
      key: String(row.candidate_key),
      decision: keptMerge ? 'merged' : row.decision,
      names: signature ? [signature.subject, ...signature.names] : ordered.map(id => names.get(id) || '').filter(Boolean),
      decidedAt: decidedAt.toISOString(),
      undoableUntil: undoableUntil(decidedAt).toISOString(),
    };
  });
}

// Takes a decision back. Keeping apart or together only drops the answer, so
// the entry is asked again. A merge or a split also changed which artist the
// tracks belong to; the caller re-reads the files of the returned tracks so the
// files decide again, without the answer.
export async function undoArtistReviewDecision(decisionId: string): Promise<{ trackIdsToReread: string[] }> {
  const db = await initDB();
  const row = (await db.query('SELECT * FROM artist_duplicate_reviews WHERE id = $1', [decisionId])).rows[0];
  if (!row) throw new Error('Decision not found');
  if (undoableUntil(new Date(row.created_at)) < new Date()) {
    throw new Error(`Decisions can be undone for ${ARTIST_REVIEW_UNDO_DAYS} days`);
  }

  let trackIdsToReread: string[] = [];
  if (row.decision === 'collab' && row.canonical_artist_id) {
    // Unlinked; a credit that was merged away before is merged back, and its
    // tracks' files re-read so they follow it. People created only for the
    // collaboration go with the next purge.
    const collabId = String(row.canonical_artist_id);
    await unlinkCollab(db, collabId);
    if (String(row.candidate_key).startsWith(MERGED_COLLAB_KEY_PREFIX)) {
      const { into, subject } = JSON.parse(row.signature) as MergedCollabSignature;
      await db.query('UPDATE artists SET merged_into = $2 WHERE id = $1 AND merged_into IS NULL', [collabId, into]);
      await db.query('UPDATE tracks SET artist_id = $2 WHERE artist_id = $1', [collabId, into]);
      trackIdsToReread = await tracksCreditedTo(db, subject);
    }
    clearEntityCaches();
    await purgeOrphanedEntities();
  } else if (row.decision === 'split') {
    const { subject } = parseJoinedCreditSignature(row.signature);
    trackIdsToReread = (await db.query(`
      SELECT id FROM tracks
      WHERE strpos(lower(artist), lower($1)) > 0 OR strpos(lower(COALESCE(album_artist, '')), lower($1)) > 0
    `, [subject])).rows.map((r: any) => String(r.id));
  } else if (row.decision === 'merged' && row.canonical_artist_id) {
    const canonicalId = String(row.canonical_artist_id);
    const folded = (row.artist_ids || []).map(String).filter((id: string) => id !== canonicalId);
    const unmerged = (await db.query(
      'UPDATE artists SET merged_into = NULL WHERE id = ANY($1::uuid[]) AND merged_into = $2 RETURNING name',
      [folded, canonicalId],
    )).rows.map((r: any) => String(r.name));
    trackIdsToReread = (await db.query(`
      SELECT t.id FROM tracks t
      LEFT JOIN albums al ON al.id = t.album_id
      WHERE t.artist_id = $1
         OR lower(al.artist_name) = (SELECT lower(name) FROM artists WHERE id = $1)
         OR t.artists ILIKE ANY($2::text[])
    `, [canonicalId, unmerged.map(name => `%${JSON.stringify(name)}%`)])).rows.map((r: any) => String(r.id));
    clearEntityCaches();
  }
  await db.query('DELETE FROM artist_duplicate_reviews WHERE id = $1', [decisionId]);
  return { trackIdsToReread };
}
