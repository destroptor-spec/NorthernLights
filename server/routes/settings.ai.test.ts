/**
 * @jest-environment node
 *
 * AI provider settings (#326): one provider chosen explicitly, each with its
 * own fields; secrets are write-only (never sent back, a blank keeps the
 * saved one, null removes it); the connection test takes typed values and
 * falls back to the saved secrets.
 */
jest.mock('../database', () => ({ getSystemSetting: jest.fn(), setSystemSetting: jest.fn(), getUserSetting: jest.fn(), saveSettingsBatch: jest.fn() }));
jest.mock('../middleware/auth', () => ({ requireAdmin: jest.fn() }));
jest.mock('../services/downloadModels', () => ({}));
jest.mock('../services/lastfmPlan.service', () => ({ getLastFmPlan: jest.fn(async () => ({ plan: 'none', checkedAt: null })), forgetLastFmKey: jest.fn() }));
jest.mock('../services/ai', () => ({ ...jest.requireActual('../services/ai'), testAiConnection: jest.fn() }));
import type { Request, Response } from 'express';
import router from './settings.routes';
import { getSystemSetting, saveSettingsBatch, setSystemSetting, getUserSetting } from '../database';
import { testAiConnection, type LlmConfig } from '../services/ai';

const persisted = new Map<string, unknown>();
const ENV_KEYS = ['LLM_PROVIDER', 'LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL_NAME', 'ANTHROPIC_API_KEY', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];

async function call(method: 'get' | 'post', path: string, body: unknown = {}, role = 'admin') {
  const layer = router.stack.find(entry => entry.route?.path === path && entry.route.stack.some(handler => handler.method === method));
  const stack = layer!.route!.stack;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await stack[stack.length - 1].handle({ body, user: { userId: 1, role } } as unknown as Request, res as unknown as Response, jest.fn());
  return res;
}
const sent = (res: { json: jest.Mock }) => res.json.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  persisted.clear();
  for (const key of ENV_KEYS) delete process.env[key];
  jest.mocked(getSystemSetting).mockImplementation(async key => persisted.get(key) ?? null);
  jest.mocked(getUserSetting).mockResolvedValue(null);
  jest.mocked(setSystemSetting).mockImplementation(async (key, value) => { persisted.set(key, value); });
  jest.mocked(saveSettingsBatch).mockImplementation(async (_user, server: Record<string, unknown>) => { for (const [key, value] of Object.entries(server)) persisted.set(key, value); });
  jest.mocked(testAiConnection).mockResolvedValue({ models: ['m'], generation: 'ok', tools: 'supported', toolsReason: null });
});

describe('GET /settings', () => {
  it('never sends a saved AI key; admins learn which are saved', async () => {
    persisted.set('llmProvider', 'anthropic');
    persisted.set('llmApiKey', 'sk-openai-secret');
    persisted.set('llmAnthropicApiKey', 'sk-ant-secret');
    persisted.set('llmAnthropicModel', 'claude-sonnet-5-5');
    const admin = sent(await call('get', '/settings'));
    expect(JSON.stringify(admin)).not.toContain('sk-openai-secret');
    expect(JSON.stringify(admin)).not.toContain('sk-ant-secret');
    expect(admin.aiConfigured).toBe(true);
    expect(admin.aiSettings).toMatchObject({ provider: 'anthropic', secretsSet: expect.arrayContaining(['llmApiKey', 'llmAnthropicApiKey']) });
    expect(admin.aiSettings.values.llmAnthropicModel).toBe('claude-sonnet-5-5');
    const listener = sent(await call('get', '/settings', {}, 'user'));
    expect(listener.aiConfigured).toBe(true);
    expect(listener.aiSettings).toBeUndefined();
  });

  it('a field from the environment is marked so', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-env';
    persisted.set('llmProvider', 'anthropic');
    persisted.set('llmAnthropicModel', 'claude-haiku-5-5');
    const admin = sent(await call('get', '/settings'));
    expect(admin.aiSettings.fromEnvironment).toContain('llmAnthropicApiKey');
    expect(admin.aiConfigured).toBe(true);
    expect(JSON.stringify(admin)).not.toContain('sk-ant-env');
  });
});

describe('POST /settings', () => {
  it('a blank secret keeps the saved one, a new one replaces it, null removes it', async () => {
    persisted.set('llmAnthropicApiKey', 'old');
    await call('post', '/settings', { llmAnthropicApiKey: '  ', llmAnthropicModel: 'claude-haiku-5-5' });
    expect(persisted.get('llmAnthropicApiKey')).toBe('old');
    expect(persisted.get('llmAnthropicModel')).toBe('claude-haiku-5-5');
    await call('post', '/settings', { llmAnthropicApiKey: ' new ' });
    expect(persisted.get('llmAnthropicApiKey')).toBe('new');
    await call('post', '/settings', { llmAnthropicApiKey: null });
    expect(persisted.get('llmAnthropicApiKey')).toBe('');
  });

  it('takes only known providers, and text for text fields', async () => {
    expect((await call('post', '/settings', { llmProvider: 'skynet' })).status).toHaveBeenCalledWith(400);
    expect((await call('post', '/settings', { llmAnthropicModel: null })).status).toHaveBeenCalledWith(400);
    expect((await call('post', '/settings', { llmProvider: 'bedrock' }, 'user')).status).toHaveBeenCalledWith(403);
    expect(persisted.has('llmProvider')).toBe(false);
    await call('post', '/settings', { llmProvider: 'bedrock' });
    expect(persisted.get('llmProvider')).toBe('bedrock');
  });
});

describe('POST /health/llm', () => {
  const tested = (): LlmConfig => jest.mocked(testAiConnection).mock.calls.at(-1)![0];

  it('tests typed values, with the saved secret where the field was left blank', async () => {
    persisted.set('llmAnthropicApiKey', 'saved-key');
    const res = await call('post', '/health/llm', { provider: 'anthropic', values: { llmAnthropicApiKey: '', llmAnthropicModel: 'claude-sonnet-5-5' } });
    expect(sent(res)).toMatchObject({ status: 'ok', models: ['m'], tools: 'supported' });
    expect(tested()).toMatchObject({ provider: 'anthropic', apiKey: 'saved-key', modelName: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com' });
    await call('post', '/health/llm', { provider: 'anthropic', values: { llmAnthropicApiKey: 'typed', llmAnthropicModel: 'm' } });
    expect(tested().apiKey).toBe('typed');
  });

  it('says which fields are missing, without asking anyone', async () => {
    const res = await call('post', '/health/llm', { provider: 'bedrock', values: { llmBedrockRegion: 'eu-central-1' } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(sent(res)).toEqual({ error: 'Fill in Bedrock API key', code: 'not-configured' });
    expect(testAiConnection).not.toHaveBeenCalled();
  });

  it('listOnly tests the saved provider without a model; an older app sends the OpenAI fields', async () => {
    persisted.set('llmProvider', 'ollama');
    persisted.set('llmOllamaModel', 'qwen3:8b');
    await call('post', '/health/llm', { listOnly: true });
    expect(tested()).toMatchObject({ provider: 'ollama', baseUrl: 'http://localhost:11434', modelName: '' });
    await call('post', '/health/llm', { llmBaseUrl: 'http://localhost:1234/v1', llmApiKey: '' });
    expect(tested()).toMatchObject({ provider: 'openai-compatible', baseUrl: 'http://localhost:1234/v1' });
  });

  it("never echoes a typed key in an error", async () => {
    jest.mocked(testAiConnection).mockRejectedValueOnce(new Error('bad key typed-secret-123'));
    const res = await call('post', '/health/llm', { provider: 'anthropic', values: { llmAnthropicApiKey: 'typed-secret-123', llmAnthropicModel: 'm' } });
    expect(sent(res).error).not.toContain('typed-secret-123');
  });
});
