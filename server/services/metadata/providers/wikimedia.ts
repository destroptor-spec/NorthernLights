import { MB_USER_AGENT } from '../../musicbrainz.service';
import { wikimediaThrottle } from '../rateLimiter';
import { ProviderError, RateLimitError, messageWithCause } from '../errors';

// Wikidata, English Wikipedia and Wikimedia Commons, for record labels
// (docs/record-labels.md, section 2). Always by the Wikidata id or article a
// label's MusicBrainz entry links, never by name, so a same-name artist can't
// leak in. No key; requests carry Aurora's client name, as MusicBrainz's do.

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
