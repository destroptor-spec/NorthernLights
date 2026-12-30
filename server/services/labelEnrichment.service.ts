import type { Pool } from 'pg';
import {
  initDB, getSystemSetting, getLabelIdentity, getLabelReleaseMbids, getLabelSpellings, getReleaseLabelIdentities,
  findLabelByMbid, countLabelReleases, listLabelsAwaitingMbid, setLabelMbid, setLabelMbSuggestion, saveLabelInfo, saveLabelLogo,
  getLabelRelationTargets, findLibraryArtistsNamed, getLabelArtistRelations,
  type ArtistLabelKind, type ArtistLabelSource, type LabelIdentity, type LabelDescription, type StoredLabelLogo, type LabelRelationTarget,
} from '../database';
import { labelMatchKey } from '../../shared/labelCredits';
import type { MetadataProviderPriority } from '../../shared/metadataProviders';
import { getMetadataProviderPriority } from './metadata/providerPriority';
import {
  isMbid, mbGetLabel, mbReleaseLabels, mbSearchLabels, type MbLabel, type MbLabelHit, type MbLabelRef,
} from './metadata/providers/musicbrainzLabels';
import { wikidataLabelFacts, wikipediaSummary, commonsFilePathUrl, type WikidataLabelFacts } from './metadata/providers/wikimedia';
import { fanartLabel, rankedFanartLabelLogos } from './metadata/providers/fanarttv';
import { lastFmArtistInfo } from './metadata/providers/lastfm';
import { lastFmProKey } from './lastfmPlan.service';
import { readLogo } from './labelLogo';
import { syncLabelCredits } from './labelCatalogue.service';

/**
 * A record label's identity and what the providers say about it
 * (docs/record-labels.md, sections 1 and 2).
 *
 * - The MusicBrainz id comes from one owned release that names the label,
 *   else from a search with exactly one exact hit; labels on two or more
 *   releases are looked up slowly in the background, the rest when their
 *   page opens. Two labels with one id are one label: the smaller is merged
 *   into the larger through a 'musicbrainz' name decision.
 * - Facts, relations, links, description and logo are read when the page
 *   opens and kept 90 days, from the providers on the admin's Label info and
 *   Label logo lists.
 *
 * Nothing here changes which releases belong to a label: the files decide.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 90;
const log = (message: string) => console.log(`[Labels] ${message}`);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const stale = (at: Date | null, now = Date.now()) => !at || now - new Date(at).getTime() > KEEP_DAYS * DAY_MS;

async function musicBrainzEnabled(): Promise<boolean> {
  const value = await getSystemSetting('musicBrainzEnabled');
  return value === true || value === 'true';
}

// ─── Identity ───────────────────────────────────────────────────────────────

/** The id of the release's label-info entry that is this label (same match key); null when none, or more than one. */
export function pickReleaseLabel(matchKey: string, refs: readonly MbLabelRef[]): string | null {
  const ids = new Set(refs.filter(ref => labelMatchKey(ref.name) === matchKey).map(ref => ref.mbid));
  return ids.size === 1 ? [...ids][0] : null;
}

/** The one search hit whose name or an alias has the label's match key; null for none or several. */
export function pickSearchHit(matchKey: string, hits: readonly MbLabelHit[]): string | null {
  const ids = new Set(hits
    .filter(hit => labelMatchKey(hit.name) === matchKey || hit.aliases.some(alias => labelMatchKey(alias) === matchKey))
    .map(hit => hit.mbid));
  return ids.size === 1 ? [...ids][0] : null;
}

/**
 * The release's one label in the files and its one label on MusicBrainz when
 * their names differ and nothing matched: a question for review, not an id.
 */
export function suggestedReleaseLabel(
  labels: ReadonlyArray<{ id: string; matchKey: string; mbid: string | null }>,
  refs: readonly MbLabelRef[],
): { labelId: string; ref: MbLabelRef } | null {
  const ids = new Set(refs.map(ref => ref.mbid));
  if (labels.length !== 1 || ids.size !== 1) return null;
  const [label] = labels;
  const ref = refs[0];
  if (label.mbid || labelMatchKey(ref.name) === label.matchKey) return null;
  return { labelId: label.id, ref };
}

/**
 * Folds one label into another that has the same MusicBrainz id: a name
 * decision sends its spellings to the other, and its tracks' credits are
 * rebuilt. A review's call on the name stands. False when nothing changed.
 */
export async function mergeLabelInto(db: Pool, fromId: string, intoId: string): Promise<boolean> {
  if (fromId === intoId) return false;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const from = (await client.query<{ match_key: string }>('SELECT match_key FROM labels WHERE id = $1::uuid FOR UPDATE', [fromId])).rows[0];
    const into = (await client.query('SELECT 1 FROM labels WHERE id = $1::uuid FOR KEY SHARE', [intoId])).rows[0];
    const reviewed = from && (await client.query(
      `SELECT 1 FROM label_name_decisions WHERE match_key = $1 AND source = 'review'`, [from.match_key])).rowCount;
    if (!from || !into || reviewed) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(`
      INSERT INTO label_name_decisions (match_key, outcome, label_id, source) VALUES ($1, 'label', $2::uuid, 'musicbrainz')
      ON CONFLICT (match_key) DO UPDATE SET outcome = 'label', label_id = EXCLUDED.label_id, source = 'musicbrainz', decided_at = NOW()`,
      [from.match_key, intoId]);
    // Names merged into this label earlier follow it.
    await client.query(`UPDATE label_name_decisions SET label_id = $2::uuid WHERE label_id = $1::uuid AND source = 'musicbrainz'`, [fromId, intoId]);
    // Its tracks are rebuilt by the sync, which applies the decision.
    await client.query(`
      UPDATE tracks SET label_credits_version = NULL
      WHERE id IN (SELECT track_id FROM track_label_credits WHERE label_id = $1::uuid)`, [fromId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await syncLabelCredits(db);
  return true;
}

export interface MbidResult {
  mbid: string | null;
  /** The label that carries the id now: another one when this one was merged into it. */
  labelId: string;
}

/** Keeps the id found for a label, and merges it with a label that already has that id. */
async function assignMbid(labelId: string, mbid: string, source: 'release' | 'search'): Promise<MbidResult> {
  await setLabelMbid(labelId, mbid, source);
  const other = await findLabelByMbid(mbid, labelId);
  if (!other) return { mbid, labelId };
  const mine = await countLabelReleases(labelId);
  // Into the one review named, else the one with more releases (the older on a tie).
  const keepOther = other.mbidSource === 'review' || other.releases >= mine;
  const [from, into] = keepOther ? [labelId, other.id] : [other.id, labelId];
  const merged = await mergeLabelInto(await initDB(), from, into);
  if (merged) log(`Merged a label into another with the same MusicBrainz id (${mbid})`);
  return { mbid, labelId: merged ? into : labelId };
}

/**
 * Fills the MusicBrainz ids of the labels a release names, from that
 * release's label-info (one lookup serves a co-release's every label). The
 * album page's recording-places lookup passes its answer here too.
 */
export async function noteReleaseLabels(releaseMbid: string, refs: readonly MbLabelRef[]): Promise<Map<string, MbidResult>> {
  const results = new Map<string, MbidResult>();
  if (!refs.length) return results;
  const labels = await getReleaseLabelIdentities(releaseMbid);
  for (const label of labels) {
    if (label.mbid) continue;
    const mbid = pickReleaseLabel(label.matchKey, refs);
    if (mbid) results.set(label.id, await assignMbid(label.id, mbid, 'release'));
  }
  // One label in the files, one on MusicBrainz, under other names ("Atlantic
  // Records UK" / Atlantic): perhaps one label. Review asks; nothing changes here.
  const other = suggestedReleaseLabel(labels, refs);
  if (other && !results.has(other.labelId)) {
    await setLabelMbSuggestion(other.labelId, { mbid: other.ref.mbid, name: other.ref.name, releaseMbid });
  }
  return results;
}

/**
 * Looks a label's MusicBrainz id up: one owned release, then a search. A
 * label with no id is stamped and asked again after 90 days. Throws when
 * MusicBrainz fails (nothing is stamped then).
 */
export async function resolveLabelMbid(labelId: string): Promise<MbidResult | null> {
  const label = await getLabelIdentity(labelId);
  if (!label) return null;
  if (label.mbid) return { mbid: label.mbid, labelId };
  for (const release of await getLabelReleaseMbids(labelId, 1)) {
    const found = (await noteReleaseLabels(release, await mbReleaseLabels(release))).get(labelId);
    if (found) return found;
  }
  const mbid = pickSearchHit(label.matchKey, await mbSearchLabels(label.name));
  if (mbid) return assignMbid(labelId, mbid, 'search');
  await setLabelMbid(labelId, null, null);
  return { mbid: null, labelId };
}

// ─── The background lookup ──────────────────────────────────────────────────

const BACKFILL_MIN_RELEASES = 2;
const BACKFILL_PAUSE_MS = 1000;
const BACKFILL_COOLDOWN_MS = 15 * 60 * 1000;
/** MusicBrainz sheds some requests when busy: a label whose lookup fails waits for the next run; this many in a row stop it. */
const BACKFILL_FAILURES_IN_A_ROW = 3;
let backfillRunning = false;
let backfillCooldownUntil = 0;

/** Labels on two or more releases, most releases first, one at a time, until none is left; after a MusicBrainz failure it waits 15 minutes. */
export async function runLabelIdentityBackfill(): Promise<{ found: number; missing: number; failed: number }> {
  let found = 0;
  let missing = 0;
  const failed: string[] = [];
  let failuresInARow = 0;
  for (;;) {
    const ids = await listLabelsAwaitingMbid(BACKFILL_MIN_RELEASES, KEEP_DAYS, 25, failed);
    if (!ids.length) break;
    for (const id of ids) {
      try {
        const result = await resolveLabelMbid(id);
        failuresInARow = 0;
        if (result?.mbid) found += 1; else missing += 1;
      } catch (error) {
        failed.push(id);
        failuresInARow += 1;
        if (failuresInARow >= BACKFILL_FAILURES_IN_A_ROW) throw error;
      }
      await sleep(BACKFILL_PAUSE_MS);
    }
  }
  return { found, missing, failed: failed.length };
}

/** Starts the background lookup unless it runs, is cooling down, or MusicBrainz is off. After each label sync. */
export function scheduleLabelIdentityBackfill(): void {
  if (process.env.NODE_ENV === 'test' || backfillRunning || Date.now() < backfillCooldownUntil) return;
  backfillRunning = true;
  void (async () => {
    try {
      if (!(await musicBrainzEnabled())) return;
      const { found, missing, failed } = await runLabelIdentityBackfill();
      if (found || missing || failed) log(`MusicBrainz ids: ${found} found, ${missing} not on MusicBrainz${failed ? `, ${failed} to ask again` : ''}`);
      // Labels MusicBrainz didn't answer for are asked again after the cooldown.
      if (failed) backfillCooldownUntil = Date.now() + BACKFILL_COOLDOWN_MS;
    } catch (error) {
      backfillCooldownUntil = Date.now() + BACKFILL_COOLDOWN_MS;
      console.warn('[Labels] MusicBrainz id lookup paused:', error instanceof Error ? error.message : error);
    } finally {
      backfillRunning = false;
      // After a pause, carry on without waiting for the next scan.
      if (Date.now() < backfillCooldownUntil) setTimeout(scheduleLabelIdentityBackfill, BACKFILL_COOLDOWN_MS + 1000).unref();
    }
  })();
}

// ─── Facts, description and logo ───────────────────────────────────────────

/** Link types worth showing on a label's page; shops and databases stay off. */
const SHOWN_LINK_TYPES = new Set([
  'official site', 'official homepage', 'bandcamp', 'soundcloud', 'youtube', 'video channel', 'social network',
  'streaming', 'discogs', 'wikipedia', 'blog',
]);

/** Last.fm's bio as plain text: tags gone, the common entities decoded once (`&amp;` last, so `&amp;lt;` stays `&lt;`). */
export function plainText(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
}

/** The first sentence of a Last.fm bio defines its subject as a label: "Liquicity is a Dutch … record label". */
export function lastFmBioDescribesLabel(subject: string, bio: string): boolean {
  const first = bio.trim().split(/(?<=[.!?])\s+/)[0] ?? '';
  const name = subject.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!name) return false;
  return new RegExp(`^${name}\\s+(?:is|was)\\s+(?:a|an|the)\\b[^.]{0,160}?\\blabel\\b`, 'i').test(first);
}

/**
 * Last.fm's text for a label, only when (1) its name is one of the label's
 * spellings, (2) its first sentence calls it a label, and (3) no library
 * artist has that name, unless MusicBrainz links that artist to the label as
 * founder or personal label. Its pictures, tags and top tracks aren't used.
 */
async function lastFmLabelText(label: LabelIdentity, apiKey: string, linkedArtistMbids: ReadonlySet<string>): Promise<LabelDescription | null> {
  const info = await lastFmArtistInfo(label.name, apiKey, { exactName: true });
  if (!info?.name) return null;
  const spellings = [label.name, ...await getLabelSpellings(label.id)].map(s => s.toLowerCase());
  if (!spellings.includes(info.name.toLowerCase())) return null;
  const summary = info.bio?.summary ? plainText(info.bio.summary.split('<a href')[0]) : '';
  if (!summary || !lastFmBioDescribesLabel(info.name, summary)) return null;
  const artists = await findLibraryArtistsNamed(info.name);
  if (artists.some(artist => !artist.mbid || !linkedArtistMbids.has(artist.mbid))) return null;
  const url = typeof info.url === 'string' && /^https:\/\/www\.last\.fm\//.test(info.url)
    ? info.url : `https://www.last.fm/music/${encodeURIComponent(info.name)}`;
  return { text: summary, source: 'lastfm', url };
}

interface EnrichmentSettings { priority: MetadataProviderPriority; fanartTvApiKey: string; lastFmKey: string }

/**
 * One pass over the providers for a label with a MusicBrainz id: MusicBrainz
 * (facts, links, relations), Wikidata when Wikipedia or Commons needs it,
 * the description from the Label info list in order, the logo from the
 * Label logo list in order. A provider that fails leaves its part to be
 * asked again next time.
 */
async function refreshLabelEnrichment(label: LabelIdentity, settings: EnrichmentSettings): Promise<void> {
  const mbid = label.mbid!;
  const info = settings.priority.labelInfo;
  const logos = settings.priority.labelLogo;
  let complete = true;

  const mb: MbLabel | null = await mbGetLabel(mbid);
  if (!mb) {
    // MusicBrainz no longer has it (merged or removed there): look it up again.
    await saveLabelInfo(label.id, { type: null, area: null, begin: null, end: null, labelCode: null, wikidataId: null, links: [], description: null, relations: [] }, true);
    return;
  }

  let wikidata: WikidataLabelFacts | null = null;
  const needsWikidata = !!mb.wikidataId && (info.includes('wikipedia') || (logos.includes('wikimedia') && !mb.commonsLogo));
  if (needsWikidata) {
    try { wikidata = await wikidataLabelFacts(mb.wikidataId!); } catch (error) { complete = false; warn('Wikidata', error); }
  }

  const linkedArtists = new Set(mb.relations
    .filter(r => r.kind === 'founder' || r.kind === 'personal-label-of')
    .map(r => r.targetMbid.toLowerCase()));
  let description: LabelDescription | null = null;
  for (const provider of info) {
    if (description) break;
    try {
      if (provider === 'wikipedia') {
        const title = wikidata?.enwikiTitle ?? mb.wikipediaTitle;
        const summary = title ? await wikipediaSummary(title) : null;
        if (summary) description = { text: summary.text, source: 'wikipedia', url: summary.url };
      } else if (provider === 'lastfm' && settings.lastFmKey) {
        description = await lastFmLabelText(label, settings.lastFmKey, linkedArtists);
      }
    } catch (error) {
      complete = false;
      warn(provider === 'lastfm' ? 'Last.fm' : 'Wikipedia', error);
    }
  }

  await saveLabelInfo(label.id, {
    type: mb.type, area: mb.area, begin: mb.begin, end: mb.end, labelCode: mb.labelCode, wikidataId: mb.wikidataId,
    links: mb.links.filter(link => SHOWN_LINK_TYPES.has(link.type)),
    description,
    relations: mb.relations,
  }, complete);

  let logo: StoredLabelLogo | null = null;
  let logoAnswered = true;
  for (const provider of logos) {
    if (logo) break;
    try {
      if (provider === 'fanarttv' && settings.fanartTvApiKey) {
        const found = await fanartLabel(mbid, settings.fanartTvApiKey);
        for (const candidate of rankedFanartLabelLogos(found?.musiclabel).slice(0, 2)) {
          const image = await readLogo(candidate.url);
          if (image) { logo = { ...image, provider: 'fanarttv', sourceId: candidate.id }; break; }
        }
      } else if (provider === 'wikimedia') {
        const file = mb.commonsLogo ?? wikidata?.logoFile ?? null;
        const image = file ? await readLogo(commonsFilePathUrl(file)) : null;
        if (image) logo = { ...image, provider: 'wikimedia', sourceId: file };
        else if (!file && mb.wikidataId && !wikidata) logoAnswered = false;
      }
    } catch (error) {
      logoAnswered = false;
      warn(provider === 'fanarttv' ? 'fanart.tv' : 'Wikimedia Commons', error);
    }
  }
  if (logo || logoAnswered) await saveLabelLogo(label.id, logo);
}

function warn(provider: string, error: unknown) {
  console.warn(`[Labels] ${provider} lookup failed:`, error instanceof Error ? error.message : error);
}

// ─── The About card ─────────────────────────────────────────────────────────

export interface LabelAbout {
  /** Set when this label was merged into another (same MusicBrainz id): open that one instead. */
  movedTo: string | null;
  musicBrainzId: string | null;
  logo: { url: string; monochrome: boolean; width: number; height: number; provider: 'fanarttv' | 'wikimedia' } | null;
  type: string | null;
  area: string | null;
  founded: string | null;
  dissolved: string | null;
  labelCode: number | null;
  description: LabelDescription | null;
  links: Array<{ url: string; type: string }>;
  partOf: Array<{ name: string; labelId: string | null }>;
  formerly: Array<{ name: string; labelId: string | null }>;
  renamedTo: Array<{ name: string; labelId: string | null }>;
  imprints: Array<{ name: string; labelId: string }>;
  founders: Array<{ name: string; artistId: string | null }>;
  /** Library artists signed to it, from either side's relations. */
  signedArtists: Array<{ name: string; artistId: string; from: string | null; to: string | null }>;
}

/** What library artists' own provider entries say about a label (artist_labels), by its MusicBrainz id. */
export interface LabelArtistRelation {
  artistId: string;
  name: string;
  source: ArtistLabelSource;
  kind: ArtistLabelKind;
  begin: string | null;
  end: string | null;
}

const related = (rows: LabelRelationTarget[], kind: LabelRelationTarget['kind']) =>
  rows.filter(r => r.kind === kind).map(r => ({ name: r.targetName, labelId: r.labelId }));

/** What the page shows, from what is stored; each part only while its provider is on the admin's list. */
export function presentLabelAbout(
  label: LabelIdentity,
  relations: LabelRelationTarget[],
  priority: MetadataProviderPriority,
  artistRelations: LabelArtistRelation[] = [],
): LabelAbout {
  const facts = priority.labelInfo.includes('musicbrainz');
  // The artists' side: MusicBrainz under Label info's MusicBrainz, Wikidata under its Wikipedia.
  const fromArtists = artistRelations.filter(r => priority.labelInfo.includes(r.source === 'musicbrainz' ? 'musicbrainz' : 'wikipedia'));
  const description = label.description && priority.labelInfo.includes(label.description.source) ? label.description : null;
  const logo = label.logo && priority.labelLogo.includes(label.logo.provider) ? label.logo : null;
  const links = facts && label.mbid
    ? [...(label.links ?? []), { url: `https://musicbrainz.org/label/${label.mbid}`, type: 'musicbrainz' }]
    : [];
  const founders: LabelAbout['founders'] = [];
  if (facts) {
    for (const r of relations) {
      if ((r.kind === 'founder' || r.kind === 'personal-label-of') && !founders.some(f => f.name === r.targetName)) {
        founders.push({ name: r.targetName, artistId: r.artistId });
      }
    }
  }
  for (const r of fromArtists) {
    if ((r.kind === 'founder' || r.kind === 'personal') && !founders.some(f => f.artistId === r.artistId || f.name === r.name)) {
      founders.push({ name: r.name, artistId: r.artistId });
    }
  }
  // Signed: contracts on the label's entry (library artists only) and on the artists' own, by artist.
  const spans = new Map<string, { name: string; spans: Array<{ from: string | null; to: string | null }> }>();
  const sign = (artistId: string, name: string, from: string | null, to: string | null) => {
    const entry = spans.get(artistId) ?? { name, spans: [] };
    entry.spans.push({ from, to });
    spans.set(artistId, entry);
  };
  if (facts) for (const r of relations) if (r.kind === 'contract' && r.artistId) sign(r.artistId, r.targetName, r.begin, r.end);
  for (const r of fromArtists) if (r.kind === 'contract' || r.kind === 'signed') sign(r.artistId, r.name, r.begin, r.end);
  const signedArtists = [...spans].map(([artistId, { name, spans: s }]) => {
    const begins = s.map(x => x.from).filter((v): v is string => !!v).sort();
    const ends = s.map(x => x.to).filter((v): v is string => !!v).sort();
    const open = s.some(x => x.from && !x.to);
    return { name, artistId, from: begins[0] ?? null, to: open ? null : ends[ends.length - 1] ?? null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return {
    movedTo: null,
    musicBrainzId: label.mbid,
    logo: logo ? { url: logo.url, monochrome: logo.monochrome, width: logo.width, height: logo.height, provider: logo.provider } : null,
    type: facts ? label.type : null,
    area: facts ? label.area : null,
    founded: facts ? label.begin : null,
    dissolved: facts ? label.end : null,
    labelCode: facts ? label.labelCode : null,
    description,
    links,
    // Owners today: an ownership that ended isn't "part of".
    partOf: facts ? related(relations.filter(r => !r.end), 'owned-by') : [],
    formerly: facts ? related(relations, 'renamed-from') : [],
    renamedTo: facts ? related(relations, 'renamed-to') : [],
    // Labels it owns or owned, only those in the library.
    imprints: facts ? relations
      .filter((r): r is LabelRelationTarget & { labelId: string } => r.kind === 'owns' && r.labelId !== null)
      .map(r => ({ name: r.targetName, labelId: r.labelId }))
      .filter((r, i, all) => all.findIndex(o => o.labelId === r.labelId) === i) : [],
    founders,
    signedArtists,
  };
}

const aboutLookups = new Map<string, Promise<LabelAbout | null>>();

/**
 * The About card's data for a label, enriched first when that's due: its
 * MusicBrainz id when unknown (looked up again after 90 days), then the
 * providers' pass when nothing is kept yet or it is 90 days old. Provider
 * failures leave what is stored; null when there is no such label.
 */
export function getLabelAbout(labelId: string): Promise<LabelAbout | null> {
  let pending = aboutLookups.get(labelId);
  if (!pending) {
    pending = buildLabelAbout(labelId).finally(() => aboutLookups.delete(labelId));
    aboutLookups.set(labelId, pending);
  }
  return pending;
}

async function buildLabelAbout(labelId: string): Promise<LabelAbout | null> {
  let label = await getLabelIdentity(labelId);
  if (!label) return null;
  const priority = await getMetadataProviderPriority();
  if (await musicBrainzEnabled()) {
    if (!label.mbid && stale(label.mbidCheckedAt)) {
      try {
        const result = await resolveLabelMbid(labelId);
        if (result && result.labelId !== labelId) {
          return { ...presentLabelAbout(label, [], priority), movedTo: result.labelId };
        }
      } catch (error) {
        warn('MusicBrainz', error);
      }
      label = await getLabelIdentity(labelId);
      if (!label) return null;
    }
    const wantsLogo = priority.labelLogo.length > 0;
    if (label.mbid && isMbid(label.mbid) && (stale(label.infoReadAt) || (wantsLogo && stale(label.logoReadAt)))) {
      try {
        await refreshLabelEnrichment(label, {
          priority,
          fanartTvApiKey: String((await getSystemSetting('fanartTvApiKey')) ?? '').trim(),
          lastFmKey: priority.labelInfo.includes('lastfm') ? await lastFmProKey() : '',
        });
      } catch (error) {
        warn('MusicBrainz', error);
      }
      label = await getLabelIdentity(labelId);
      if (!label) return null;
    }
  }
  const [relations, artistRelations] = await Promise.all([
    getLabelRelationTargets(labelId),
    label.mbid ? getLabelArtistRelations(label.mbid) : Promise.resolve([]),
  ]);
  return presentLabelAbout(label, relations, priority, artistRelations);
}
