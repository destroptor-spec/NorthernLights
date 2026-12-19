/**
 * @jest-environment node
 *
 * The AI layer (#323): the provider from the settings, the connection test,
 * whether the model takes tools, and that only adapters use a vendor SDK.
 */
import fs from 'fs';
import path from 'path';

const create = jest.fn();
const list = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create } }, models: { list } })));
const settings = new Map<string, string>();
jest.mock('../../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => settings.get(key) ?? null),
  setSystemSetting: jest.fn(async (key: string, value: string) => { settings.set(key, value); }),
}));

import { AiError, askAiText, extractJson, getAiProvider, getToolSupport, makeLlmConfig, testAiConnection, type LlmConfig } from './index';

const openAi = (modelName: string): LlmConfig => makeLlmConfig('openai-compatible', { apiKey: 'key-123456', baseUrl: 'http://localhost:1234/v1', model: modelName });
const saved = openAi('qwen');
const save = (config = saved) => {
  settings.set('llmApiKey', config.apiKey);
  settings.set('llmBaseUrl', config.baseUrl);
  settings.set('llmModelName', config.modelName);
};
const text = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }] });
const toolCall = () => ({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'p', type: 'function', function: { name: 'aurora_ping', arguments: '{"word":"aurora"}' } }] } }] });

beforeEach(() => {
  settings.clear();
  create.mockReset();
  list.mockReset();
  delete process.env.LLM_API_KEY;
  delete process.env.LLM_BASE_URL;
  delete process.env.LLM_MODEL_NAME;
});

describe('the configured AI', () => {
  it('is none while only the placeholder OpenAI address and key are set', async () => {
    await expect(getAiProvider()).resolves.toBeNull();
    await expect(askAiText('Hi')).rejects.toMatchObject({ code: 'not-configured' });
  });

  it('comes from the settings, else .env, and answers one question', async () => {
    process.env.LLM_BASE_URL = 'http://ollama:11434/v1';
    process.env.LLM_MODEL_NAME = 'llama3';
    const fromEnv = await getAiProvider();
    expect(fromEnv).toMatchObject({ id: 'openai-compatible', model: 'llama3' });
    save();
    create.mockResolvedValue(text('Hello'));
    await expect(askAiText('Hi', { system: 'Be brief.' })).resolves.toBe('Hello');
    expect(create.mock.calls[0][0]).toMatchObject({ model: 'qwen', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }] });
  });
});

describe('the connection test', () => {
  it('without a model only lists the models', async () => {
    list.mockResolvedValue({ data: [{ id: 'qwen' }] });
    await expect(testAiConnection(openAi(''))).resolves.toEqual({ models: ['qwen'], generation: null, tools: null });
    expect(create).not.toHaveBeenCalled();
  });

  it('with a model asks one question, tries one tool call, and remembers the result for the saved settings', async () => {
    save();
    list.mockResolvedValue({ data: [{ id: 'qwen' }] });
    create.mockResolvedValueOnce(text('OK')).mockResolvedValueOnce(toolCall());
    expect(await getToolSupport()).toBe('untested');
    await expect(testAiConnection(saved)).resolves.toEqual({ models: ['qwen'], generation: 'ok', tools: 'supported' });
    expect(create.mock.calls[1][0].tools[0].function.name).toBe('aurora_ping');
    expect(await getToolSupport()).toBe('supported');
    expect(JSON.stringify(settings.get('llmToolSupport'))).not.toContain(saved.apiKey);

    // Another model: unknown until tested.
    settings.set('llmModelName', 'other');
    expect(await getToolSupport()).toBe('untested');
  });

  it('a model that answers in text, or a server that refuses tools, takes none', async () => {
    save();
    list.mockResolvedValue({ data: [] });
    create.mockResolvedValueOnce(text('OK')).mockResolvedValueOnce(text('pong'));
    await expect(testAiConnection(saved)).resolves.toMatchObject({ tools: 'unsupported' });
    create.mockResolvedValueOnce(text('OK')).mockRejectedValueOnce(Object.assign(new Error('tools not supported'), { status: 400 }));
    await expect(testAiConnection(saved)).resolves.toMatchObject({ tools: 'unsupported' });
    expect(await getToolSupport()).toBe('unsupported');
  });

  it('does not remember a result for settings that are not saved', async () => {
    save();
    list.mockResolvedValue({ data: [] });
    create.mockResolvedValueOnce(text('OK')).mockResolvedValueOnce(toolCall());
    await testAiConnection(openAi('unsaved'));
    expect(settings.has('llmToolSupport')).toBe(false);
  });

  it('fails with a typed error when the model does not answer', async () => {
    list.mockResolvedValue({ data: [] });
    create.mockRejectedValue(Object.assign(new Error('The model `qwen` does not exist'), { status: 404 }));
    const thrown = await testAiConnection(saved).catch((error) => error);
    expect(thrown).toBeInstanceOf(AiError);
    expect(thrown.code).toBe('model-unavailable');
  });
});

describe('structured answers', () => {
  it('reads JSON from a clean answer, a fenced one or one with words around it, and null otherwise', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('Sure! {"a":3} Hope it helps.')).toEqual({ a: 3 });
    expect(extractJson('No JSON here')).toBeNull();
    expect(extractJson('{"a": broken')).toBeNull();
  });
});

describe('vendor SDKs', () => {
  it('are imported only by the adapters in services/ai', () => {
    const root = path.resolve(__dirname, '../..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
        if (!/\.ts$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) continue;
        if (full.startsWith(path.join(root, 'services', 'ai') + path.sep)) continue;
        if (/from ['"](openai|@anthropic-ai\/sdk|@google\/genai|@google\/generative-ai|ollama)['"/]/.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(root, full));
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
