/**
 * @jest-environment node
 *
 * The AI layer (#323): the provider from the settings, the connection test,
 * whether the model takes tools, and that only adapters use a vendor SDK.
 */
import fs from 'fs';
import path from 'path';

const create = jest.fn();
const respond = jest.fn();
const list = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create } }, responses: { create: respond }, models: { list } })));
const settings = new Map<string, string>();
jest.mock('../../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => settings.get(key) ?? null),
  setSystemSetting: jest.fn(async (key: string, value: string) => { settings.set(key, value); }),
}));

import { AiError, askAiText, createAiProvider, extractJson, getAiProvider, getToolSupport, makeLlmConfig, testAiConnection, type LlmConfig } from './index';

const openAi = (modelName: string): LlmConfig => makeLlmConfig('openai-compatible', { apiKey: 'key-123456', baseUrl: 'http://localhost:1234/v1', model: modelName });
const saved = openAi('qwen');
const save = (config = saved) => {
  settings.set('llmApiKey', config.apiKey);
  settings.set('llmBaseUrl', config.baseUrl);
  settings.set('llmModelName', config.modelName);
};
const text = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }] });
const toolCall = () => ({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'p', type: 'function', function: { name: 'norsona_ping', arguments: '{"word":"norsona"}' } }] } }] });

beforeEach(() => {
  settings.clear();
  create.mockReset();
  respond.mockReset();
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
    await expect(testAiConnection(openAi(''))).resolves.toEqual({ models: ['qwen'], generation: null, tools: null, toolsReason: null });
    expect(create).not.toHaveBeenCalled();
  });

  it('with a model asks one question, tries one tool call, and remembers the result for the saved settings', async () => {
    save();
    list.mockResolvedValue({ data: [{ id: 'qwen' }] });
    create.mockResolvedValueOnce(text('OK')).mockResolvedValueOnce(toolCall());
    expect(await getToolSupport()).toBe('untested');
    await expect(testAiConnection(saved)).resolves.toEqual({ models: ['qwen'], generation: 'ok', tools: 'supported', toolsReason: null });
    expect(create.mock.calls[1][0].tools[0].function.name).toBe('norsona_ping');
    expect(await getToolSupport()).toBe('supported');
    expect(JSON.stringify(settings.get('llmToolSupport'))).not.toContain(saved.apiKey);

    // Another model: unknown until tested.
    settings.set('llmModelName', 'other');
    expect(await getToolSupport()).toBe('untested');
  });

  it('a model that answers in text, or a server that refuses tools, takes none', async () => {
    save();
    list.mockResolvedValue({ data: [] });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    create.mockResolvedValueOnce(text('OK')).mockResolvedValueOnce(text('pong'));
    await expect(testAiConnection(saved)).resolves.toMatchObject({ tools: 'unsupported', toolsReason: 'It answered in text instead of calling the test tool.' });
    create.mockResolvedValueOnce(text('OK')).mockRejectedValueOnce(Object.assign(new Error('tools not supported'), { status: 400 }));
    // The reason is the server's own message, on screen and in the log.
    await expect(testAiConnection(saved)).resolves.toMatchObject({ tools: 'unsupported', toolsReason: expect.stringContaining('tools not supported') });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[AI\] qwen takes no tools: .*tools not supported/));
    warn.mockRestore();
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

describe("OpenAI's own entry", () => {
  const official = makeLlmConfig('openai', { apiKey: 'sk-123456', model: 'gpt-6.1-terra', baseUrl: 'https://api.openai.com/v1' });
  const saveOfficial = () => {
    settings.set('llmProvider', 'openai');
    settings.set('llmOpenAiApiKey', official.apiKey);
    settings.set('llmOpenAiModel', official.modelName);
  };

  it('is asked through Responses; other servers stay on Chat Completions', async () => {
    saveOfficial();
    respond.mockResolvedValue({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }] }] });
    await expect(askAiText('Hi')).resolves.toBe('Hello');
    expect(respond).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(respond.mock.calls[0][0]).toMatchObject({ model: 'gpt-6.1-terra', store: false, input: [{ role: 'user', content: 'Hi' }] });
    await expect(getAiProvider()).resolves.toMatchObject({ id: 'openai' });

    const ask = (baseUrl: string) => createAiProvider(makeLlmConfig('openai-compatible', { apiKey: 'sk-1', baseUrl, model: 'm' })).chat({ messages: [{ role: 'user', content: 'Hi' }] });
    // OpenAI's address typed into the other entry, regional hosts too, still goes through Responses.
    await ask('https://eu.api.openai.com/v1');
    expect(respond).toHaveBeenCalledTimes(2);
    // A host that only starts with OpenAI's name, and local servers, speak Chat Completions.
    create.mockResolvedValue(text('OK'));
    await ask('https://api.openai.com.example.test/v1');
    await ask('http://localhost:1234/v1');
    expect(create).toHaveBeenCalledTimes(2);
    expect(respond).toHaveBeenCalledTimes(2);
  });

  it('a model is tested for tools through Responses', async () => {
    saveOfficial();
    list.mockResolvedValue({ data: [{ id: 'gpt-6.1-terra' }] });
    respond
      .mockResolvedValueOnce({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] })
      .mockResolvedValueOnce({ status: 'completed', output: [{ type: 'function_call', call_id: 'c1', name: 'norsona_ping', arguments: '{"word":"norsona"}' }] });
    expect(await getToolSupport()).toBe('untested');
    await expect(testAiConnection(official)).resolves.toMatchObject({ generation: 'ok', tools: 'supported', toolsReason: null });
    expect(respond.mock.calls[1][0].tools[0]).toMatchObject({ type: 'function', name: 'norsona_ping' });
    expect(await getToolSupport()).toBe('supported');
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
