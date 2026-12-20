/**
 * @jest-environment node
 *
 * OpenAI's own entry: a server that reached OpenAI through the compatible
 * entry is moved to it once, with its key and model, and the compatible
 * entry no longer holds the OpenAI key.
 */
const settings = new Map<string, unknown>();
const saveSettingsBatch = jest.fn(async (_user: unknown, system: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(system)) settings.set(key, value);
});
jest.mock('../../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => settings.get(key) ?? null),
  saveSettingsBatch: (...args: unknown[]) => saveSettingsBatch(...(args as [unknown, Record<string, unknown>])),
}));

import { getLlmConfig, isLlmConfigured } from './config';
import { moveOpenAiSettings } from './openAiSettingsMove';

const seed = (values: Record<string, string>) => { for (const [key, value] of Object.entries(values)) settings.set(key, value); };

beforeEach(() => {
  settings.clear();
  saveSettingsBatch.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

it("moves an OpenAI setup on the compatible entry to OpenAI's own, once", async () => {
  seed({ llmProvider: 'openai-compatible', llmBaseUrl: 'https://api.openai.com/v1', llmApiKey: 'sk-live', llmModelName: 'gpt-6.1-terra' });
  await expect(moveOpenAiSettings({})).resolves.toBe(true);
  expect(Object.fromEntries(settings)).toEqual({
    llmProvider: 'openai', llmOpenAiApiKey: 'sk-live', llmOpenAiModel: 'gpt-6.1-terra',
    // The compatible entry keeps nothing of OpenAI's: choosing it later never sends the key elsewhere.
    llmApiKey: '', llmModelName: '', llmBaseUrl: '',
  });
  const config = await getLlmConfig(undefined, {}, {});
  expect(config).toMatchObject({ provider: 'openai', apiKey: 'sk-live', modelName: 'gpt-6.1-terra', baseUrl: 'https://api.openai.com/v1' });
  expect(isLlmConfigured(config)).toBe(true);
  // Every later start: nothing to do.
  await expect(moveOpenAiSettings({})).resolves.toBe(false);
  expect(saveSettingsBatch).toHaveBeenCalledTimes(1);
});

it('moves a setup saved before providers existed (no provider, no address), keeping the old default model', async () => {
  seed({ llmApiKey: 'sk-old' });
  await expect(moveOpenAiSettings({})).resolves.toBe(true);
  expect(settings.get('llmOpenAiApiKey')).toBe('sk-old');
  expect(settings.get('llmOpenAiModel')).toBe('gpt-4');
  // A model from the environment still wins over that default.
  settings.clear();
  seed({ llmApiKey: 'sk-old' });
  await moveOpenAiSettings({ LLM_MODEL_NAME: 'gpt-6.1-terra' });
  expect(settings.has('llmOpenAiModel')).toBe(false);
});

it('carries a regional address over, and never overwrites the OpenAI entry or copies the placeholder key', async () => {
  seed({ llmBaseUrl: 'https://eu.api.openai.com/v1', llmApiKey: 'dummy-key', llmModelName: 'm', llmOpenAiApiKey: 'sk-own' });
  await expect(moveOpenAiSettings({})).resolves.toBe(true);
  expect(settings.get('llmOpenAiBaseUrl')).toBe('https://eu.api.openai.com/v1');
  expect(settings.get('llmOpenAiApiKey')).toBe('sk-own');
});

it('leaves other servers, other providers and fresh servers alone', async () => {
  seed({ llmProvider: 'openai-compatible', llmBaseUrl: 'http://localhost:1234/v1', llmApiKey: 'k', llmModelName: 'qwen' });
  await expect(moveOpenAiSettings({})).resolves.toBe(false);
  settings.clear();
  seed({ llmApiKey: 'k' });
  await expect(moveOpenAiSettings({ LLM_BASE_URL: 'http://lmstudio.lan:1234/v1' })).resolves.toBe(false);
  settings.clear();
  seed({ llmProvider: 'anthropic', llmApiKey: 'sk-left-over' });
  await expect(moveOpenAiSettings({})).resolves.toBe(false);
  settings.clear();
  seed({ llmApiKey: 'sk-left-over' });
  await expect(moveOpenAiSettings({ LLM_PROVIDER: 'gemini' })).resolves.toBe(false);
  settings.clear();
  await expect(moveOpenAiSettings({})).resolves.toBe(false);
  await expect(moveOpenAiSettings({ LLM_API_KEY: 'sk-env' })).resolves.toBe(false);
  expect(saveSettingsBatch).not.toHaveBeenCalled();
});
