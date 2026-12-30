/**
 * @jest-environment node
 *
 * The AI configuration (#326): the chosen provider, each field from its
 * setting, else the environment, else its default; when it counts as set
 * up; and which settings a test result belongs to.
 */
const settings = new Map<string, unknown>();
jest.mock('../../database', () => ({ getSystemSetting: jest.fn(async (key: string) => settings.get(key) ?? null) }));
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getAiProviderId, getLlmConfig, isLlmConfigured, makeLlmConfig } from './config';
import { configKey } from './index';

beforeEach(() => settings.clear());

it('the provider is the saved one, else LLM_PROVIDER, else OpenAI unless another server is set up', async () => {
  await expect(getAiProviderId({})).resolves.toBe('openai');
  await expect(getAiProviderId({ LLM_PROVIDER: 'gemini' })).resolves.toBe('gemini');
  await expect(getAiProviderId({ LLM_PROVIDER: 'nonsense' })).resolves.toBe('openai');
  // Set up before OpenAI had its own entry: the compatible entry's address decides.
  await expect(getAiProviderId({ LLM_BASE_URL: 'http://localhost:1234/v1' })).resolves.toBe('openai-compatible');
  await expect(getAiProviderId({ LLM_BASE_URL: 'https://eu.api.openai.com/v1' })).resolves.toBe('openai');
  settings.set('llmBaseUrl', 'http://lmstudio.lan:1234/v1');
  await expect(getAiProviderId({})).resolves.toBe('openai-compatible');
  settings.set('llmProvider', 'bedrock');
  await expect(getAiProviderId({ LLM_PROVIDER: 'gemini' })).resolves.toBe('bedrock');
});

it('a server set up for OpenAI only through the environment reads as the OpenAI entry', async () => {
  const config = await getLlmConfig(undefined, {}, { LLM_API_KEY: 'sk-env', LLM_MODEL_NAME: 'gpt-6.1-terra' });
  expect(config).toMatchObject({ provider: 'openai', apiKey: 'sk-env', modelName: 'gpt-6.1-terra', baseUrl: 'https://api.openai.com/v1' });
  expect(isLlmConfigured(config)).toBe(true);
  // The other entry no longer falls back to OpenAI's address.
  expect(isLlmConfigured(await getLlmConfig('openai-compatible', {}, { LLM_API_KEY: 'sk-env' }))).toBe(false);
});

it('an existing OpenAI-compatible setup reads as before', async () => {
  settings.set('llmBaseUrl', 'http://localhost:1234/v1');
  settings.set('llmApiKey', 'k');
  settings.set('llmModelName', 'qwen');
  const config = await getLlmConfig(undefined, {}, {});
  expect(config).toMatchObject({ provider: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', apiKey: 'k', modelName: 'qwen' });
  expect(isLlmConfigured(config)).toBe(true);
  // Nothing saved and no environment: OpenAI without a key, not set up.
  settings.clear();
  expect(isLlmConfigured(await getLlmConfig(undefined, {}, {}))).toBe(false);
});

it('each field: the setting, else the environment, else the default', async () => {
  const env = { ANTHROPIC_API_KEY: 'env-key', LLM_MODEL_NAME: 'env-model' };
  const fromEnv = await getLlmConfig('anthropic', {}, env);
  expect(fromEnv).toMatchObject({ apiKey: 'env-key', modelName: 'env-model', baseUrl: 'https://api.anthropic.com' });
  settings.set('llmAnthropicApiKey', 'saved-key');
  settings.set('llmAnthropicModel', 'claude-haiku-5-5');
  expect(await getLlmConfig('anthropic', {}, env)).toMatchObject({ apiKey: 'saved-key', modelName: 'claude-haiku-5-5' });
});

it('overrides: typed text wins (blank falls back), a blank secret keeps the saved one', async () => {
  settings.set('llmAnthropicApiKey', 'saved-key');
  settings.set('llmAnthropicModel', 'saved-model');
  expect(await getLlmConfig('anthropic', { llmAnthropicApiKey: '', llmAnthropicModel: 'typed-model' }, {})).toMatchObject({ apiKey: 'saved-key', modelName: 'typed-model' });
  expect(await getLlmConfig('anthropic', { llmAnthropicApiKey: 'typed', llmAnthropicModel: '' }, { LLM_MODEL_NAME: 'env-model' })).toMatchObject({ apiKey: 'typed', modelName: 'env-model' });
});

it("Vertex reads GOOGLE_APPLICATION_CREDENTIALS' key file", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-vertex-')), 'key.json');
  fs.writeFileSync(file, '{"client_email":"a@b","private_key":"k"}\n');
  const config = await getLlmConfig('vertex', {}, { GOOGLE_APPLICATION_CREDENTIALS: file, GOOGLE_CLOUD_PROJECT: 'p', LLM_MODEL_NAME: 'gemini-2.5-flash' });
  expect(config.values).toMatchObject({ serviceAccount: '{"client_email":"a@b","private_key":"k"}', project: 'p', region: 'global' });
  expect(isLlmConfigured(config)).toBe(true);
});

it('set up = every required field; Bedrock needs an API key or an access key pair', () => {
  expect(isLlmConfigured(makeLlmConfig('anthropic', { apiKey: 'k' }))).toBe(false);
  expect(isLlmConfigured(makeLlmConfig('anthropic', { apiKey: 'k', model: 'm' }))).toBe(true);
  expect(isLlmConfigured(makeLlmConfig('ollama', { baseUrl: 'http://localhost:11434', model: 'm' }))).toBe(true);
  const bedrock = { region: 'eu-central-1', model: 'm' };
  expect(isLlmConfigured(makeLlmConfig('bedrock', bedrock))).toBe(false);
  expect(isLlmConfigured(makeLlmConfig('bedrock', { ...bedrock, accessKeyId: 'AKIA' }))).toBe(false);
  expect(isLlmConfigured(makeLlmConfig('bedrock', { ...bedrock, accessKeyId: 'AKIA', secretAccessKey: 's' }))).toBe(true);
  expect(isLlmConfigured(makeLlmConfig('bedrock', { ...bedrock, apiKey: 'ABSK' }))).toBe(true);
});

it('a test result belongs to the provider and its non-secret fields; OpenAI-compatible keeps its old key', () => {
  const before = makeLlmConfig('openai-compatible', { baseUrl: 'http://localhost:1234/v1/', model: 'qwen', apiKey: 'a' });
  expect(configKey(before)).toBe(configKey(makeLlmConfig('openai-compatible', { baseUrl: 'http://localhost:1234/v1', model: 'qwen', apiKey: 'b' })));
  // The value stored by #323 for these settings: sha256("openai-compatible\nhttp://localhost:1234/v1\nqwen").
  expect(configKey(before)).toBe(require('crypto').createHash('sha256').update('openai-compatible\nhttp://localhost:1234/v1\nqwen').digest('hex').slice(0, 16));
  const claude = makeLlmConfig('anthropic', { apiKey: 'a', model: 'claude-sonnet-5-5' });
  expect(configKey(claude)).toBe(configKey(makeLlmConfig('anthropic', { apiKey: 'other', model: 'claude-sonnet-5-5' })));
  expect(configKey(claude)).not.toBe(configKey(makeLlmConfig('anthropic', { apiKey: 'a', model: 'claude-haiku-5-5' })));
  expect(configKey(claude)).not.toBe(configKey(makeLlmConfig('bedrock', { model: 'claude-sonnet-5-5' })));
});
