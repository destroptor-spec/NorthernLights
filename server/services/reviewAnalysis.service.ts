// "Analyze with AI" for the review queues in Settings → Library entities
// (artists now; labels next). The server writes the question itself, from what
// the library already knows: the names, their MusicBrainz facts as cached, and
// what each outcome would do to the pages (the queue's own preview). The AI
// may look more up with the tools Aurora offers (reviewTools.ts: MusicBrainz,
// run by Aurora, a few per question); an AI that refuses tools is asked again
// without them. It answers with one of the question's outcomes, or none, and
// short reasons; nothing is applied. Answers are kept in memory per question
// and signature, so reopening a question doesn't ask again.
//
// Only the config reader and JSON reader are shared with llm.service.ts: the
// playlist features' calls are left as they are.

import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import { extractJson, getLlmConfig, isPlaceholderOpenAi } from './llm.service';
import { ARTIST_REVIEW_TOOLS, musicBrainzBusy, type ReviewTool } from './reviewTools';
import {
  REVIEW_ANALYSIS_NOT_CONFIGURED,
  type ReviewAnalysis,
  type ReviewAnalysisConfidence,
} from '../../shared/reviewAnalysis';
import type {
  ArtistPagePreview,
  ArtistReviewEntry,
  ArtistReviewKind,
  ArtistReviewPreview,
  ReleasePreview,
} from '../../shared/artistReview';

/** A local model may take a while, and lookups add rounds; past this the analysis gives up. */
const ANALYSIS_TIMEOUT_MS = 180_000;
/** Lookups the AI may make per question. */
const MAX_LOOKUPS = 4;
/** Model turns per question: lookups come in batches, then the answer. */
const MAX_ROUNDS = 6;
const CACHE_LIMIT = 200;
const RELEASES_IN_PROMPT = 8;
const MAX_REASONS = 3;
const MAX_REASON_LENGTH = 240;

export class ReviewAnalysisError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
  }
}

// ── The answer ──────────────────────────────────────────────────────────────

const CONFIDENCE: ReviewAnalysisConfidence[] = ['high', 'medium', 'low'];

/**
 * Reads the AI's answer: JSON with `outcome` (one of `outcomeIds`, or null),
 * `confidence` and `reasons`. An outcome the question doesn't have counts as
 * no answer; null when nothing readable came back.
 */
export function parseReviewAnswer(text: string, outcomeIds: readonly string[]): ReviewAnalysis | null {
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed.outcome ?? parsed.outcomeId ?? null;
  const outcomeId = typeof raw === 'string' && outcomeIds.includes(raw.trim()) ? raw.trim() : null;
  const confidence: ReviewAnalysisConfidence = outcomeId === null
    ? 'low'
    : CONFIDENCE.includes(parsed.confidence) ? parsed.confidence : 'low';
  const reasons = (Array.isArray(parsed.reasons) ? parsed.reasons : typeof parsed.reasons === 'string' ? [parsed.reasons] : [])
    .filter((reason: unknown): reason is string => typeof reason === 'string' && reason.trim().length > 0)
    .map((reason: string) => {
      const line = reason.trim().replace(/\s+/g, ' ');
      return line.length > MAX_REASON_LENGTH ? `${line.slice(0, MAX_REASON_LENGTH - 1)}…` : line;
    })
    .slice(0, MAX_REASONS);
  return { outcomeId, confidence, reasons };
}

const ANSWER_FORMAT = (outcomeIds: readonly string[]) => `
Answer with JSON only, in this form:
{"outcome": one of ${outcomeIds.map(id => JSON.stringify(id)).join(', ')} or null, "confidence": "high" | "medium" | "low", "reasons": ["one short sentence", "..."]}
Give one to three reasons, in English, each about the facts above or what you reliably know about these names.
If you don't recognise the names and the facts don't settle it, answer {"outcome": null, "confidence": "low", "reasons": ["why not"]}. Never invent facts.`;

const TOOLS_NOTE = (tools: readonly ReviewTool[]) => tools.length === 0 ? '' : `
You can look things up with the tools given (${tools.map(tool => tool.name).join(', ')}), at most ${MAX_LOOKUPS} lookups in all. Use them for names you don't know, or to check aliases, members and collaborations. Then answer, and mention what you found in your reasons.`;

const toolSpec = (tool: ReviewTool): ChatCompletionTool => ({
  type: 'function',
  function: { name: tool.name, description: tool.description, parameters: tool.parameters },
});

/** An AI server that doesn't take tools answers a request with them with a client error. */
function refusedTools(error: unknown): boolean {
  const status = (error as { status?: number })?.status;
  return status === 400 || status === 404 || status === 422 || status === 501;
}

async function runTool(tools: readonly ReviewTool[], name: string, rawArgs: string, signal?: AbortSignal): Promise<unknown> {
  const tool = tools.find(candidate => candidate.name === name);
  if (!tool) return { error: `No tool named ${name}` };
  let args: Record<string, unknown> = {};
  try {
    const parsed = rawArgs ? JSON.parse(rawArgs) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
  } catch {
    return { error: 'The arguments were not valid JSON' };
  }
  try {
    const result = await tool.run(args, signal);
    console.log(`[ReviewAnalysis] lookup ${name} ${JSON.stringify(args).slice(0, 200)}`);
    return result;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(`[ReviewAnalysis] lookup ${name} failed:`, (error as Error).message);
    return musicBrainzBusy(error)
      ? { error: 'MusicBrainz is busy right now; do not look anything else up, answer from what you have.', busy: true }
      : { error: 'The lookup failed; answer from what you have.' };
  }
}

/**
 * Asks the AI connected in Settings one review question. With `tools`, the AI
 * may ask Aurora to run them (OpenAI-style tool calls, which LM Studio, Ollama
 * and OpenAI take) before it answers.
 */
async function askAi(
  prompt: string, outcomeIds: readonly string[], tools: readonly ReviewTool[], signal?: AbortSignal,
): Promise<ReviewAnalysis> {
  const { apiKey, baseUrl, modelName } = await getLlmConfig();
  if (isPlaceholderOpenAi(baseUrl, apiKey)) {
    throw new ReviewAnalysisError('No AI is set up. Add one in Settings → GenAI.', 409, REVIEW_ANALYSIS_NOT_CONFIGURED);
  }
  const openai = new OpenAI({ baseURL: baseUrl, apiKey, timeout: ANALYSIS_TIMEOUT_MS, maxRetries: 0 });
  const deadline = Date.now() + ANALYSIS_TIMEOUT_MS;
  let offered = [...tools];
  const firstMessage = (): ChatCompletionMessageParam => ({
    role: 'user', content: `${prompt}\n${TOOLS_NOTE(offered)}\n${ANSWER_FORMAT(outcomeIds)}`,
  });
  let messages: ChatCompletionMessageParam[] = [firstMessage()];
  let lookups = 0;
  let content: string | null | undefined;

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ReviewAnalysisError('The AI took too long. Try again.', 504);
    const lastRound = round === MAX_ROUNDS - 1 || lookups >= MAX_LOOKUPS;
    let message;
    try {
      const response = await openai.chat.completions.create({
        model: modelName,
        messages,
        ...(offered.length > 0 ? { tools: offered.map(toolSpec), tool_choice: lastRound ? 'none' as const : 'auto' as const } : {}),
      }, { signal, timeout: remaining });
      message = response.choices[0]?.message;
    } catch (error) {
      if (signal?.aborted) throw new ReviewAnalysisError('Cancelled', 499);
      if (offered.length > 0 && round === 0 && refusedTools(error)) {
        // This AI server or model takes no tools: the facts alone, as before.
        console.warn('[ReviewAnalysis] the AI took no tools, asking without them:', (error as Error).message);
        offered = [];
        messages = [firstMessage()];
        round = -1;
        continue;
      }
      console.warn('[ReviewAnalysis] the AI did not answer:', (error as Error).message);
      throw new ReviewAnalysisError('The AI did not answer. Try again.', 502);
    }
    const calls = message?.tool_calls?.filter(call => call.type === 'function') ?? [];
    if (calls.length === 0 || offered.length === 0) {
      content = message?.content;
      break;
    }
    messages.push({ role: 'assistant', content: message?.content ?? null, tool_calls: calls });
    for (const call of calls) {
      const result = lookups < MAX_LOOKUPS
        ? await runTool(offered, call.function.name, call.function.arguments, signal)
        : { error: 'No lookups left: answer now with what you have.' };
      lookups += 1;
      // MusicBrainz busy even after waiting: no more lookups this time.
      if ((result as { busy?: boolean })?.busy) lookups = MAX_LOOKUPS;
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 8000) });
    }
  }

  const answer = content ? parseReviewAnswer(content, outcomeIds) : null;
  if (!answer) {
    console.warn('[ReviewAnalysis] unreadable answer:', String(content || '').slice(0, 200));
    throw new ReviewAnalysisError("The AI's answer could not be read. Try again.", 502);
  }
  return answer;
}

// ── Remembered answers ──────────────────────────────────────────────────────

const answers = new Map<string, ReviewAnalysis>();

function remember(cacheKey: string, answer: ReviewAnalysis) {
  answers.delete(cacheKey);
  answers.set(cacheKey, answer);
  while (answers.size > CACHE_LIMIT) answers.delete(answers.keys().next().value as string);
}

/** For tests. */
export function forgetReviewAnalyses() {
  answers.clear();
}

// ── Artists ─────────────────────────────────────────────────────────────────

export interface ArtistFacts {
  id: string;
  disambiguation?: string | null;
  type?: string | null;
  area?: string | null;
  country?: string | null;
  begin?: string | null;
  end?: string | null;
  /** Member names, as cached from MusicBrainz. */
  members?: string[];
}

// A collaboration: an act of its own, made of artists who also stand alone
// (Macklemore & Ryan Lewis); its releases then also show on each person's page.
const COLLAB = 'a collaboration: an act with its own name made of these artists, kept as its own artist and also credited to each of them (MusicBrainz relates such an act to its people with "collaboration")';

const ARTIST_QUESTION: Record<ArtistReviewKind, string> = {
  'same-identity': 'These artist names differ only in spelling, accents, case or punctuation. Are they one artist (merge, keeping the name chosen) or different artists (keep apart)?',
  'same-musicbrainz': 'The music files give these artist names the same MusicBrainz artist id. Is it one artist under several names (merge, keeping the name chosen), or different artists that were tagged with one id by mistake (keep apart)?',
  'compound-credit': `This credit begins with the name of an artist who has tracks of their own. Is it only a credit for that artist with someone else (merge into the artist), ${COLLAB}, or an unrelated act of its own (keep apart)?`,
  'joined-credit': `This joined name leads tracks of its own, and each of its parts is an artist in the library. Is it one act with its own name (keep together), ${COLLAB}, or just several artists credited together (split)?`,
  'people-credit': `This comma-separated list is stored as one artist name. Is it one artist whose name has a comma (keep together), ${COLLAB}, or several people who should each get the credit (split)?`,
  'merged-collab': `This name was merged into one of its people earlier, before Aurora could keep collaborations. Is it ${COLLAB}, or only a credit for that person, to keep merged?`,
};

const releaseLine = (release: ReleasePreview) =>
  `${release.title}${release.year ? ` (${release.year})` : ''}, ${release.tracks} track${release.tracks === 1 ? '' : 's'}${release.change ? `, ${release.change === 'added' ? 'joins the page' : 'leaves the page'}` : ''}`;

function releasesText(label: string, releases: ReleasePreview[]): string | null {
  if (releases.length === 0) return null;
  const ordered = [...releases].sort((a, b) => Number(!!b.change) - Number(!!a.change));
  const shown = ordered.slice(0, RELEASES_IN_PROMPT).map(releaseLine).join('; ');
  const more = ordered.length > RELEASES_IN_PROMPT ? ` (and ${ordered.length - RELEASES_IN_PROMPT} more)` : '';
  return `${label}: ${shown}${more}`;
}

function pageText(page: ArtistPagePreview): string {
  if (page.status === 'removed') return `- "${page.name}": the page is removed`;
  if (page.status === 'unchanged') return `- "${page.name}": unchanged`;
  const parts = [
    page.ownTracks !== page.ownTracksBefore ? `own tracks ${page.ownTracksBefore} → ${page.ownTracks}` : null,
    releasesText('releases', page.releases.filter(release => release.change)),
    releasesText('appears on', page.appearances.filter(release => release.change)),
  ].filter(Boolean);
  return `- "${page.name}": ${parts.join('; ') || 'changes'}`;
}

function factsText(facts: ArtistFacts | undefined): string {
  if (!facts) return '';
  const lifeSpan = facts.begin || facts.end ? `active ${facts.begin || '?'}–${facts.end || ''}` : null;
  return [
    facts.type,
    facts.disambiguation ? `"${facts.disambiguation}"` : null,
    facts.area || facts.country,
    lifeSpan,
    facts.members && facts.members.length ? `members: ${facts.members.slice(0, 8).join(', ')}` : null,
  ].filter(Boolean).join('; ');
}

/** The question for the AI, from the entry, its preview and the cached facts. */
export function buildArtistReviewPrompt(entry: ArtistReviewEntry, preview: ArtistReviewPreview, facts: ArtistFacts[]): string {
  const factsById = new Map(facts.map(fact => [fact.id, fact]));
  // The pages as they are now: the outcome that changes nothing shows them whole.
  const restingOutcome = preview.outcomes.find(outcome => outcome.pages.every(page => page.status === 'unchanged'));
  const pageNow = (artistId: string) => restingOutcome?.pages.find(page => page.artistId === artistId);

  const artists = entry.artists.map(artist => {
    const known = factsText(factsById.get(artist.id));
    const now = pageNow(artist.id);
    const lines = [
      `- "${artist.name}": ${artist.trackCount} tracks, ${artist.albumCount} albums${artist.mbid ? `, MusicBrainz id ${artist.mbid}` : ', no MusicBrainz id'}${known ? `; MusicBrainz says: ${known}` : ''}`,
      now ? releasesText('  releases', now.releases) : null,
      now ? releasesText('  appears on', now.appearances) : null,
    ];
    return lines.filter(Boolean).join('\n');
  });

  const outcomes = entry.outcomes.map(outcome => {
    const pages = preview.outcomes.find(o => o.id === outcome.id)?.pages || [];
    return [`Outcome "${outcome.id}": ${outcome.label}`, ...pages.map(pageText)].join('\n');
  });

  return [
    'You help the owner of a music library decide how the library groups its artists. Each artist gets a page with their releases.',
    '',
    `Question: ${ARTIST_QUESTION[entry.kind]}`,
    `About: "${entry.subject}"${entry.splitInto?.length ? `; a split would credit ${entry.splitInto.map(name => `"${name}"`).join(', ')}` : ''}`,
    '',
    'The artists in the library:',
    ...artists,
    '',
    'The outcomes, and what each does to the artist pages:',
    ...outcomes,
  ].join('\n');
}

function memberNames(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((member: any) => (typeof member === 'string' ? member : member?.name)).filter((name: unknown): name is string => typeof name === 'string');
    }
  } catch { /* plain text */ }
  return [raw.trim().slice(0, 200)];
}

async function loadArtistFacts(ids: string[]): Promise<ArtistFacts[]> {
  const { initDB } = await import('../database');
  const db = await initDB();
  const { rows } = await db.query(
    `SELECT id, disambiguation, artist_type, area, country, lifespan_begin, lifespan_end, members
       FROM artists WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return rows.map((row: any) => ({
    id: String(row.id),
    disambiguation: row.disambiguation || null,
    type: row.artist_type || null,
    area: row.area || null,
    country: row.country || null,
    begin: row.lifespan_begin || null,
    end: row.lifespan_end || null,
    members: memberNames(row.members),
  }));
}

/**
 * Asks the AI about one artist question. 404 when the question is gone, 409
 * when it changed since the page loaded it (or no AI is set up), 502 when the
 * AI fails.
 */
export async function analyzeArtistReview(key: string, signature: string, signal?: AbortSignal): Promise<ReviewAnalysis> {
  const cacheKey = `artist\u0000${key}\u0000${signature}`;
  const known = answers.get(cacheKey);
  if (known) return known;

  const { getArtistReviewEntries, getArtistReviewPreview } = await import('../database');
  const entry = (await getArtistReviewEntries()).find(candidate => candidate.key === key);
  if (!entry) throw new ReviewAnalysisError('This question is no longer in the queue', 404);
  if (entry.signature !== signature) throw new ReviewAnalysisError('This question changed. Check again.', 409);
  const [preview, facts] = await Promise.all([getArtistReviewPreview(key), loadArtistFacts(entry.artists.map(a => a.id))]);
  if (!preview) throw new ReviewAnalysisError('This question is no longer in the queue', 404);

  const answer = await askAi(buildArtistReviewPrompt(entry, preview, facts), entry.outcomes.map(o => o.id), ARTIST_REVIEW_TOOLS, signal);
  remember(cacheKey, answer);
  return answer;
}
