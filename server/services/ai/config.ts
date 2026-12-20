// Where the AI settings live: Settings → GenAI (system settings), else .env
// (#21, #326). One provider is chosen (`llmProvider`); each keeps its own
// fields (shared/aiProviders.ts), and only the chosen one is ever read.
import fs from 'fs';
import { getSystemSetting } from '../../database';
import {
  aiProviderInfo, isAiProviderId, isOpenAiAddress, missingAiFields,
  type AiFieldRole, type AiProviderField, type AiProviderId,
} from '../../../shared/aiProviders';

export interface LlmConfig {
  provider: AiProviderId;
  /** The provider's values by role; a field without a value is absent. */
  values: Partial<Record<AiFieldRole, string>>;
  /** Shortcuts for the common roles ('' when not set). */
  apiKey: string;
  baseUrl: string;
  modelName: string;
}

/** The placeholder the OpenAI-compatible adapter sends when no key is set (servers like LM Studio want one). */
export const NO_KEY = 'dummy-key';

function fromEnvironment(field: AiProviderField, env: NodeJS.ProcessEnv): string {
  for (const name of field.env ?? []) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  // Vertex: the usual Google key file.
  if (field.role === 'serviceAccount' && env.GOOGLE_APPLICATION_CREDENTIALS) {
    try {
      return fs.readFileSync(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8').trim();
    } catch {
      return '';
    }
  }
  return '';
}

/** The stored value of a setting as text ('' for none). */
export async function settingText(setting: string): Promise<string> {
  const value = await getSystemSetting(setting);
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

/**
 * The provider chosen in Settings, else LLM_PROVIDER. With neither: a server
 * set up before OpenAI had an entry of its own, so the compatible entry's
 * address decides: another server's address is that server, else OpenAI.
 */
export async function getAiProviderId(env: NodeJS.ProcessEnv = process.env): Promise<AiProviderId> {
  const saved = await settingText('llmProvider');
  if (isAiProviderId(saved)) return saved;
  const fromEnv = env.LLM_PROVIDER?.trim();
  if (isAiProviderId(fromEnv)) return fromEnv;
  const address = (await settingText('llmBaseUrl')) || env.LLM_BASE_URL?.trim() || '';
  return address && !isOpenAiAddress(address) ? 'openai-compatible' : 'openai';
}

/** Builds a config from values by role, as the adapters want them. */
export function makeLlmConfig(provider: AiProviderId, values: Partial<Record<AiFieldRole, string>>): LlmConfig {
  const clean: Partial<Record<AiFieldRole, string>> = {};
  for (const [role, value] of Object.entries(values)) {
    if (typeof value === 'string' && value.trim()) clean[role as AiFieldRole] = value.trim();
  }
  return { provider, values: clean, apiKey: clean.apiKey ?? '', baseUrl: clean.baseUrl ?? '', modelName: clean.model ?? '' };
}

/**
 * A provider's configuration: each field from its setting, else the
 * environment, else its default. `overrides` (by setting name) wins, so the
 * connection test can try values before they're saved; an empty override
 * for a secret keeps the saved one (secrets never reach the browser).
 */
export async function getLlmConfig(
  provider?: AiProviderId,
  overrides: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<LlmConfig> {
  const id = provider ?? await getAiProviderId(env);
  const values: Partial<Record<AiFieldRole, string>> = {};
  for (const field of aiProviderInfo(id).fields) {
    const overridden = Object.hasOwn(overrides, field.setting);
    const typed = overridden && typeof overrides[field.setting] === 'string' ? (overrides[field.setting] as string).trim() : '';
    const value = overridden && (field.kind === 'text' || typed) ? typed : await settingText(field.setting);
    values[field.role] = value || fromEnvironment(field, env) || field.defaultValue || '';
  }
  return makeLlmConfig(id, values);
}

/** Which settings of the provider hold a value from the environment rather than Settings. */
export async function environmentFields(provider: AiProviderId, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const out: string[] = [];
  for (const field of aiProviderInfo(provider).fields) {
    if (!(await settingText(field.setting)) && fromEnvironment(field, env)) out.push(field.setting);
  }
  return out;
}

/**
 * The default OpenAI address with the placeholder key: no AI is set up, so
 * nothing is asked. Compares the URL's host (a substring check would also
 * match "api.openai.com.example.net").
 */
export function isPlaceholderOpenAi(baseUrl: string, apiKey: string): boolean {
  if (apiKey && apiKey !== NO_KEY) return false;
  try {
    return new URL(baseUrl).hostname === 'api.openai.com';
  } catch {
    return false;
  }
}

/** Whether the config is complete enough to ask: every required field, and not the OpenAI placeholder. */
export function isLlmConfigured(config: LlmConfig): boolean {
  if (config.provider === 'openai' && config.apiKey === NO_KEY) return false;
  if (config.provider === 'openai-compatible' && isPlaceholderOpenAi(config.baseUrl, config.apiKey)) return false;
  return missingAiFields(config.provider, field => Boolean(config.values[field.role])).length === 0;
}
