import {
  getArtistCatalogueLabels, getArtistLabelState, getArtistLibraryLabelRelations, getLabelSpellingsFor, getSystemSetting,
  saveArtistLabelRelations, type ArtistLabelKind, type ArtistLabelSource,
} from '../database';
import type { MetadataProviderPriority } from '../../shared/metadataProviders';
import { getMetadataProviderPriority } from './metadata/providerPriority';
import { mbArtistLabels } from './metadata/providers/musicbrainzLabels';
import { wikidataArtistLabels } from './metadata/providers/wikimedia';
import { labelMatchKey } from '../../shared/labelCredits';

// An artist's record labels for the artist page (docs/record-labels.md,
// section 4): the labels on its own tracks, from the files, and what the
// providers relate it to: MusicBrainz's artist label relations (founder,
// personal label, recording contract) and Wikidata's record label (P264).
// Provider labels count only when they are in the library, matched by
// MusicBrainz id. The bio's label links are placed from this set alone.

const KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const stale = (at: Date | null) => !at || Date.now() - new Date(at).getTime() > KEEP_DAYS * DAY_MS;

/** founder, own (the artist's personal label), signed (a recording contract, or Wikidata's "record label"). */
export type ArtistLabelRelationKind = 'founder' | 'own' | 'signed';

export interface ArtistLabelEntry {
  labelId: string;
  name: string;
  /** The artist's releases on it in the library; 0 when only the providers relate them. */
  releases: number;
  /** What the providers say, at most one of each kind; years for a contract when known. */
  relations: Array<{ kind: ArtistLabelRelationKind; from: string | null; to: string | null }>;
  /** The names it goes by (the files' spellings, the providers' names), for placing links in a bio. */
  names: string[];
}

export interface ArtistLabels { labels: ArtistLabelEntry[] }

async function musicBrainzEnabled(): Promise<boolean> {
  const value = await getSystemSetting('musicBrainzEnabled');
  return value === true || value === 'true';
}

/** Which source answers for what: MusicBrainz under Label info's MusicBrainz, Wikidata under its Wikipedia. */
function sourceShown(source: ArtistLabelSource, priority: MetadataProviderPriority): boolean {
  return priority.labelInfo.includes(source === 'musicbrainz' ? 'musicbrainz' : 'wikipedia');
}

const KIND: Record<ArtistLabelKind, ArtistLabelRelationKind> = { founder: 'founder', personal: 'own', contract: 'signed', signed: 'signed' };
const KIND_ORDER: ArtistLabelRelationKind[] = ['founder', 'own', 'signed'];

/** Words that already make a company's name: "Sony Music", "Ultra Records, LLC", "RCA Records Label". */
const COMPANY_WORDS = /\b(records|recordings|music|label|entertainment|group|media|catalog|company|corporation|corp|inc|llc|ltd|limited|gmbh|bv|ab|as)\b|[,.]/i;

/** "Columbia" is also written "Columbia Records" (one match key); a name that is already a company's isn't. */
function nameVariants(name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed) return [];
  return COMPANY_WORDS.test(trimmed) ? [trimmed] : [trimmed, `${trimmed} Records`];
}

/**
 * The names a label may be written as in a bio: its own, the files'
 * spellings, the providers' names, each also with "Records"; never the
 * artist's own name (Kygo's label "Kygo"), and nothing under three letters.
 */
export function labelLinkNames(artistName: string, names: string[]): string[] {
  const artistKey = labelMatchKey(artistName);
  const out: string[] = [];
  for (const name of names.flatMap(nameVariants)) {
    if (name.length < 3 || labelMatchKey(name) === artistKey) continue;
    if (!out.some(o => o.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

export function presentArtistLabels(
  artistName: string,
  catalogue: Array<{ labelId: string; name: string; releases: number }>,
  relations: Array<{ labelId: string; name: string; providerName: string; source: ArtistLabelSource; kind: ArtistLabelKind; begin: string | null; end: string | null }>,
  spellings: Map<string, string[]>,
  priority: MetadataProviderPriority,
): ArtistLabels {
  const entries = new Map<string, ArtistLabelEntry & { providerNames: string[]; spans: Array<{ from: string | null; to: string | null }> }>();
  const entry = (labelId: string, name: string) => {
    let found = entries.get(labelId);
    if (!found) {
      found = { labelId, name, releases: 0, relations: [], names: [], providerNames: [], spans: [] };
      entries.set(labelId, found);
    }
    return found;
  };
  for (const label of catalogue) entry(label.labelId, label.name).releases = label.releases;
  for (const r of relations) {
    if (!sourceShown(r.source, priority)) continue;
    const e = entry(r.labelId, r.name);
    e.providerNames.push(r.providerName);
    const kind = KIND[r.kind];
    if (kind === 'signed') e.spans.push({ from: r.begin, to: r.end });
    if (!e.relations.some(o => o.kind === kind)) e.relations.push({ kind, from: null, to: null });
  }
  const labels = [...entries.values()].map(({ providerNames, spans, ...e }) => {
    const signed = e.relations.find(r => r.kind === 'signed');
    if (signed) {
      // The years the sources agree span: earliest start, latest end; open while one with a start has no end.
      const begins = spans.map(s => s.from).filter((v): v is string => !!v).sort();
      const open = spans.some(s => s.from && !s.to);
      const ends = spans.map(s => s.to).filter((v): v is string => !!v).sort();
      signed.from = begins[0] ?? null;
      signed.to = open ? null : ends[ends.length - 1] ?? null;
    }
    return {
      ...e,
      relations: e.relations.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)),
      names: labelLinkNames(artistName, [e.name, ...(spellings.get(e.labelId) ?? []), ...providerNames]),
    };
  });
  // Its own releases first (most first), then labels only the providers relate it to.
  labels.sort((a, b) => (b.releases > 0 ? 1 : 0) - (a.releases > 0 ? 1 : 0) || b.releases - a.releases || a.name.localeCompare(b.name));
  return { labels };
}

const lookups = new Map<string, Promise<ArtistLabels | null>>();

/**
 * An artist's labels, reading the providers first when that's due (nothing
 * kept, or 90 days old): MusicBrainz's relations in one lookup (the artist
 * page's own lookup keeps them fresh too), then Wikidata's record labels for
 * the item MusicBrainz links. A failure keeps what is stored and is asked
 * again next time. Null when there is no such artist.
 */
export function getArtistLabels(artistId: string): Promise<ArtistLabels | null> {
  let pending = lookups.get(artistId);
  if (!pending) {
    pending = buildArtistLabels(artistId).finally(() => lookups.delete(artistId));
    lookups.set(artistId, pending);
  }
  return pending;
}

async function buildArtistLabels(artistId: string): Promise<ArtistLabels | null> {
  const artist = await getArtistLabelState(artistId);
  if (!artist) return null;
  const priority = await getMetadataProviderPriority();
  if (artist.mbid && await musicBrainzEnabled()) {
    let wikidataId = artist.wikidataId;
    if (sourceShown('musicbrainz', priority) && stale(artist.mbReadAt)) {
      try {
        const found = await mbArtistLabels(artist.mbid);
        if (found) {
          await saveArtistLabelRelations(artist.id, 'musicbrainz', found.relations);
          wikidataId = found.wikidataId ?? wikidataId;
        }
      } catch (error) {
        console.warn('[Labels] MusicBrainz artist labels failed:', error instanceof Error ? error.message : error);
      }
    }
    if (wikidataId && sourceShown('wikidata', priority) && stale(artist.wikidataReadAt)) {
      try {
        const found = await wikidataArtistLabels(wikidataId);
        if (found) await saveArtistLabelRelations(artist.id, 'wikidata', found.map(r => ({ ...r, kind: 'signed' as const })));
      } catch (error) {
        console.warn('[Labels] Wikidata artist labels failed:', error instanceof Error ? error.message : error);
      }
    }
  }
  const [catalogue, relations] = await Promise.all([getArtistCatalogueLabels(artistId), getArtistLibraryLabelRelations(artistId)]);
  const spellings = await getLabelSpellingsFor([...catalogue.map(c => c.labelId), ...relations.map(r => r.labelId)]);
  return presentArtistLabels(artist.name, catalogue, relations, spellings, priority);
}

/**
 * MusicBrainz's label relations from an artist lookup made for something
 * else (the artist page's metadata, the tag backfill), kept at no extra call.
 */
export async function noteArtistLabelRelations(artistId: string | null | undefined, relations: unknown): Promise<void> {
  if (!artistId) return;
  const { artistLabelRelations } = await import('./metadata/providers/musicbrainzLabels');
  await saveArtistLabelRelations(String(artistId), 'musicbrainz', artistLabelRelations(relations));
}
