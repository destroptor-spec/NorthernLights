import type { ArtistReviewEntry, ArtistReviewPreview } from '../../shared/artistReview';

const create = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create } } })));
const llmConfig = { apiKey: 'key', baseUrl: 'http://localhost:1234/v1', modelName: 'local-model' };
jest.mock('./llm.service', () => ({
  ...jest.requireActual('./llm.service'),
  getLlmConfig: jest.fn(async () => llmConfig),
}));
const query = jest.fn();
let entries: ArtistReviewEntry[] = [];
let preview: ArtistReviewPreview | null = null;
jest.mock('../database', () => ({
  initDB: jest.fn(async () => ({ query })),
  getArtistReviewEntries: jest.fn(async () => entries),
  getArtistReviewPreview: jest.fn(async () => preview),
}));

import {
  analyzeArtistReview, buildArtistReviewPrompt, forgetReviewAnalyses, parseReviewAnswer, ReviewAnalysisError,
} from './reviewAnalysis.service';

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
