// Tools Aurora offers the AI while it analyses a review question (Settings →
// Library entities → Analyze with AI): lookups Aurora runs itself, through its
// own MusicBrainz client (one request a second, shared with everything else).
// They run only when the owner presses the button, at most a few per question,
// and their results are remembered for an hour, so free metadata APIs are
// asked as little as possible.

import { mbFetch } from './musicbrainz.service';
import type { AiTool, AiToolFailure } from './ai/tools';

/** A tool from the registry (services/ai/registry.ts). */
export type ReviewTool = AiTool;

const MB_API = 'https://musicbrainz.org/ws/2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESULT_TTL_MS = 60 * 60 * 1000;
const RESULT_LIMIT = 500;
const SEARCH_HITS = 5;
const ALIASES_SHOWN = 10;
const RELATIONS_SHOWN = 25;

/** MusicBrainz sheds load with 503: a lookup is asked again after these waits (as mbRead does for labels). */
const RETRY_DELAYS_MS = [2000, 5000];

const httpStatus = (error: unknown) => Number(/MusicBrainz HTTP (\d{3})/.exec((error as Error)?.message || '')?.[1]) || 0;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** A MusicBrainz read, asked again on 503 or 429 (busy) after a short wait, twice at most. */
async function mbReadRetrying(url: string, signal?: AbortSignal): Promise<any> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await mbFetch(url, signal);
    } catch (error) {
      const status = httpStatus(error);
      if ((status === 503 || status === 429) && attempt < RETRY_DELAYS_MS.length && !signal?.aborted) {
        await pause(RETRY_DELAYS_MS[attempt], signal);
        continue;
      }
      throw error;
    }
  }
}

/** Whether a lookup failed because MusicBrainz is busy (still, after the retries). */
export function musicBrainzBusy(error: unknown): boolean {
  const status = httpStatus(error);
  return status === 503 || status === 429;
}

/** MusicBrainz busy even after waiting: the AI is told, and gets no more lookups this time. */
const musicBrainzFailure = (error: unknown): AiToolFailure => musicBrainzBusy(error)
  ? { message: 'MusicBrainz is busy right now; do not look anything else up, answer from what you have.', stopLookups: true }
  : { message: 'The lookup failed; answer from what you have.' };

const musicBrainzTool = {
  touches: 'musicbrainz' as const,
  features: ['reviewAnalysis'] as const,
  defaultOn: true,
  describeFailure: musicBrainzFailure,
};

const results = new Map<string, { at: number; value: unknown }>();

async function remembered(key: string, load: () => Promise<unknown>): Promise<unknown> {
  const hit = results.get(key);
  if (hit && Date.now() - hit.at < RESULT_TTL_MS) return hit.value;
  const value = await load();
  results.delete(key);
  results.set(key, { at: Date.now(), value });
  while (results.size > RESULT_LIMIT) results.delete(results.keys().next().value as string);
  return value;
}

/** For tests. */
export function forgetReviewToolResults() {
  results.clear();
}

const lifeSpan = (span: any) => (span?.begin || span?.end
  ? `${span.begin || '?'}–${span.end || (span.ended ? '?' : '')}`
  : undefined);

const compact = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)));

/** Lucene-escapes a name for a MusicBrainz search. */
function luceneQuoted(name: string): string {
  return `"${name.replace(/[\\"]/g, '\\$&')}"`;
}

export const searchMusicBrainzArtists: ReviewTool = {
  ...musicBrainzTool,
  name: 'search_musicbrainz_artists',
  label: 'Search MusicBrainz artists',
  summary: 'Finds artists by name on MusicBrainz: type, country, years active, aliases.',
  description: 'Search MusicBrainz for artists by name. Returns the best matches with their MusicBrainz id, type (Person, Group …), disambiguation, country, years active and aliases.',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: 'The artist name to look for' } },
    required: ['name'],
  },
  run: async (args, signal) => {
    const name = typeof args.name === 'string' ? args.name.trim().slice(0, 200) : '';
    if (!name) return { error: 'name is required' };
    return remembered(`search-artist:${name.toLowerCase()}`, async () => {
      const data = await mbReadRetrying(`${MB_API}/artist/?query=${encodeURIComponent(`artist:${luceneQuoted(name)}`)}&limit=${SEARCH_HITS}&fmt=json`, signal);
      return {
        artists: (Array.isArray(data?.artists) ? data.artists : []).slice(0, SEARCH_HITS).map((artist: any) => compact({
          id: artist.id,
          name: artist.name,
          score: artist.score,
          type: artist.type,
          disambiguation: artist.disambiguation,
          country: artist.country,
          area: artist.area?.name,
          lifeSpan: lifeSpan(artist['life-span']),
          aliases: (artist.aliases || []).map((alias: any) => alias.name).filter(Boolean).slice(0, ALIASES_SHOWN),
        })),
      };
    });
  },
};

export const getMusicBrainzArtist: ReviewTool = {
  ...musicBrainzTool,
  name: 'get_musicbrainz_artist',
  label: 'MusicBrainz artist details',
  summary: 'Reads one MusicBrainz artist: aliases, members, groups, collaborations.',
  description: "Get one MusicBrainz artist by id: type, disambiguation, country, years active, aliases (other names and spellings), and relations to other artists (members of a group, groups a person is in, collaborations, real names).",
  parameters: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The MusicBrainz artist id (a UUID)' } },
    required: ['id'],
  },
  run: async (args, signal) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!UUID.test(id)) return { error: 'id must be a MusicBrainz artist id (a UUID)' };
    return remembered(`artist:${id.toLowerCase()}`, async () => {
      const artist = await mbReadRetrying(`${MB_API}/artist/${id}?inc=aliases+artist-rels&fmt=json`, signal);
      if (!artist?.id) return { error: 'No such artist' };
      return compact({
        id: artist.id,
        name: artist.name,
        type: artist.type,
        disambiguation: artist.disambiguation,
        country: artist.country,
        area: artist.area?.name,
        lifeSpan: lifeSpan(artist['life-span']),
        aliases: (artist.aliases || []).map((alias: any) => alias.name).filter(Boolean).slice(0, ALIASES_SHOWN),
        relations: (artist.relations || [])
          .filter((relation: any) => (relation['target-type'] || relation.target_type) === 'artist' && relation.artist?.name)
          .slice(0, RELATIONS_SHOWN)
          .map((relation: any) => compact({
            type: relation.type,
            direction: relation.direction,
            artist: relation.artist.name,
            artistId: relation.artist.id,
            period: lifeSpan({ begin: relation.begin, end: relation.end, ended: relation.ended }),
          })),
      });
    });
  },
};

