// Record labels (API v1, docs/record-labels.md): from the files alone.
import { norsonaApiPage, norsonaApiRequest, type Track } from './norsonaApi';
import type {
  ArtistLabels, LabelAbout, LabelArtist, LabelDetail, LabelPopularTracks, LabelRadio, LabelRelease, LabelStyleProfile,
} from '../../shared/api/v1';

type Auth = Record<string, string>;

/** The genre or style a label page is narrowed to, as Genre Browse links to it (?genre= / ?style=). */
export interface LabelPageFilter { genre?: string; style?: number }

const base = (labelId: string) => `/labels/${encodeURIComponent(labelId)}`;

/** A query string from the filter and any other parameters; '' when there are none. */
function query(filter?: LabelPageFilter | null, extra: Record<string, string | number | null | undefined> = {}): string {
  const params = new URLSearchParams();
  if (filter?.style !== undefined) params.set('style', String(filter.style));
  else if (filter?.genre) params.set('genre', filter.genre);
  for (const [key, value] of Object.entries(extra)) if (value !== undefined && value !== null) params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const fetchLabel = (auth: Auth, labelId: string, filter?: LabelPageFilter | null) =>
  norsonaApiRequest<LabelDetail>(`${base(labelId)}${query(filter)}`, auth);

export const fetchLabelReleases = (auth: Auth, labelId: string, cursor?: string | null, limit = 24, filter?: LabelPageFilter | null) =>
  norsonaApiPage<LabelRelease[]>(`${base(labelId)}/releases${query(filter, { limit, cursor })}`, auth);

export const fetchLabelArtists = (auth: Auth, labelId: string, cursor?: string | null, limit = 24, filter?: LabelPageFilter | null) =>
  norsonaApiPage<LabelArtist[]>(`${base(labelId)}/artists${query(filter, { limit, cursor })}`, auth);

export const fetchLabelPopular = (auth: Auth, labelId: string, limit = 10, filter?: LabelPageFilter | null) =>
  norsonaApiRequest<LabelPopularTracks>(`${base(labelId)}/popular${query(filter, { limit })}`, auth);

export const fetchLabelStyles = (auth: Auth, labelId: string) =>
  norsonaApiRequest<LabelStyleProfile>(`${base(labelId)}/styles`, auth);

/** Facts, links, description and logo from the providers; the first request may take several seconds. */
export const fetchLabelAbout = (auth: Auth, labelId: string) =>
  norsonaApiRequest<LabelAbout>(`${base(labelId)}/about`, auth);

/** What Play (catalogue order) or Shuffle (a random sample) queues: up to 500 tracks. */
export const fetchLabelQueue = (auth: Auth, labelId: string, shuffle: boolean, filter?: LabelPageFilter | null) =>
  norsonaApiRequest<Track[]>(`${base(labelId)}/play${query(filter, { shuffle: shuffle ? 'true' : undefined })}`, auth);

/** Label Radio: a new mix on every call, when LabelDetail.radioAvailable. */
export const fetchLabelRadio = (auth: Auth, labelId: string, filter?: LabelPageFilter | null) =>
  norsonaApiRequest<LabelRadio>(`${base(labelId)}/radio${query(filter)}`, auth, { method: 'POST' });

/** An artist's labels: its own releases' (from the files) and those the providers relate it to. */
export const fetchArtistLabels = (auth: Auth, artistId: string) =>
  norsonaApiRequest<ArtistLabels>(`/artists/${encodeURIComponent(artistId)}/labels`, auth);

/** Route of a label page; with a filter, narrowed to that genre or style. */
export const labelPath = (labelId: string, filter?: LabelPageFilter | null) =>
  `/library/label/${encodeURIComponent(labelId)}${query(filter)}`;
