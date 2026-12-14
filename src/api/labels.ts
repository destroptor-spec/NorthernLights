// Record labels (API v1, docs/record-labels.md): from the files alone.
import { auroraApiPage, auroraApiRequest, type Track } from './auroraApi';
import type { ArtistLabels, LabelAbout, LabelArtist, LabelDetail, LabelPopularTracks, LabelRelease, LabelStyleProfile } from '../../shared/api/v1';

type Auth = Record<string, string>;

const base = (labelId: string) => `/labels/${encodeURIComponent(labelId)}`;
const pageQuery = (limit: number, cursor?: string | null) =>
  `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;

export const fetchLabel = (auth: Auth, labelId: string) => auroraApiRequest<LabelDetail>(base(labelId), auth);

export const fetchLabelReleases = (auth: Auth, labelId: string, cursor?: string | null, limit = 24) =>
  auroraApiPage<LabelRelease[]>(`${base(labelId)}/releases${pageQuery(limit, cursor)}`, auth);

export const fetchLabelArtists = (auth: Auth, labelId: string, cursor?: string | null, limit = 24) =>
  auroraApiPage<LabelArtist[]>(`${base(labelId)}/artists${pageQuery(limit, cursor)}`, auth);

export const fetchLabelPopular = (auth: Auth, labelId: string, limit = 10) =>
  auroraApiRequest<LabelPopularTracks>(`${base(labelId)}/popular?limit=${limit}`, auth);

export const fetchLabelStyles = (auth: Auth, labelId: string) =>
  auroraApiRequest<LabelStyleProfile>(`${base(labelId)}/styles`, auth);

/** Facts, links, description and logo from the providers; the first request may take several seconds. */
export const fetchLabelAbout = (auth: Auth, labelId: string) =>
  auroraApiRequest<LabelAbout>(`${base(labelId)}/about`, auth);

/** What Play (catalogue order) or Shuffle (a random sample) queues: up to 500 tracks. */
export const fetchLabelQueue = (auth: Auth, labelId: string, shuffle: boolean) =>
  auroraApiRequest<Track[]>(`${base(labelId)}/play${shuffle ? '?shuffle=true' : ''}`, auth);

/** An artist's labels: its own releases' (from the files) and those the providers relate it to. */
export const fetchArtistLabels = (auth: Auth, artistId: string) =>
  auroraApiRequest<ArtistLabels>(`/artists/${encodeURIComponent(artistId)}/labels`, auth);

/** Route of a label page. */
export const labelPath = (labelId: string) => `/library/label/${encodeURIComponent(labelId)}`;
