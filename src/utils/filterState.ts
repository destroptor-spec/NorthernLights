import type { TrackInfo } from './fileSystem';
import type { ArtistInfo, AlbumInfo } from '../store/index';
import {
  Music,
  Users,
  Globe,
  Calendar,
  Disc,
  Tag,
  Image,
  Headphones,
  ListMusic,
  PenLine,
  Building2,
  Hash,
} from 'lucide-react';
import React from 'react';
import { CREDIT_ROLE_ORDER, creditRoleLabel, creditRoleRank } from '../../shared/trackCredits';
import { countryName } from '../../shared/places';

export type SortOption = 'name' | 'recentlyAdded' | 'year';
export type SortDirection = 'asc' | 'desc';

/** Natural direction for each sort key. Picking a sort resets to this. */
export const DEFAULT_SORT_DIRECTION: Record<SortOption, SortDirection> = {
  name: 'asc',
  recentlyAdded: 'desc',
  year: 'desc',
};

export interface FacetSelection {
  [facetKey: string]: string[];
}

export interface QueryCondition {
  metadataType: string;
  operator: string;
  value: string;
}

export interface QueryGroup {
  id: string;
  conditions: QueryCondition[];
}

export interface FilterState {
  facets: FacetSelection;
  sort: SortOption;
  sortDirection: SortDirection;
  queryGroups: QueryGroup[] | null;
  queryResultIds: string[] | null;
}

export const EMPTY_FILTER_STATE: FilterState = {
  facets: {},
  sort: 'name',
  sortDirection: DEFAULT_SORT_DIRECTION.name,
  queryGroups: null,
  queryResultIds: null,
};

/** Artists open A–Z. */
export const ARTIST_DEFAULT_FILTER_STATE: FilterState = EMPTY_FILTER_STATE;

/** Albums open on the latest added. */
export const ALBUM_DEFAULT_FILTER_STATE: FilterState = {
  ...EMPTY_FILTER_STATE,
  sort: 'recentlyAdded',
  sortDirection: DEFAULT_SORT_DIRECTION.recentlyAdded,
};

/** Roles an artist can be credited for on the Artists page's Credits filter.
 * `artist` is left out: owning music is what the page lists anyway. */
export const ARTIST_CREDIT_ROLES = CREDIT_ROLE_ORDER.filter(role => role !== 'artist');

export interface FacetDefinition<T = Record<string, any>> {
  key: string;
  label: string;
  icon: React.FC<any>;
  extractValues: (items: T[]) => { value: string; count: number }[];
  filterItem: (item: T, selectedValues: string[]) => boolean;
}

function countValues(values: string[]): { value: string; count: number }[] {
  const map = new Map<string, number>();
  values.forEach(v => { if (v) map.set(v, (map.get(v) || 0) + 1); });
  return Array.from(map.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Parse a list field that may arrive as a JSON array (of strings or of
 * `{name}` objects, depending on the metadata provider) or as a legacy
 * CSV string. Returns a deduplicated, trimmed list of names.
 */
function parseListField(raw: string | string[] | undefined | null): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map(v => (typeof v === 'string' ? v : (v as any)?.name ?? ''))
      .map(s => String(s).trim())
      .filter(Boolean);
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .map(item =>
            typeof item === 'string'
              ? item
              : item && typeof item === 'object' && typeof item.name === 'string'
                ? item.name
                : ''
          )
          .map(s => s.trim())
          .filter(Boolean);
      }
    } catch {
      /* fall through to CSV */
    }
  }
  return trimmed.split(',').map(s => s.trim()).filter(Boolean);
}

const splitAndNormalize = parseListField;

function deriveDecade(yearStr: string | number | undefined | null): string | null {
  if (yearStr == null) return null;
  const year = typeof yearStr === 'string' ? parseInt(yearStr, 10) : yearStr;
  if (!Number.isFinite(year) || year < 1900) return null;
  const decade = Math.floor(year / 10) * 10;
  return `${decade}s`;
}

/** Credit roles of an artist, in words ("Composer", "DJ mixer"). */
function artistCreditLabels(artist: ArtistInfo): string[] {
  return (artist.credit_roles || []).map(creditRoleLabel);
}

/** The Credits facet's key. Choosing a role there lists artists who are only
 * credited (writers, producers, …), not just those with music of their own. */
export const CREDITS_FACET_KEY = 'credits';

export const ARTIST_FACETS: FacetDefinition<ArtistInfo>[] = [
  {
    key: 'genre',
    label: 'Genre',
    icon: Music,
    extractValues: (artists) => {
      const all: string[] = [];
      artists.forEach(a => {
        splitAndNormalize(a.genres).forEach(g => all.push(g));
        if (a.community_tags) splitAndNormalize(a.community_tags).forEach(t => all.push(t));
      });
      return countValues(all);
    },
    filterItem: (artist, selected) => {
      if (selected.length === 0) return true;
      const itemGenres = [...splitAndNormalize(artist.genres), ...splitAndNormalize(artist.community_tags)];
      return selected.some(s => itemGenres.some(g => g.toLowerCase() === s.toLowerCase()));
    },
  },
  {
    key: 'type',
    label: 'Type',
    icon: Users,
    extractValues: (artists) =>
      countValues(artists.map(a => a.artist_type || '').filter(Boolean)),
    filterItem: (artist, selected) => {
      if (selected.length === 0) return true;
      return selected.includes(artist.artist_type || '');
    },
  },
  {
    key: 'country',
    label: 'Country',
    icon: Globe,
    extractValues: (artists) =>
      countValues(artists.map(a => a.area || '').filter(Boolean)),
    filterItem: (artist, selected) => {
      if (selected.length === 0) return true;
      return selected.includes(artist.area || '');
    },
  },
  {
    key: 'decade',
    label: 'Decade',
    icon: Calendar,
    extractValues: (artists) =>
      countValues(artists.map(a => deriveDecade(a.lifespan_begin)).filter(Boolean) as string[]),
    filterItem: (artist, selected) => {
      if (selected.length === 0) return true;
      const d = deriveDecade(artist.lifespan_begin);
      return d ? selected.includes(d) : false;
    },
  },
  {
    key: CREDITS_FACET_KEY,
    label: 'Credits',
    icon: PenLine,
    extractValues: (artists) => {
      const counts = new Map<string, number>();
      artists.forEach(a => (a.credit_roles || []).forEach(role => counts.set(role, (counts.get(role) || 0) + 1)));
      // Roles in credit order (featured, performer, composer, …), not by count.
      return [...counts.entries()]
        .sort(([a], [b]) => creditRoleRank(a) - creditRoleRank(b))
        .map(([role, count]) => ({ value: creditRoleLabel(role), count }));
    },
    filterItem: (artist, selected) => {
      if (selected.length === 0) return true;
      const labels = artistCreditLabels(artist);
      return selected.some(s => labels.includes(s));
    },
  },
];

/** Artists with music of their own in the library. Older payloads without the
 * flag count as owners, so nothing disappears. */
export function isLibraryArtist(artist: ArtistInfo): boolean {
  return artist.in_library !== false;
}

/** Whether these filters ask for credited artists: a role on the Credits facet
 * or a "Credited as" query condition. Otherwise the page lists owners only. */
export function includesCreditedArtists(filters: FilterState): boolean {
  if ((filters.facets[CREDITS_FACET_KEY] || []).length > 0) return true;
  return (filters.queryGroups || []).some(g => g.conditions.some(c => c.metadataType === 'credit_role'));
}

/** Enriched album type with derived metadata fields attached by deriveAlbumMetadata */
export interface EnrichedAlbum extends AlbumInfo {
  _derivedGenres?: string;
  _derivedReleaseType?: string;
  _derivedYear?: number | null;
  _trackCount?: number;
}

export const ALBUM_FACETS: FacetDefinition<EnrichedAlbum>[] = [
  {
    key: 'genre',
    label: 'Genre',
    icon: Music,
    extractValues: (albums) => {
      const all: string[] = [];
      albums.forEach(a => {
        splitAndNormalize(a._derivedGenres).forEach(g => all.push(g));
        splitAndNormalize(a.tags).forEach(t => all.push(t));
      });
      return countValues(all);
    },
    filterItem: (album, selected) => {
      if (selected.length === 0) return true;
      const itemGenres = [...splitAndNormalize(album._derivedGenres), ...splitAndNormalize(album.tags)];
      return selected.some(s => itemGenres.some(g => g.toLowerCase() === s.toLowerCase()));
    },
  },
  {
    key: 'type',
    label: 'Type',
    icon: Disc,
    extractValues: (albums) =>
      countValues(albums.map(a => a._derivedReleaseType || 'Album').filter(Boolean)),
    filterItem: (album, selected) => {
      if (selected.length === 0) return true;
      const t = album._derivedReleaseType || 'Album';
      return selected.includes(t);
    },
  },
  {
    key: 'decade',
    label: 'Decade',
    icon: Calendar,
    extractValues: (albums) =>
      countValues(albums.map(a => deriveDecade(a._derivedYear)).filter(Boolean) as string[]),
    filterItem: (album, selected) => {
      if (selected.length === 0) return true;
      const d = deriveDecade(album._derivedYear);
      return d ? selected.includes(d) : false;
    },
  },
  {
    key: 'artist',
    label: 'Artist',
    icon: Users,
    extractValues: (albums) =>
      countValues(albums.map(a => a.artist_name || '').filter(Boolean)),
    filterItem: (album, selected) => {
      if (selected.length === 0) return true;
      return selected.some(s => (album.artist_name || '').toLowerCase() === s.toLowerCase());
    },
  },
];

export function applyFacetFilters<T extends Record<string, any>>(
  items: T[],
  facets: FacetSelection,
  facetDefs: FacetDefinition<T>[],
): T[] {
  let result = items;
  for (const def of facetDefs) {
    const selected = facets[def.key];
    if (!selected || selected.length === 0) continue;
    result = result.filter(item => def.filterItem(item, selected));
  }
  return result;
}

export function applyQueryResultFilter<T extends { id: string }>(
  items: T[],
  queryResultIds: string[] | null,
): T[] {
  if (!queryResultIds) return items;
  const idSet = new Set(queryResultIds);
  return items.filter(item => idSet.has(item.id));
}

/**
 * Sort items by the given option.
 *
 * Pre-computes all sort keys in a single O(N) pass to avoid
 * repeated Date parsing / parseInt inside the O(N log N) comparator.
 */
export function applySort<T extends Record<string, any>>(
  items: T[],
  sort: SortOption,
  direction: SortDirection = DEFAULT_SORT_DIRECTION[sort],
  nameKey: string = 'name',
): T[] {
  const sorted = [...items];
  // Each case sorts in its natural direction; flip at the end if needed.
  switch (sort) {
    case 'name':
      sorted.sort((a, b) => (a[nameKey] || '').localeCompare(b[nameKey] || ''));
      break;

    case 'recentlyAdded': {
      const timeMap = new Map<T, number>();
      for (const item of sorted) {
        timeMap.set(item, item.created_at ? new Date(item.created_at).getTime() : 0);
      }
      sorted.sort((a, b) => timeMap.get(b)! - timeMap.get(a)!);
      break;
    }

    case 'year': {
      const yearMap = new Map<T, number>();
      for (const item of sorted) {
        const raw = item._derivedYear || item.lifespan_begin;
        yearMap.set(item, raw ? parseInt(String(raw), 10) || 0 : 0);
      }
      sorted.sort((a, b) => yearMap.get(b)! - yearMap.get(a)!);
      break;
    }
  }

  if (direction !== DEFAULT_SORT_DIRECTION[sort]) {
    sorted.reverse();
  }

  return sorted;
}

export function hasActiveFilters(state: FilterState, defaults: FilterState = EMPTY_FILTER_STATE): boolean {
  const hasFacets = Object.values(state.facets).some(v => v.length > 0);
  const hasQuery = state.queryGroups !== null && state.queryGroups.length > 0;
  const hasNonDefaultSort = state.sort !== defaults.sort;
  const hasNonDefaultDirection = state.sortDirection !== DEFAULT_SORT_DIRECTION[state.sort];
  return hasFacets || hasQuery || hasNonDefaultSort || hasNonDefaultDirection;
}

export function deriveAlbumMetadata(albums: AlbumInfo[], tracks: TrackInfo[]): EnrichedAlbum[] {
  const tracksByAlbum = new Map<string, TrackInfo[]>();
  tracks.forEach(t => {
    const key = `${t.album}::::${t.albumArtist || t.artist || ''}`;
    const list = tracksByAlbum.get(key) || [];
    list.push(t);
    tracksByAlbum.set(key, list);
  });

  return albums.map((album) => {
    // Prefer server-precomputed fields (getAllAlbums) so this works with zero
    // tracks loaded; fall back to deriving from the in-memory track list when
    // the server fields are absent (older payloads / background-load window).
    const srv = album as AlbumInfo & {
      derived_genres?: string | null;
      derived_release_type?: string | null;
      derived_year?: number | null;
      track_count?: number | null;
    };
    if (srv.derived_genres !== undefined || srv.track_count !== undefined) {
      return {
        ...album,
        _derivedGenres: srv.derived_genres || '',
        _derivedReleaseType: srv.derived_release_type || 'Album',
        _derivedYear: srv.derived_year ?? null,
        _trackCount: srv.track_count ?? 0,
      };
    }

    const key = `${album.title}::::${album.artist_name || ''}`;
    const albumTracks = tracksByAlbum.get(key) || [];
    const genres = new Set<string>();
    const releaseTypes = new Set<string>();
    let earliestYear: number | null = null;

    albumTracks.forEach(t => {
      if (t.canonicalGenre || t.genre) genres.add(t.canonicalGenre || t.genre || '');
      if (t.genres) {
        parseListField(t.genres as any).forEach(g => genres.add(g));
      }
      if (t.releaseType) releaseTypes.add(t.releaseType);
      if (t.year) {
        const y = typeof t.year === 'number' ? t.year : parseInt(t.year, 10);
        if (Number.isFinite(y) && (earliestYear === null || y < earliestYear)) earliestYear = y;
      }
    });

    return {
      ...album,
      _derivedGenres: Array.from(genres).join(','),
      _derivedReleaseType: releaseTypes.size === 1 ? Array.from(releaseTypes)[0] : (releaseTypes.size > 1 ? 'Various' : 'Album'),
      _derivedYear: earliestYear,
      _trackCount: albumTracks.length,
    };
  });
}

/** How a condition's value is given. */
export type QueryValueKind =
  /** Free text. */
  | 'text'
  /** A number (listeners). */
  | 'number'
  /** Free text, with the library's own values offered as you type (styles, labels). */
  | 'suggest'
  /** One of a list: `options`, or the library's own values. */
  | 'choice'
  /** A decade, from the 1900s to this one. */
  | 'decade'
  /** Tags: a list for "any of" / "not any of" (a JSON array in `value`), text for "contains". */
  | 'tags'
  /** No value: the operator says it all (yes / no). */
  | 'none';

export interface QueryMetadataType {
  key: string;
  label: string;
  icon: React.FC<any>;
  /** Operator keys, as the server knows them; the dialog shows them in words (`operatorLabel`). */
  operators: string[];
  value: QueryValueKind;
  /** Fixed choices for the value ({value, label}). */
  options?: { value: string; label: string }[];
  /** The values come from the library (GET /api/filter/values/:view/:key). */
  libraryValues?: boolean;
  /** A library value for display (a country code as its name). */
  formatValue?: (value: string) => string;
  /** Words for the operators where the field needs its own ("yes" / "no"). */
  operatorLabels?: Record<string, string>;
}

/** How each operator reads in the dialog. */
const OPERATOR_WORDS: Record<string, string> = {
  contains: 'contains',
  equals: 'is',
  'starts with': 'starts with',
  is: 'is',
  'is not': 'is not',
  before: 'before',
  after: 'after',
  'greater than': 'more than',
  'less than': 'fewer than',
  'any of': 'any of',
  'none of': 'not any of',
};

/** Operators whose value is a list of names. */
export const isListOperator = (operator: string) => operator === 'any of' || operator === 'none of';

/** A list value's names: a JSON array, or one name typed before lists. */
export function parseTagList(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const list = JSON.parse(trimmed);
      return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : [];
    } catch {
      return [];
    }
  }
  return [trimmed];
}

export const formatTagList = (names: string[]): string => (names.length ? JSON.stringify(names) : '');

export function operatorLabel(meta: QueryMetadataType | undefined, operator: string): string {
  return meta?.operatorLabels?.[operator] ?? OPERATOR_WORDS[operator] ?? operator;
}

const YES_NO = { is: 'yes', 'is not': 'no' };
const DECADE_WORDS = { equals: 'in the', before: 'before the', after: 'after the' };

/** The decades a query can name: the 1900s to this one, newest first. */
export function queryDecades(now = new Date()): { value: string; label: string }[] {
  const decades: { value: string; label: string }[] = [];
  for (let decade = Math.floor(now.getFullYear() / 10) * 10; decade >= 1900; decade -= 10) {
    decades.push({ value: String(decade), label: `${decade}s` });
  }
  return decades;
}

/** MusicBrainz's release regions beyond ISO's: worldwide, Europe, and countries since gone. */
const RELEASE_REGIONS: Record<string, string> = {
  XW: 'Worldwide', XE: 'Europe', XU: 'Unknown', XG: 'East Germany', XC: 'Czechoslovakia', SU: 'Soviet Union', YU: 'Yugoslavia', CS: 'Serbia and Montenegro',
};

/** A release country code as its name ("GB" → "United Kingdom", "XW" → "Worldwide"). */
export function releaseCountryName(code: string): string {
  const upper = code.toUpperCase();
  return RELEASE_REGIONS[upper] ?? countryName(upper);
}

const capitalise = (value: string) => value ? value[0].toUpperCase() + value.slice(1) : value;

const RELEASE_STATUSES = ['official', 'promotion', 'bootleg', 'withdrawn', 'pseudo-release'];

export const ARTIST_QUERY_METADATA_TYPES: QueryMetadataType[] = [
  { key: 'name', label: 'Name', icon: ListMusic, operators: ['contains', 'equals', 'starts with'], value: 'text' },
  { key: 'genre', label: 'Genre', icon: Music, operators: ['equals', 'is not', 'contains'], value: 'suggest', libraryValues: true },
  { key: 'style', label: 'Style', icon: Music, operators: ['equals', 'is not', 'contains'], value: 'suggest', libraryValues: true },
  // Labels on their own tracks, and the ones MusicBrainz or Wikidata relate them to (founder, signed to).
  { key: 'label', label: 'Label', icon: Building2, operators: ['equals', 'contains', 'is not'], value: 'suggest', libraryValues: true },
  { key: 'artist_type', label: 'Type', icon: Users, operators: ['equals'], value: 'choice', libraryValues: true },
  { key: 'area', label: 'Country', icon: Globe, operators: ['equals', 'contains'], value: 'suggest', libraryValues: true },
  { key: 'lifespan_begin', label: 'Started', icon: Calendar, operators: ['equals', 'before', 'after'], value: 'decade', operatorLabels: DECADE_WORDS },
  {
    key: 'credit_role',
    label: 'Credited as',
    icon: PenLine,
    operators: ['equals'],
    value: 'choice',
    options: ARTIST_CREDIT_ROLES.map(role => ({ value: role, label: creditRoleLabel(role) })),
  },
  { key: 'collaboration', label: 'A collaboration', icon: Users, operators: ['is', 'is not'], value: 'none', operatorLabels: YES_NO },
  // Provider tags and genres (Last.fm, MusicBrainz, …).
  { key: 'community_tags', label: 'Tags', icon: Tag, operators: ['any of', 'none of', 'contains'], value: 'tags', libraryValues: true },
  { key: 'image_url', label: 'Has a picture', icon: Image, operators: ['is', 'is not'], value: 'none', operatorLabels: YES_NO },
  { key: 'listeners', label: 'Listeners', icon: Headphones, operators: ['greater than', 'less than', 'equals'], value: 'number' },
];

export const ALBUM_QUERY_METADATA_TYPES: QueryMetadataType[] = [
  { key: 'title', label: 'Title', icon: ListMusic, operators: ['contains', 'equals', 'starts with'], value: 'text' },
  { key: 'artist_name', label: 'Artist', icon: Users, operators: ['contains', 'equals'], value: 'text' },
  // Anyone credited on one of the album's tracks: performers, featured
  // artists, writers, producers, …
  { key: 'credit', label: 'Credits', icon: PenLine, operators: ['contains', 'equals'], value: 'text' },
  { key: 'genre', label: 'Genre', icon: Music, operators: ['equals', 'is not', 'contains'], value: 'suggest', libraryValues: true },
  { key: 'style', label: 'Style', icon: Music, operators: ['equals', 'is not', 'contains'], value: 'suggest', libraryValues: true },
  { key: 'label', label: 'Label', icon: Building2, operators: ['equals', 'contains', 'is not'], value: 'suggest', libraryValues: true },
  { key: 'year', label: 'Released', icon: Calendar, operators: ['equals', 'before', 'after'], value: 'decade', operatorLabels: DECADE_WORDS },
  { key: 'release_type', label: 'Type', icon: Disc, operators: ['equals'], value: 'choice', libraryValues: true, formatValue: capitalise },
  { key: 'media', label: 'Format', icon: Disc, operators: ['contains', 'equals'], value: 'suggest', libraryValues: true },
  {
    key: 'release_status',
    label: 'Release status',
    icon: Disc,
    operators: ['equals'],
    value: 'choice',
    options: RELEASE_STATUSES.map(status => ({ value: status, label: capitalise(status.replace('-', ' ')) })),
  },
  { key: 'release_country', label: 'Release country', icon: Globe, operators: ['equals'], value: 'choice', libraryValues: true, formatValue: releaseCountryName },
  { key: 'catalog_number', label: 'Catalogue number', icon: Hash, operators: ['contains', 'equals'], value: 'text' },
  { key: 'explicit', label: 'Explicit', icon: Disc, operators: ['is', 'is not'], value: 'none', operatorLabels: YES_NO },
  { key: 'lossless', label: 'Lossless', icon: Disc, operators: ['is', 'is not'], value: 'none', operatorLabels: YES_NO },
  { key: 'tags', label: 'Tags', icon: Tag, operators: ['any of', 'none of', 'contains'], value: 'tags', libraryValues: true },
  { key: 'image_url', label: 'Has a picture', icon: Image, operators: ['is', 'is not'], value: 'none', operatorLabels: YES_NO },
  { key: 'listeners', label: 'Listeners', icon: Headphones, operators: ['greater than', 'less than', 'equals'], value: 'number' },
];

/** Whether a condition says enough to run: a field, an operator, and a value unless the field takes none. */
export function isCompleteCondition(condition: QueryCondition, metadataTypes: QueryMetadataType[]): boolean {
  const meta = metadataTypes.find(m => m.key === condition.metadataType);
  if (!meta || !meta.operators.includes(condition.operator)) return false;
  if (meta.value === 'none') return true;
  if (isListOperator(condition.operator)) return parseTagList(condition.value).length > 0;
  return condition.value.trim() !== '';
}

let _groupIdCounter = 0;
export function createGroupId(): string {
  return `group_${++_groupIdCounter}_${Date.now()}`;
}
