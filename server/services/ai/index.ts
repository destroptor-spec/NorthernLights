// The AI layer every feature uses (#21, #323): the configured provider, one
// question in and text out, the connection test, and what the model can do.
import { createHash } from 'crypto';
import { getSystemSetting, setSystemSetting } from '../../database';
import { getLlmConfig, isPlaceholderOpenAi, type LlmConfig } from './config';
import { AiError } from './errors';
import { OpenAiCompatibleProvider } from './openaiCompatible';
import type { AiChatRequest, AiProvider, AiToolSupport } from './types';

export * from './types';
export { AiError, redactSecrets, type AiErrorCode } from './errors';
export { getLlmConfig, isPlaceholderOpenAi, type LlmConfig } from './config';
export { extractJson } from './json';

/** A provider for these settings (the connection test uses unsaved ones). */
export function createAiProvider(config: Pick<LlmConfig, 'provider' | 'apiKey' | 'baseUrl' | 'modelName'>): AiProvider {
  switch (config.provider) {
    case 'openai-compatible':
    default:
      return new OpenAiCompatibleProvider({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.modelName });
  }
}

/** The provider set up in Settings → GenAI, or null when none is. */
export async function getAiProvider(): Promise<AiProvider | null> {
  const config = await getLlmConfig();
  if (isPlaceholderOpenAi(config.baseUrl, config.apiKey)) return null;
  return createAiProvider(config);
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

/** Which settings a result belongs to; the key itself never goes in. */
export function configKey(config: Pick<LlmConfig, 'provider' | 'baseUrl' | 'modelName'>): string {
  return createHash('sha256').update(`${config.provider}\n${trimTrailingSlashes(config.baseUrl)}\n${config.modelName}`).digest('hex').slice(0, 16);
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
  name: 'aurora_ping',
  description: 'Answers "pong". Call it once when asked to.',
  parameters: { type: 'object', properties: { word: { type: 'string', description: 'Any word.' } }, required: ['word'] },
};

/** One tiny tool call: does this model ask for a tool when told to? */
export async function probeToolSupport(provider: AiProvider, signal?: AbortSignal): Promise<Exclude<AiToolSupport, 'untested'>> {
  if (provider.capabilities.tools === 'declared') return 'supported';
  if (provider.capabilities.tools === 'none') return 'unsupported';
  try {
    const result = await provider.chat({
      messages: [{ role: 'user', content: 'Call the aurora_ping tool with the word "aurora". Do not answer in text.' }],
      tools: [PROBE_TOOL],
      toolChoice: 'auto',
      signal,
      timeoutMs: 60_000,
      maxRetries: 0,
    });
    return result.toolCalls.some(call => call.name === PROBE_TOOL.name) ? 'supported' : 'unsupported';
  } catch (error) {
    if (error instanceof AiError && error.code === 'unsupported') return 'unsupported';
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
}

/**
 * Settings → GenAI's Test Connection: list the models, then, with a model
 * chosen, ask one short question and try one tool call. A result for the
 * saved settings is remembered.
 */
export async function testAiConnection(config: LlmConfig, signal?: AbortSignal): Promise<AiConnectionTest> {
  const provider = createAiProvider(config);
  const models = provider.capabilities.modelDiscovery ? await provider.listModels(signal) : null;
  if (!config.modelName.trim()) return { models, generation: null, tools: null };
  const answer = await provider.chat({
    messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
    signal,
    timeoutMs: 60_000,
    maxRetries: 0,
  });
  if (!answer.text?.trim() && answer.toolCalls.length === 0) throw new AiError('provider', 'The model gave an empty answer');
  const tools = await probeToolSupport(provider, signal);
  const saved = await getLlmConfig();
  if (configKey(saved) === configKey(config)) await rememberToolSupport(config, tools);
  return { models, generation: 'ok', tools };
}
