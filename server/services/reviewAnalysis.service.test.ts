import type { ArtistReviewEntry, ArtistReviewPreview } from '../../shared/artistReview';

const create = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create } } })));
const llmConfig = { provider: 'openai-compatible', apiKey: 'key', baseUrl: 'http://localhost:1234/v1', modelName: 'local-model' };
jest.mock('./ai/config', () => ({
  ...jest.requireActual('./ai/config'),
  getLlmConfig: jest.fn(async () => jest.requireActual('./ai/config').makeLlmConfig('openai-compatible', { apiKey: llmConfig.apiKey, baseUrl: llmConfig.baseUrl, model: llmConfig.modelName })),
}));
const mbFetch = jest.fn();
jest.mock('./musicbrainz.service', () => ({ mbFetch: (...args: unknown[]) => mbFetch(...args) }));
const query = jest.fn();
let entries: ArtistReviewEntry[] = [];
let preview: ArtistReviewPreview | null = null;
const systemSettings = new Map<string, unknown>();
jest.mock('../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => systemSettings.get(key) ?? null),
  setSystemSetting: jest.fn(async (key: string, value: unknown) => { systemSettings.set(key, value); }),
  initDB: jest.fn(async () => ({ query })),
  getArtistReviewEntries: jest.fn(async () => entries),
  getArtistReviewPreview: jest.fn(async () => preview),
}));

import {
  analyzeArtistReview, buildArtistReviewPrompt, forgetReviewAnalyses, parseReviewAnswer, ReviewAnalysisError,
} from './reviewAnalysis.service';
import { forgetReviewToolResults, getMusicBrainzArtist } from './reviewTools';

const spelling: ArtistReviewEntry = {
  key: 'artist-identity:tiesto',
  signature: 'sig-1',
  kind: 'same-identity',
  subject: 'Tiësto',
  artists: [
    { id: 'a1', name: 'Tiësto', mbid: 'aabbccdd-0000-0000-0000-000000000001', imageUrl: null, trackCount: 40, albumCount: 5 },
    { id: 'a2', name: 'Tiesto', mbid: null, imageUrl: null, trackCount: 3, albumCount: 1 },
  ],
  totalTracks: 43,
  outcomes: [
    { id: 'merge:a1', kind: 'merge', label: 'Merge into Tiësto' },
    { id: 'merge:a2', kind: 'merge', label: 'Merge into Tiesto' },
    { id: 'keep-apart', kind: 'keep-apart', label: 'Keep apart' },
  ],
};

const release = (title: string, year: number, change: 'added' | 'removed' | null = null) => ({ albumId: title, title, year, tracks: 10, change });
const spellingPreview: ArtistReviewPreview = {
  key: spelling.key,
  outcomes: [
    {
      id: 'merge:a1',
      pages: [
        { name: 'Tiësto', artistId: 'a1', imageUrl: null, status: 'changed', ownTracks: 43, ownTracksBefore: 40, releases: [release('Elements of Life', 2007), release('Kaleidoscope', 2009, 'added')], appearances: [] },
        { name: 'Tiesto', artistId: 'a2', imageUrl: null, status: 'removed', ownTracks: 0, ownTracksBefore: 3, releases: [], appearances: [] },
      ],
    },
    { id: 'merge:a2', pages: [] },
    {
      id: 'keep-apart',
      pages: [
        { name: 'Tiësto', artistId: 'a1', imageUrl: null, status: 'unchanged', ownTracks: 40, ownTracksBefore: 40, releases: [release('Elements of Life', 2007)], appearances: [] },
        { name: 'Tiesto', artistId: 'a2', imageUrl: null, status: 'unchanged', ownTracks: 3, ownTracksBefore: 3, releases: [release('Kaleidoscope', 2009)], appearances: [] },
      ],
    },
  ],
};

const outcomeIds = spelling.outcomes.map(o => o.id);

describe('reading the AI answer', () => {
  it('takes an outcome the question has, its confidence and up to three reasons', () => {
    const answer = parseReviewAnswer('```json\n{"outcome":"merge:a1","confidence":"high","reasons":["Same DJ.","Accent dropped."," ","Four","Five"]}\n```', outcomeIds);
    expect(answer).toEqual({ outcomeId: 'merge:a1', confidence: 'high', reasons: ['Same DJ.', 'Accent dropped.', 'Four'] });
  });

  it('counts an outcome the question lacks as no answer, with low confidence', () => {
    expect(parseReviewAnswer('{"outcome":"merge:zzz","confidence":"high","reasons":["?"]}', outcomeIds))
      .toEqual({ outcomeId: null, confidence: 'low', reasons: ['?'] });
    expect(parseReviewAnswer('{"outcome":null,"confidence":"high","reasons":"Never heard of them."}', outcomeIds))
      .toEqual({ outcomeId: null, confidence: 'low', reasons: ['Never heard of them.'] });
  });

  it('gives null for text without JSON, and shortens long reasons', () => {
    expect(parseReviewAnswer('I think they are the same.', outcomeIds)).toBeNull();
    const long = parseReviewAnswer(JSON.stringify({ outcome: 'keep-apart', confidence: 'odd', reasons: ['x'.repeat(500)] }), outcomeIds)!;
    expect(long.confidence).toBe('low');
    expect(long.reasons[0].length).toBe(240);
  });
});

describe('the question for the AI', () => {
  it('names the question, the artists with their facts and releases, and what each outcome does', () => {
    const prompt = buildArtistReviewPrompt(spelling, spellingPreview, [
      { id: 'a1', type: 'Person', disambiguation: 'Dutch DJ', country: 'NL', begin: '1969', members: [] },
    ]);
    expect(prompt).toContain('differ only in spelling');
    expect(prompt).toContain('"Tiësto": 40 tracks, 5 albums, MusicBrainz id aabbccdd-0000-0000-0000-000000000001; MusicBrainz says: Person; "Dutch DJ"; NL; active 1969–');
    expect(prompt).toContain('"Tiesto": 3 tracks, 1 albums, no MusicBrainz id');
    expect(prompt).toContain('releases: Kaleidoscope (2009), 10 tracks');
    expect(prompt).toContain('Outcome "merge:a1": Merge into Tiësto');
    expect(prompt).toContain('- "Tiesto": the page is removed');
    expect(prompt).toContain('own tracks 40 → 43; releases: Kaleidoscope (2009), 10 tracks, joins the page');
  });
});

describe('analyzeArtistReview', () => {
  beforeEach(() => {
    forgetReviewAnalyses();
    forgetReviewToolResults();
    mbFetch.mockReset();
    create.mockReset();
    query.mockReset().mockResolvedValue({ rows: [{ id: 'a1', artist_type: 'Person', members: '[{"name":"X"}]' }] });
    entries = [spelling];
    preview = spellingPreview;
    llmConfig.apiKey = 'key';
    llmConfig.baseUrl = 'http://localhost:1234/v1';
  });

  it("asks the AI once per question and signature, with the question's outcome ids", async () => {
    create.mockResolvedValue({ choices: [{ message: { content: '{"outcome":"merge:a1","confidence":"medium","reasons":["Same artist."]}' } }] });
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toEqual({ outcomeId: 'merge:a1', confidence: 'medium', reasons: ['Same artist.'] });
    await analyzeArtistReview(spelling.key, 'sig-1');
    expect(create).toHaveBeenCalledTimes(1);
    const prompt = create.mock.calls[0][0].messages[0].content as string;
    expect(prompt).toContain('"merge:a1", "merge:a2", "keep-apart" or null');
    expect(prompt).toContain('members: X');

    // "Analyze again": asked afresh, and the new answer is the one remembered.
    create.mockResolvedValue({ choices: [{ message: { content: '{"outcome":"keep-apart","confidence":"low","reasons":["Two people."]}' } }] });
    await expect(analyzeArtistReview(spelling.key, 'sig-1', undefined, { fresh: true })).resolves.toMatchObject({ outcomeId: 'keep-apart' });
    expect(create).toHaveBeenCalledTimes(2);
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'keep-apart' });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('refuses a question that changed or is gone, and says when no AI is set up', async () => {
    await expect(analyzeArtistReview(spelling.key, 'old')).rejects.toMatchObject({ status: 409 });
    await expect(analyzeArtistReview('gone', 'sig-1')).rejects.toMatchObject({ status: 404 });
    llmConfig.apiKey = 'dummy-key';
    llmConfig.baseUrl = 'https://api.openai.com/v1';
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).rejects.toMatchObject({ status: 409, code: 'AI_NOT_CONFIGURED' });
    expect(create).not.toHaveBeenCalled();
  });

  it('says so when the AI fails or answers unreadably, and remembers nothing then', async () => {
    create.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).rejects.toBeInstanceOf(ReviewAnalysisError);
    create.mockResolvedValueOnce({ choices: [{ message: { content: 'They look alike to me.' } }] });
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).rejects.toMatchObject({ status: 502 });
    create.mockResolvedValueOnce({ choices: [{ message: { content: '{"outcome":"keep-apart","confidence":"low","reasons":["Unsure."]}' } }] });
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'keep-apart' });
  });
});

const answer = (content: string) => ({ choices: [{ message: { role: 'assistant', content } }] });
const toolCall = (id: string, name: string, args: Record<string, unknown>) =>
  ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });

describe('lookups the AI asks Aurora for', () => {
  beforeEach(() => {
    forgetReviewAnalyses();
    forgetReviewToolResults();
    mbFetch.mockReset();
    create.mockReset();
    query.mockReset().mockResolvedValue({ rows: [] });
    entries = [spelling];
    preview = spellingPreview;
    llmConfig.apiKey = 'key';
    llmConfig.baseUrl = 'http://localhost:1234/v1';
    systemSettings.clear();
  });

  it('offers only the tools the admin left on, and none to a model known not to call tools', async () => {
    const offered = () => (create.mock.calls.at(-1)![0].tools ?? []).map((tool: any) => tool.function.name);
    create.mockResolvedValue(answer('{"outcome":null,"confidence":"low","reasons":["Unsure."]}'));

    systemSettings.set('aiTools', { reviewAnalysis: ['get_musicbrainz_artist'] });
    await analyzeArtistReview(spelling.key, 'sig-1');
    expect(offered()).toEqual(['get_musicbrainz_artist']);

    forgetReviewAnalyses();
    systemSettings.set('aiTools', { reviewAnalysis: [] });
    await analyzeArtistReview(spelling.key, 'sig-1');
    expect(create.mock.calls.at(-1)![0].tools).toBeUndefined();
    expect(create.mock.calls.at(-1)![0].messages[0].content).not.toContain('lookups');

    forgetReviewAnalyses();
    systemSettings.delete('aiTools');
    const { configKey } = jest.requireActual('./ai/index') as typeof import('./ai/index');
    systemSettings.set('llmToolSupport', { config: configKey(jest.requireActual('./ai/config').makeLlmConfig('openai-compatible', { apiKey: llmConfig.apiKey, baseUrl: llmConfig.baseUrl, model: llmConfig.modelName })), tools: 'unsupported', checkedAt: 'now' });
    await analyzeArtistReview(spelling.key, 'sig-1');
    expect(create.mock.calls.at(-1)![0].tools).toBeUndefined();
  });

  it('offers the MusicBrainz tools, runs the one asked for, and hands its result back', async () => {
    mbFetch.mockResolvedValue({ artists: [{ id: 'aabbccdd-0000-0000-0000-000000000001', name: 'Tiësto', score: 100, type: 'Person', country: 'NL', aliases: [{ name: 'Tiesto' }] }] });
    create
      .mockResolvedValueOnce(toolCall('c1', 'search_musicbrainz_artists', { name: 'Tiesto' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"high","reasons":["MusicBrainz lists Tiesto as an alias of Tiësto."]}'));

    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'merge:a1', confidence: 'high' });

    const first = create.mock.calls[0][0];
    expect(first.tools.map((tool: any) => tool.function.name)).toEqual(['search_musicbrainz_artists', 'get_musicbrainz_artist']);
    expect(first.tool_choice).toBe('auto');
    expect(first.messages[0].content).toContain('at most 4 lookups');
    expect(String(mbFetch.mock.calls[0][0])).toBe('https://musicbrainz.org/ws/2/artist/?query=artist%3A%22Tiesto%22&limit=5&fmt=json');
    const second = create.mock.calls[1][0];
    expect(second.messages[1]).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'c1' }] });
    expect(second.messages[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
    expect(JSON.parse(second.messages[2].content).artists[0]).toMatchObject({ name: 'Tiësto', aliases: ['Tiesto'] });
  });

  it('asks again without tools when the AI server refuses them', async () => {
    create
      .mockRejectedValueOnce(Object.assign(new Error('tools are not supported'), { status: 400 }))
      .mockResolvedValueOnce(answer('{"outcome":"keep-apart","confidence":"low","reasons":["Not sure."]}'));
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'keep-apart' });
    expect(create.mock.calls[1][0].tools).toBeUndefined();
    expect(create.mock.calls[1][0].messages).toHaveLength(1);
    expect(create.mock.calls[1][0].messages[0].content).not.toContain('lookups');
  });

  it('stops lookups after four and then asks for the answer', async () => {
    mbFetch.mockResolvedValue({ artists: [] });
    for (let i = 0; i < 5; i += 1) create.mockResolvedValueOnce(toolCall(`c${i}`, 'search_musicbrainz_artists', { name: `Name ${i}` }));
    create.mockResolvedValueOnce(answer('{"outcome":null,"confidence":"low","reasons":["Nothing found."]}'));
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: null });
    expect(mbFetch).toHaveBeenCalledTimes(4);
    expect(create.mock.calls[4][0].tool_choice).toBe('none');
    const lastTool = create.mock.calls[5][0].messages.at(-1);
    expect(JSON.parse(lastTool.content)).toEqual({ error: 'No lookups left: answer now with what you have.' });
  });

  it('a lookup that fails is reported to the AI, which still answers', async () => {
    mbFetch.mockRejectedValue(new Error('503'));
    create
      .mockResolvedValueOnce(toolCall('c1', 'search_musicbrainz_artists', { name: 'Tiesto' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"medium","reasons":["Same spelling without the accent."]}'));
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'merge:a1' });
    expect(JSON.parse(create.mock.calls[1][0].messages[2].content)).toEqual({ error: 'The lookup failed; answer from what you have.' });
  });
});

describe('the MusicBrainz artist tool', () => {
  beforeEach(() => { forgetReviewToolResults(); mbFetch.mockReset(); });

  it('asks only for a real id, keeps the artist relations, and remembers the answer', async () => {
    await expect(getMusicBrainzArtist.run({ id: 'not-an-id' })).resolves.toEqual({ error: 'id must be a MusicBrainz artist id (a UUID)' });
    expect(mbFetch).not.toHaveBeenCalled();
    mbFetch.mockResolvedValue({
      id: 'aabbccdd-0000-0000-0000-000000000002', name: 'Grandmaster Flash and the Furious Five', type: 'Group',
      'life-span': { begin: '1978', end: '1988', ended: true },
      relations: [
        { 'target-type': 'artist', type: 'member of band', direction: 'backward', artist: { id: 'x', name: 'Grandmaster Flash' }, begin: '1978' },
        { 'target-type': 'url', type: 'wikidata', url: { resource: 'https://www.wikidata.org/wiki/Q1' } },
      ],
    });
    const artist = await getMusicBrainzArtist.run({ id: 'AABBCCDD-0000-0000-0000-000000000002' });
    expect(artist).toEqual({
      id: 'aabbccdd-0000-0000-0000-000000000002', name: 'Grandmaster Flash and the Furious Five', type: 'Group', lifeSpan: '1978–1988',
      relations: [{ type: 'member of band', direction: 'backward', artist: 'Grandmaster Flash', artistId: 'x', period: '1978–' }],
    });
    await getMusicBrainzArtist.run({ id: 'aabbccdd-0000-0000-0000-000000000002' });
    expect(mbFetch).toHaveBeenCalledTimes(1);
    expect(String(mbFetch.mock.calls[0][0])).toContain('/artist/AABBCCDD-0000-0000-0000-000000000002?inc=aliases+artist-rels&fmt=json');
  });
});

describe('when MusicBrainz is busy', () => {
  beforeEach(() => {
    forgetReviewAnalyses();
    forgetReviewToolResults();
    mbFetch.mockReset();
    create.mockReset();
    query.mockReset().mockResolvedValue({ rows: [] });
    entries = [spelling];
    preview = spellingPreview;
    llmConfig.apiKey = 'key';
    llmConfig.baseUrl = 'http://localhost:1234/v1';
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it('a lookup waits and asks again', async () => {
    mbFetch
      .mockRejectedValueOnce(new Error('MusicBrainz HTTP 503'))
      .mockResolvedValueOnce({ artists: [{ id: 'aabbccdd-0000-0000-0000-000000000001', name: 'Tiësto' }] });
    create
      .mockResolvedValueOnce(toolCall('c1', 'search_musicbrainz_artists', { name: 'Tiesto' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"high","reasons":["Found it."]}'));
    const result = analyzeArtistReview(spelling.key, 'sig-1');
    await jest.advanceTimersByTimeAsync(2000);
    await expect(result).resolves.toMatchObject({ outcomeId: 'merge:a1' });
    expect(mbFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(create.mock.calls[1][0].messages[2].content).artists[0].name).toBe('Tiësto');
  });

  it('still busy after two waits: the AI is told, and no more lookups are made', async () => {
    mbFetch.mockRejectedValue(new Error('MusicBrainz HTTP 503'));
    create
      .mockResolvedValueOnce(toolCall('c1', 'search_musicbrainz_artists', { name: 'Tiesto' }))
      .mockResolvedValueOnce(toolCall('c2', 'search_musicbrainz_artists', { name: 'Tiësto' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"medium","reasons":["Same name without the accent."]}'));
    const result = analyzeArtistReview(spelling.key, 'sig-1');
    await jest.advanceTimersByTimeAsync(7000);
    await expect(result).resolves.toMatchObject({ outcomeId: 'merge:a1' });
    expect(mbFetch).toHaveBeenCalledTimes(3);
    expect(JSON.parse(create.mock.calls[1][0].messages[2].content).error).toMatch(/MusicBrainz is busy/);
    expect(create.mock.calls[1][0].tool_choice).toBe('none');
  });
});
