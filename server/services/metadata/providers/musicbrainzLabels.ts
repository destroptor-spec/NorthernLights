import { mbFetch } from '../../musicbrainz.service';
import { ProviderError, messageWithCause } from '../errors';

// Record labels on MusicBrainz (docs/record-labels.md, sections 1 and 2): the
// labels a release names, a label search, and a label with its facts, links
// and relations. Through mbFetch, so every call keeps MusicBrainz's pace.

const MB = 'https://musicbrainz.org/ws/2';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isMbid = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);

/** MusicBrainz sheds load with 503 (search first); one is asked again shortly, twice at most. */
const RETRY_DELAYS_MS = [2000, 5000];

const httpStatus = (error: unknown) => Number(/MusicBrainz HTTP (\d{3})/.exec(error instanceof Error ? error.message : String(error))?.[1]) || 0;

/** A MusicBrainz read: null for 404, retried on 503, a ProviderError for anything else. */
export async function mbRead(url: string, delays: readonly number[] = RETRY_DELAYS_MS): Promise<any | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await mbFetch(url);
    } catch (error) {
      const status = httpStatus(error);
      if (status === 404) return null;
      if ((status === 503 || status === 429) && attempt < delays.length) {
        await new Promise(resolve => setTimeout(resolve, delays[attempt]));
        continue;
      }
      throw error instanceof ProviderError ? error : new ProviderError('musicbrainz', messageWithCause(error), status || undefined);
    }
  }
}

export interface MbLabelRef { mbid: string; name: string }

/** The labels a release names (its label-info), each once. [] for a release MusicBrainz doesn't have. */
export function releaseLabels(release: any): MbLabelRef[] {
  const labels: MbLabelRef[] = [];
  for (const info of Array.isArray(release?.['label-info']) ? release['label-info'] : []) {
    const label = info?.label;
    if (isMbid(label?.id) && typeof label?.name === 'string' && !labels.some(l => l.mbid === label.id)) {
      labels.push({ mbid: label.id, name: label.name });
    }
  }
  return labels;
}

export async function mbReleaseLabels(releaseId: string): Promise<MbLabelRef[]> {
  if (!isMbid(releaseId)) return [];
  return releaseLabels(await mbRead(`${MB}/release/${releaseId}?inc=labels&fmt=json`));
}

export interface MbLabelHit extends MbLabelRef { aliases: string[] }

/** Labels whose name matches, with their aliases (to compare by match key). */
export async function mbSearchLabels(name: string): Promise<MbLabelHit[]> {
  const query = `label:"${name.replace(/["\\]/g, ' ')}"`;
  const result = await mbRead(`${MB}/label?query=${encodeURIComponent(query)}&limit=10&fmt=json`);
  return (Array.isArray(result?.labels) ? result.labels : [])
    .filter((hit: any) => isMbid(hit?.id) && typeof hit?.name === 'string')
    .map((hit: any) => ({
      mbid: hit.id,
      name: hit.name,
      aliases: (Array.isArray(hit.aliases) ? hit.aliases : []).map((alias: any) => alias?.name).filter((n: unknown): n is string => typeof n === 'string'),
    }));
}

export type LabelRelationKind = 'owns' | 'owned-by' | 'renamed-to' | 'renamed-from' | 'founder' | 'personal-label-of' | 'contract';

export interface LabelRelation {
  kind: LabelRelationKind;
  targetMbid: string;
  targetName: string;
  begin: string | null;
  end: string | null;
}

export interface MbLabelLink { url: string; type: string }

export interface MbLabel {
  mbid: string;
  name: string;
  type: string | null;
  area: string | null;
  begin: string | null;
  end: string | null;
  labelCode: number | null;
  links: MbLabelLink[];
  /** "Q551566", from the label's Wikidata link. */
  wikidataId: string | null;
  /** The English Wikipedia article a link names directly (older entries), when there is one. */
  wikipediaTitle: string | null;
  /** A Wikimedia Commons file the label's logo link names ("Warner_Bros._Records_Logo_2002.svg"); links elsewhere are ignored. */
  commonsLogo: string | null;
  relations: LabelRelation[];
}

const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Which of our relation kinds a MusicBrainz relation is, from this label's side; null for what isn't kept (staff positions, distribution, reissues). */
function relationKind(targetType: string, type: string, backward: boolean): LabelRelationKind | null {
  if (targetType === 'label') {
    if (type === 'label ownership' || type === 'imprint') return backward ? 'owned-by' : 'owns';
    if (type === 'label rename') return backward ? 'renamed-from' : 'renamed-to';
    return null;
  }
  if (targetType === 'artist' && backward) {
    if (type === 'label founder') return 'founder';
    if (type === 'personal label') return 'personal-label-of';
    if (type === 'recording contract') return 'contract';
  }
  return null;
}

/** A Commons file name from a commons.wikimedia.org/wiki/File:… link; null for any other host. */
export function commonsFileName(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'commons.wikimedia.org') return null;
    const match = /^\/wiki\/File:(.+)$/.exec(parsed.pathname);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

/** The facts, links and relations of a label lookup (inc=url-rels+label-rels+artist-rels). */
export function parseMbLabel(json: any): MbLabel | null {
  if (!isMbid(json?.id) || typeof json?.name !== 'string') return null;
  const links: MbLabelLink[] = [];
  const relations: LabelRelation[] = [];
  let wikidataId: string | null = null;
  let wikipediaTitle: string | null = null;
  let commonsLogo: string | null = null;
  for (const relation of Array.isArray(json.relations) ? json.relations : []) {
    const targetType = relation?.['target-type'] ?? relation?.target_type;
    const type = String(relation?.type ?? '');
    if (targetType === 'url') {
      const url = str(relation?.url?.resource);
      if (!url || !/^https?:\/\//i.test(url)) continue;
      if (type === 'wikidata') {
        wikidataId = /\/wiki\/(Q\d+)$/.exec(url)?.[1] ?? wikidataId;
      } else if (type === 'logo') {
        commonsLogo = commonsLogo ?? commonsFileName(url);
        continue;
      } else if (type === 'wikipedia') {
        const match = /^https?:\/\/en\.wikipedia\.org\/wiki\/(.+)$/.exec(url);
        if (match) wikipediaTitle = wikipediaTitle ?? decodeURIComponent(match[1]);
      }
      links.push({ url, type });
      continue;
    }
    const kind = relationKind(targetType, type, relation?.direction === 'backward');
    const target = relation?.[targetType];
    if (!kind || !isMbid(target?.id) || !str(target?.name)) continue;
    if (relations.some(r => r.kind === kind && r.targetMbid === target.id)) continue;
    relations.push({ kind, targetMbid: target.id, targetName: str(target.name)!, begin: str(relation.begin), end: str(relation.end) });
  }
  const code = Number(json['label-code']);
  return {
    mbid: json.id,
    name: json.name,
    type: str(json.type),
    area: str(json.area?.name),
    begin: str(json['life-span']?.begin),
    end: str(json['life-span']?.end),
    labelCode: Number.isInteger(code) && code > 0 ? code : null,
    links,
    wikidataId,
    wikipediaTitle,
    commonsLogo,
    relations,
  };
}

/** A label with its facts, links and relations; null when MusicBrainz no longer has it. */
export async function mbGetLabel(mbid: string): Promise<MbLabel | null> {
  if (!isMbid(mbid)) return null;
  return parseMbLabel(await mbRead(`${MB}/label/${mbid}?inc=url-rels+label-rels+artist-rels&fmt=json`));
}
