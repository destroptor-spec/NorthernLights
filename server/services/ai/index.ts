// The AI layer every feature uses (#21, #323): the configured provider, one
// question in and text out, the connection test, and what the model can do.
import { createHash } from 'crypto';
import { getSystemSetting, setSystemSetting } from '../../database';
import { aiProviderInfo, OPENAI_API_ADDRESS } from '../../../shared/aiProviders';
import { AnthropicProvider } from './anthropic';
import { BedrockProvider } from './bedrock';
import { getLlmConfig, isLlmConfigured, NO_KEY, type LlmConfig } from './config';
import { AiError } from './errors';
import { GeminiProvider, VertexProvider } from './gemini';
import type { FetchLike } from './http';
import { OllamaProvider } from './ollama';
import { AzureOpenAiProvider, OpenAiCompatibleProvider } from './openaiCompatible';
import { isOpenAiApi, OpenAiResponsesProvider } from './openaiResponses';
import type { AiChatRequest, AiProvider, AiToolSupport } from './types';

export * from './types';
export { AiError, redactSecrets, type AiErrorCode } from './errors';
export { getAiProviderId, getLlmConfig, isLlmConfigured, isPlaceholderOpenAi, makeLlmConfig, type LlmConfig } from './config';
export { extractJson } from './json';

/** A provider for these settings (the connection test uses unsaved ones). Only adapters know a wire format. */
export function createAiProvider(config: LlmConfig, options: { fetch?: FetchLike } = {}): AiProvider {
  const v = config.values;
  switch (config.provider) {
    case 'anthropic':
      return new AnthropicProvider({ apiKey: config.apiKey, model: config.modelName, baseUrl: config.baseUrl, fetch: options.fetch });
    case 'gemini':
      return new GeminiProvider({ apiKey: config.apiKey, model: config.modelName, fetch: options.fetch });
    case 'vertex':
      return new VertexProvider({ project: v.project ?? '', location: v.region ?? 'global', serviceAccount: v.serviceAccount ?? '', model: config.modelName, fetch: options.fetch });
    case 'ollama':
      return new OllamaProvider({ baseUrl: config.baseUrl, model: config.modelName, apiKey: config.apiKey || undefined, fetch: options.fetch });
    case 'azure-openai':
      return new AzureOpenAiProvider({ endpoint: config.baseUrl, apiKey: config.apiKey, deployment: config.modelName, apiVersion: v.apiVersion ?? '2024-10-21', fetch: options.fetch });
    case 'bedrock':
      return new BedrockProvider({
        region: v.region ?? '',
        model: config.modelName,
        apiKey: config.apiKey || undefined,
        credentials: v.accessKeyId && v.secretAccessKey ? { accessKeyId: v.accessKeyId, secretAccessKey: v.secretAccessKey, sessionToken: v.sessionToken } : undefined,
        fetch: options.fetch,
      });
    case 'openai-compatible': {
      const settings = { baseUrl: config.baseUrl, apiKey: config.apiKey || NO_KEY, model: config.modelName, fetch: options.fetch };
      // OpenAI's own address typed here: its Responses interface, where its models take tools.
      return isOpenAiApi(config.baseUrl) ? new OpenAiResponsesProvider(settings, 'openai-compatible') : new OpenAiCompatibleProvider(settings);
    }
    case 'openai':
    default:
      return new OpenAiResponsesProvider({ baseUrl: config.baseUrl || OPENAI_API_ADDRESS, apiKey: config.apiKey || NO_KEY, model: config.modelName, fetch: options.fetch });
  }
}

/** The provider set up in Settings → GenAI, or null when none is. */
export async function getAiProvider(): Promise<AiProvider | null> {
  const config = await getLlmConfig();
  if (!isLlmConfigured(config)) return null;
  return createAiProvider(config);
}

/** Whether an AI is set up: every AI feature shows only then. */
export async function isAiConfigured(): Promise<boolean> {
  return isLlmConfigured(await getLlmConfig());
}

/**
 * One question, the answer's text (null when the AI gave none). Throws
 * AiError: 'not-configured' when no AI is set up, else what the provider said.
 */
export async function askAiText(prompt: string, options: Omit<AiChatRequest, 'messages' | 'tools' | 'toolChoice'> & { system?: string } = {}): Promise<string | null> {
  const provider = await getAiProvider();
  if (!provider) throw new AiError('not-configured', 'No AI is set up. Add one in Settings → GenAI.');
  const { system, ...rest } = options;
  const result = await provider.chat({
    ...rest,
    messages: [...(system ? [{ role: 'system' as const, content: system }] : []), { role: 'user', content: prompt }],
  });
  return result.text;
}

// ── What the model can do ───────────────────────────────────────────────────

/** Tool calling as last tested, for one provider, server and model. */
interface StoredToolSupport { config: string; tools: Exclude<AiToolSupport, 'untested'>; checkedAt: string }

const TOOL_SUPPORT_SETTING = 'llmToolSupport';

/** The address without trailing slashes (a loop: a regex here is slow on many slashes). */
function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}

/**
 * Which settings a result belongs to: the provider and its non-secret
 * fields; no key or secret ever goes in. For OpenAI-compatible servers it is
 * the address and model, as before #326, so earlier test results still count.
 */
export function configKey(config: LlmConfig): string {
  if (config.provider === 'openai-compatible') {
    // OpenAI's own server moved to the Responses interface: results from Chat Completions no longer count there.
    const via = isOpenAiApi(config.baseUrl) ? '\nresponses' : '';
    return createHash('sha256').update(`${config.provider}\n${trimTrailingSlashes(config.baseUrl)}\n${config.modelName}${via}`).digest('hex').slice(0, 16);
  }
  const identity = aiProviderInfo(config.provider).fields
    .filter(field => field.kind === 'text')
    .map(field => `${field.role}=${field.role === 'baseUrl' ? trimTrailingSlashes(config.values[field.role] ?? '') : config.values[field.role] ?? ''}`);
  return createHash('sha256').update([config.provider, ...identity].join('\n')).digest('hex').slice(0, 16);
}

/** Whether the configured model takes tools: 'untested' until the connection test found out for it. */
export async function getToolSupport(config?: LlmConfig): Promise<AiToolSupport> {
  const current = config ?? await getLlmConfig();
  const provider = createAiProvider(current);
  if (provider.capabilities.tools === 'declared') return 'supported';
  if (provider.capabilities.tools === 'none') return 'unsupported';
  const raw = await getSystemSetting(TOOL_SUPPORT_SETTING);
  try {
    const stored = (typeof raw === 'string' ? JSON.parse(raw) : raw) as StoredToolSupport | null;
    if (stored && stored.config === configKey(current) && (stored.tools === 'supported' || stored.tools === 'unsupported')) return stored.tools;
  } catch { /* an old or broken value: untested */ }
  return 'untested';
}

async function rememberToolSupport(config: LlmConfig, tools: Exclude<AiToolSupport, 'untested'>) {
  const value: StoredToolSupport = { config: configKey(config), tools, checkedAt: new Date().toISOString() };
  await setSystemSetting(TOOL_SUPPORT_SETTING, value);
}

const PROBE_TOOL = {
  name: 'norsona_ping',
  description: 'Answers "pong". Call it once when asked to.',
  parameters: { type: 'object', properties: { word: { type: 'string', description: 'Any word.' } }, required: ['word'] },
};

/** One tiny tool call: does this model ask for a tool when told to? */
export async function probeToolSupport(provider: AiProvider, signal?: AbortSignal): Promise<Exclude<AiToolSupport, 'untested'>> {
  return (await probeTools(provider, signal)).tools;
}

/** The probe with its reason when the model takes no tools, as the server said it or as the model answered. */
async function probeTools(provider: AiProvider, signal?: AbortSignal): Promise<{ tools: Exclude<AiToolSupport, 'untested'>; reason: string | null }> {
  if (provider.capabilities.tools === 'declared') return { tools: 'supported', reason: null };
  if (provider.capabilities.tools === 'none') return { tools: 'unsupported', reason: 'This provider takes no tools.' };
  try {
    const result = await provider.chat({
      messages: [{ role: 'user', content: 'Call the norsona_ping tool with the word "norsona". Do not answer in text.' }],
      tools: [PROBE_TOOL],
      toolChoice: 'auto',
      signal,
      timeoutMs: 60_000,
      maxRetries: 0,
    });
    if (result.toolCalls.some(call => call.name === PROBE_TOOL.name)) return { tools: 'supported', reason: null };
    return { tools: 'unsupported', reason: 'It answered in text instead of calling the test tool.' };
  } catch (error) {
    if (error instanceof AiError && error.code === 'unsupported') return { tools: 'unsupported', reason: error.message };
    throw error;
  }
}

export interface AiConnectionTest {
  /** The provider's models, when it lists them. */
  models: string[] | null;
  /** Did the model answer a real question? null when no model was given. */
  generation: 'ok' | null;
  /** null when no model was given. */
  tools: Exclude<AiToolSupport, 'untested'> | null;
  /** Why the model takes no tools, when it doesn't. */
  toolsReason: string | null;
}

/**
 * Settings → GenAI's Test Connection: list the models, then, with a model
 * chosen, ask one short question and try one tool call. A result for the
 * saved settings is remembered.
 */
export async function testAiConnection(config: LlmConfig, signal?: AbortSignal): Promise<AiConnectionTest> {
  const provider = createAiProvider(config);
  const models = provider.capabilities.modelDiscovery ? await provider.listModels(signal) : null;
  if (!config.modelName.trim()) return { models, generation: null, tools: null, toolsReason: null };
  const answer = await provider.chat({
    messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
    signal,
    timeoutMs: 60_000,
    maxRetries: 0,
  });
  if (!answer.text?.trim() && answer.toolCalls.length === 0) throw new AiError('provider', 'The model gave an empty answer');
  const { tools, reason } = await probeTools(provider, signal);
  if (reason) console.warn(`[AI] ${config.modelName} takes no tools: ${reason}`);
  const saved = await getLlmConfig();
  if (configKey(saved) === configKey(config)) await rememberToolSupport(config, tools);
  return { models, generation: 'ok', tools, toolsReason: reason };
}
