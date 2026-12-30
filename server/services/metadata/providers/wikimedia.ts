import { MB_USER_AGENT } from '../../musicbrainz.service';
import { wikimediaThrottle } from '../rateLimiter';
import { ProviderError, RateLimitError, messageWithCause } from '../errors';

// Wikidata, English Wikipedia and Wikimedia Commons, for record labels
// (docs/record-labels.md, sections 2 and 4). Always by the Wikidata id or
// article a label's or artist's MusicBrainz entry links, never by name, so a
// same-name artist or label can't leak in. No key; requests carry Norsona's client name, as MusicBrainz's do.

const TIMEOUT_MS = 15_000;

async function wikimediaGet(url: string, provider: 'wikipedia' | 'wikimedia'): Promise<any | null> {
  return wikimediaThrottle.run(async () => {
    const res = await fetch(url, {
      headers: { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) return null;
    if (res.status === 429) throw new RateLimitError(provider);
    if (!res.ok) throw new ProviderError(provider, `HTTP ${res.status}`, res.status);
    return res.json();
  }).catch((err: unknown) => {
    if (err instanceof RateLimitError || err instanceof ProviderError) throw err;
    throw new ProviderError(provider, messageWithCause(err));
  });
}

export interface WikidataLabelFacts {
  /** The English Wikipedia article's title, when there is one. */
  enwikiTitle: string | null;
  /** The Commons file of its logo (P154), when there is one. */
  logoFile: string | null;
}

/** The English article and logo of a Wikidata item ("Q551566"); null when Wikidata has no such item. */
export async function wikidataLabelFacts(qid: string): Promise<WikidataLabelFacts | null> {
  if (!/^Q\d+$/.test(qid)) return null;
  const params = new URLSearchParams({ action: 'wbgetentities', ids: qid, props: 'sitelinks|claims', sitefilter: 'enwiki', format: 'json' });
  const json = await wikimediaGet(`https://www.wikidata.org/w/api.php?${params}`, 'wikimedia');
  const entity = json?.entities?.[qid];
  if (!entity || entity.missing !== undefined) return null;
  const logos: unknown[] = (entity.claims?.P154 ?? [])
    .filter((claim: any) => claim?.rank !== 'deprecated')
    .map((claim: any) => claim?.mainsnak?.datavalue?.value);
  const title = entity.sitelinks?.enwiki?.title;
  return {
    enwikiTitle: typeof title === 'string' && title ? title : null,
    logoFile: (logos.find((value): value is string => typeof value === 'string' && value.length > 0)) ?? null,
  };
}

export interface WikipediaSummary { text: string; url: string }

/** An English article's lead, as Wikipedia summarises it; null for a missing article or a disambiguation page. */
export async function wikipediaSummary(title: string): Promise<WikipediaSummary | null> {
  const json = await wikimediaGet(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, 'wikipedia');
  if (!json || json.type !== 'standard') return null;
  const text = typeof json.extract === 'string' ? json.extract.trim() : '';
  const url = json.content_urls?.desktop?.page;
  if (!text || typeof url !== 'string') return null;
  return { text, url };
}

/** Where Commons renders a file as an image of about this width (SVG logos as PNG). It redirects to the thumbnail. */
export function commonsFilePathUrl(file: string, width = 600): string {
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=${width}`;
}

/** The file's page on Commons, for credit. */
export function commonsFilePage(file: string): string {
  return `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replace(/ /g, '_'))}`;
}

/** A record label an artist is on, from Wikidata (P264), resolved to MusicBrainz label ids (P966). */
export interface WikidataArtistLabel {
  labelMbid: string;
  labelName: string;
  begin: string | null;
  end: string | null;
}

const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "+1982-00-00T00:00:00Z" → "1982"; finer dates kept to the day Wikidata knows. */
function wikidataYear(snaks: any[] | undefined): string | null {
  for (const snak of snaks ?? []) {
    const value = snak?.datavalue?.value;
    const match = /^\+?(\d{4})-(\d{2})-(\d{2})/.exec(String(value?.time ?? ''));
    if (!match) continue;
    const precision = Number(value?.precision);
    if (precision >= 11 && match[2] !== '00' && match[3] !== '00') return `${match[1]}-${match[2]}-${match[3]}`;
    if (precision === 10 && match[2] !== '00') return `${match[1]}-${match[2]}`;
    return match[1];
  }
  return null;
}

/**
 * The record labels Wikidata gives an artist (P264, with start and end
 * qualifiers), each resolved to the MusicBrainz label ids its item lists
 * (P966): two requests, the second only when there are labels. A label with
 * no MusicBrainz id is dropped, as Norsona knows labels only by that id. Null
 * when Wikidata has no such item.
 */
export async function wikidataArtistLabels(qid: string): Promise<WikidataArtistLabel[] | null> {
  if (!/^Q\d+$/.test(qid)) return null;
  const artist = await wikimediaGet(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ action: 'wbgetentities', ids: qid, props: 'claims', format: 'json' })}`, 'wikimedia');
  const entity = artist?.entities?.[qid];
  if (!entity || entity.missing !== undefined) return null;
  const claims: Array<{ qid: string; begin: string | null; end: string | null }> = [];
  for (const claim of entity.claims?.P264 ?? []) {
    const id = claim?.mainsnak?.datavalue?.value?.id;
    if (claim?.rank === 'deprecated' || typeof id !== 'string' || !/^Q\d+$/.test(id)) continue;
    claims.push({ qid: id, begin: wikidataYear(claim.qualifiers?.P580), end: wikidataYear(claim.qualifiers?.P582) });
  }
  const ids = [...new Set(claims.map(c => c.qid))].slice(0, 50);
  if (!ids.length) return [];
  const labels = await wikimediaGet(`https://www.wikidata.org/w/api.php?${new URLSearchParams({
    action: 'wbgetentities', ids: ids.join('|'), props: 'claims|labels', languages: 'en', format: 'json',
  })}`, 'wikimedia');
  const out: WikidataArtistLabel[] = [];
  for (const claim of claims) {
    const label = labels?.entities?.[claim.qid];
    const name = label?.labels?.en?.value;
    if (typeof name !== 'string' || !name) continue;
    for (const p966 of label.claims?.P966 ?? []) {
      const mbid = p966?.mainsnak?.datavalue?.value;
      if (p966?.rank === 'deprecated' || typeof mbid !== 'string' || !MBID_RE.test(mbid)) continue;
      if (out.some(o => o.labelMbid === mbid.toLowerCase())) continue;
      out.push({ labelMbid: mbid.toLowerCase(), labelName: name, begin: claim.begin, end: claim.end });
    }
  }
  return out;
}
