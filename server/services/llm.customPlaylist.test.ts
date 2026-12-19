/**
 * @jest-environment node
 *
 * Generate a Playlist with and without tools (#325): with none on, the AI
 * is asked exactly as before (one question, no tools, the same prompt);
 * with tools on, it may look things up and answer with ids and tags.
 */
import fs from 'fs';
import path from 'path';

const create = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create } } })));
jest.mock('./ai/config', () => ({
  ...jest.requireActual('./ai/config'),
  getLlmConfig: jest.fn(async () => jest.requireActual('./ai/config').makeLlmConfig('openai-compatible', { apiKey: 'k', baseUrl: 'http://localhost:1234/v1', model: 'm' })),
}));
jest.mock('../database', () => ({ initDB: jest.fn(async () => ({})) }));
jest.mock('./genreTaxonomy/paths', () => ({ getStyleVocabulary: jest.fn(async () => ['Jazz', 'Vocal Jazz']) }));
const enabled = jest.fn();
jest.mock('./ai/registry', () => ({ getEnabledTools: (...args: unknown[]) => enabled(...args) }));

import { generateCustomPlaylist } from './llm.service';

const recipe = (extra: Record<string, unknown> = {}) => JSON.stringify({
  section: 'Custom', title: 'Snow', description: 'd', target_genres: ['Vocal Jazz'], banned_genres: [], focus: 0.6,
  target_vector: [0.3, 0.5, 0.2, 0.7, 0.2, 0.8, 0.3, 0.4], ...extra,
});
const answer = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }] });
const toolCall = (name: string, args: object) => ({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });

beforeEach(() => { create.mockReset(); enabled.mockReset(); });

it('without tools asks one question, with the same prompt as before', async () => {
  enabled.mockResolvedValue([]);
  create.mockResolvedValue(answer(recipe()));
  await expect(generateCustomPlaylist('Christmas jazz')).resolves.toMatchObject({ title: 'Snow' });
  expect(create).toHaveBeenCalledTimes(1);
  const body = create.mock.calls[0][0];
  expect(body.tools).toBeUndefined();
  // The prompt, rebuilt from main's llm.service.ts with the same inputs, is unchanged.
  const before = fs.readFileSync(path.join(__dirname, '__fixtures__', 'customPlaylistPrompt.txt'), 'utf8');
  expect(body.messages).toEqual([{ role: 'user', content: before }]);
});

it('with tools offers them, hands the tools the listener and length, and keeps the ids in the recipe', async () => {
  const run = jest.fn(async () => ({ artists: [{ id: 'a1', name: 'Crooner' }] }));
  enabled.mockResolvedValue([{ name: 'search_library', description: 'd', parameters: { type: 'object' }, run }]);
  create
    .mockResolvedValueOnce(toolCall('search_library', { query: 'Crooner' }))
    .mockResolvedValueOnce(answer(recipe({ seed_artists: ['a1'], required_tags: ['christmas'] })));
  const concept = await generateCustomPlaylist('Christmas jazz like Crooner', { userId: 'u1', playlistLength: 15 });
  expect(concept).toMatchObject({ seed_artists: ['a1'], required_tags: ['christmas'] });
  expect(create.mock.calls[0][0].tools.map((t: any) => t.function.name)).toEqual(['search_library']);
  expect(create.mock.calls[0][0].messages[0].content).toContain('"required_tags"');
  expect(run).toHaveBeenCalledWith({ query: 'Crooner' }, undefined, { userId: 'u1', playlistLength: 15 });
});

it('a server that refuses tools gets the plain prompt', async () => {
  enabled.mockResolvedValue([{ name: 'search_library', description: 'd', parameters: { type: 'object' }, run: jest.fn() }]);
  create
    .mockRejectedValueOnce(Object.assign(new Error('tools not supported'), { status: 400 }))
    .mockResolvedValueOnce(answer(recipe()));
  await expect(generateCustomPlaylist('Christmas jazz')).resolves.toMatchObject({ title: 'Snow' });
  const before = fs.readFileSync(path.join(__dirname, '__fixtures__', 'customPlaylistPrompt.txt'), 'utf8');
  expect(create.mock.calls[1][0].messages[0].content).toBe(before);
});
