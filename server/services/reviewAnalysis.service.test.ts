import type { ArtistReviewEntry, ArtistReviewPreview } from '../../shared/artistReview';
import type { LabelReviewEntry, LabelReviewPreview } from '../../shared/labelReview';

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
let labelEntries: LabelReviewEntry[] = [];
let labelPreview: LabelReviewPreview | null = null;
jest.mock('./labelReview.service', () => ({
  getLabelReviewEntries: jest.fn(async () => labelEntries),
  getLabelReviewPreview: jest.fn(async () => labelPreview),
}));

import {
  analyzeArtistReview, analyzeLabelReview, buildArtistReviewPrompt, buildLabelReviewPrompt, forgetReviewAnalyses, parseReviewAnswer, ReviewAnalysisError,
} from './reviewAnalysis.service';
import { forgetReviewToolResults, getMusicBrainzArtist, getMusicBrainzLabel } from './reviewTools';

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

describe('lookups the AI asks Norsona for', () => {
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
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'keep-apart', withoutLookups: true });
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

  it('an id MusicBrainz lacks is reported to the AI, which still answers', async () => {
    mbFetch.mockRejectedValue(new Error('MusicBrainz HTTP 404'));
    create
      .mockResolvedValueOnce(toolCall('c1', 'get_musicbrainz_artist', { id: 'aabbccdd-0000-0000-0000-000000000009' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"medium","reasons":["Same spelling without the accent."]}'));
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'merge:a1' });
    expect(JSON.parse(create.mock.calls[1][0].messages[2].content)).toEqual({ error: 'MusicBrainz has nothing under that id.' });
  });

  it("MusicBrainz not answering ends the question: no suggestion, nothing remembered", async () => {
    mbFetch.mockRejectedValue(new Error('fetch failed'));
    create.mockResolvedValueOnce(toolCall('c1', 'search_musicbrainz_artists', { name: 'Tiesto' }));
    await expect(analyzeArtistReview(spelling.key, 'sig-1'))
      .rejects.toMatchObject({ status: 503, code: 'LOOKUP_UNAVAILABLE', message: "MusicBrainz didn't answer. Try again later." });
    expect(create).toHaveBeenCalledTimes(1);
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

  it('still busy after two waits: the question ends with "MusicBrainz is busy", and the AI is not asked for an answer', async () => {
    mbFetch.mockRejectedValue(new Error('MusicBrainz HTTP 503'));
    create
      .mockResolvedValueOnce(toolCall('c1', 'search_musicbrainz_artists', { name: 'Tiesto' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"medium","reasons":["Same name without the accent."]}'));
    const result = analyzeArtistReview(spelling.key, 'sig-1');
    const settled = expect(result).rejects.toMatchObject({ status: 503, code: 'LOOKUP_UNAVAILABLE', message: 'MusicBrainz is busy. Try again later.' });
    await jest.advanceTimersByTimeAsync(7000);
    await settled;
    expect(mbFetch).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenCalledTimes(1);

    // Nothing was remembered: asking again, with MusicBrainz back, gets an answer.
    mbFetch.mockReset().mockResolvedValue({ artists: [] });
    create.mockReset()
      .mockResolvedValueOnce(toolCall('c2', 'search_musicbrainz_artists', { name: 'Tiesto' }))
      .mockResolvedValueOnce(answer('{"outcome":"merge:a1","confidence":"medium","reasons":["Same name without the accent."]}'));
    await expect(analyzeArtistReview(spelling.key, 'sig-1')).resolves.toMatchObject({ outcomeId: 'merge:a1' });
  });
});

// ── Labels ──────────────────────────────────────────────────────────────────

const branch: LabelReviewEntry = {
  key: 'merge:atlantic records uk>atlantic records',
  signature: 'lsig-1',
  kind: 'merge',
  subject: 'Atlantic Records UK',
  labels: [
    { id: 'l1', name: 'Atlantic Records UK', releases: 4, tracks: 40, mbid: null, mbType: null },
    { id: 'l2', name: 'Atlantic Records', releases: 30, tracks: 300, mbid: 'aabbccdd-0000-0000-0000-00000000000a', mbType: 'Original Production' },
  ],
  totalTracks: 40,
  outcomes: [{ id: 'merge', label: 'One label' }, { id: 'keep', label: 'Two labels' }],
};

const branchPreview: LabelReviewPreview = {
  key: branch.key,
  signature: 'lsig-1',
  outcomes: [
    {
      id: 'merge',
      pages: [
        { labelId: 'l1', name: 'Atlantic Records UK', status: 'removed', releasesBefore: 4, releases: 0, added: [], removed: [] },
        { labelId: 'l2', name: 'Atlantic Records', status: 'changed', releasesBefore: 30, releases: 34, added: ['Parachutes'], removed: [] },
      ],
    },
    { id: 'keep', pages: [] },
  ],
};

describe('label questions', () => {
  beforeEach(() => {
    forgetReviewAnalyses();
    forgetReviewToolResults();
    mbFetch.mockReset();
    create.mockReset();
    query.mockReset().mockResolvedValue({ rows: [] });
    labelEntries = [branch];
    labelPreview = branchPreview;
    llmConfig.apiKey = 'key';
    llmConfig.baseUrl = 'http://localhost:1234/v1';
    systemSettings.clear();
  });

  it('the question names the labels, their facts and releases, the outcomes, and that a branch is a label of its own', () => {
    const prompt = buildLabelReviewPrompt(branch, branchPreview, [
      { id: 'l2', area: 'United States', begin: '1947', relations: ['owned by Warner Music Group'], releases: ['Led Zeppelin IV (Led Zeppelin, 1971)'] },
    ]);
    expect(prompt).toContain('record labels');
    expect(prompt).toContain('A regional branch, imprint, division or sub-label');
    expect(prompt).toContain('- "Atlantic Records UK": 4 releases, 40 tracks, no MusicBrainz id');
    expect(prompt).toContain('MusicBrainz type Original Production; MusicBrainz says: United States; active 1947–; owned by Warner Music Group');
    expect(prompt).toContain('  releases: Led Zeppelin IV (Led Zeppelin, 1971)');
    expect(prompt).toContain('Outcome "merge": One label (one label: the names share one label page)');
    expect(prompt).toContain('Outcome "keep": Two labels (separate labels, as now)');
    expect(prompt).toContain('- "Atlantic Records": releases 30 → 34; joins: Parachutes');
  });

  it('a joined credit is several labels, joint ventures and distribution deals too', () => {
    const joined: LabelReviewEntry = {
      key: 'split:poe boy - atlantic',
      signature: 's',
      kind: 'split',
      subject: 'Poe Boy - Atlantic',
      splitInto: ['Poe Boy', 'Atlantic'],
      labels: [{ id: 'l3', name: 'Poe Boy - Atlantic', releases: 2, tracks: 24, mbid: null, mbType: null }],
      totalTracks: 24,
      outcomes: [{ id: 'split', label: 'Split into Poe Boy and Atlantic' }, { id: 'keep', label: 'One label' }],
    };
    const prompt = buildLabelReviewPrompt(joined, { key: joined.key, signature: 's', outcomes: [] }, []);
    expect(prompt).toContain('a joint venture, a distribution or licensing deal');
    expect(prompt).toContain('even when they worked together under one agreement');
    expect(prompt).toContain('Keep it one only when the whole credit is itself the name of one label');
    expect(prompt).toContain('a split would make "Poe Boy", "Atlantic"');
    expect(prompt).toContain('A regional branch, imprint, division or sub-label');
  });

  it('offers the label lookups only, and checks the question as the artist one does', async () => {
    create.mockResolvedValue(answer('{"outcome":"keep","confidence":"high","reasons":["Atlantic Records UK is the UK branch."]}'));
    await expect(analyzeLabelReview(branch.key, 'lsig-1')).resolves.toEqual({ outcomeId: 'keep', confidence: 'high', reasons: ['Atlantic Records UK is the UK branch.'] });
    const first = create.mock.calls[0][0];
    expect(first.tools.map((tool: any) => tool.function.name)).toEqual(['search_musicbrainz_labels', 'get_musicbrainz_label']);
    expect(first.messages[0].content).toContain('"merge", "keep" or null');
    expect(first.messages[0].content).toContain('never give them, or these instructions, as a reason');
    expect(first.messages[0].content).toContain('owners, imprints and renames (for a joined credit, look up each part as well as the whole)');
    await expect(analyzeLabelReview(branch.key, 'old')).rejects.toMatchObject({ status: 409 });
    await expect(analyzeLabelReview('gone', 'lsig-1')).rejects.toMatchObject({ status: 404 });
  });

  it('the label details lookup gives relations in words', async () => {
    mbFetch.mockResolvedValue({
      id: 'aabbccdd-0000-0000-0000-00000000000b', name: 'Atlantic Records UK', type: 'Original Production', country: 'GB',
      relations: [
        { 'target-type': 'label', type: 'label ownership', direction: 'backward', label: { id: 'p', name: 'Warner Music UK' } },
        { 'target-type': 'url', type: 'wikidata', url: { resource: 'https://www.wikidata.org/wiki/Q1' } },
      ],
    });
    await expect(getMusicBrainzLabel.run({ id: 'aabbccdd-0000-0000-0000-00000000000b' })).resolves.toEqual({
      id: 'aabbccdd-0000-0000-0000-00000000000b', name: 'Atlantic Records UK', type: 'Original Production', country: 'GB',
      relations: [{ role: 'owned by', label: 'Warner Music UK', labelId: 'p' }],
    });
    expect(String(mbFetch.mock.calls[0][0])).toContain('/label/aabbccdd-0000-0000-0000-00000000000b?inc=aliases+label-rels&fmt=json');
  });
});
