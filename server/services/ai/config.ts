// Where the AI settings live: Settings → GenAI (system settings), else .env.
import { getSystemSetting } from '../../database';

export interface LlmConfig {
  /** The adapter: only 'openai-compatible' until the native ones (#326). */
  provider: 'openai-compatible';
  apiKey: string;
  baseUrl: string;
  modelName: string;
}

export async function getLlmConfig(): Promise<LlmConfig> {
  const apiKey = (await getSystemSetting('llmApiKey')) || process.env.LLM_API_KEY || 'dummy-key';
  const baseUrl = (await getSystemSetting('llmBaseUrl')) || process.env.LLM_BASE_URL || 'https://api.openai.com/v1';
  const modelName = (await getSystemSetting('llmModelName')) || process.env.LLM_MODEL_NAME || 'gpt-4';
  return { provider: 'openai-compatible', apiKey, baseUrl, modelName };
}

/**
 * The default OpenAI address with the placeholder key: no AI is set up, so
 * nothing is asked. Compares the URL's host (a substring check would also
 * match "api.openai.com.example.net").
 */
export function isPlaceholderOpenAi(baseUrl: string, apiKey: string): boolean {
  if (apiKey !== 'dummy-key') return false;
  try {
    return new URL(baseUrl).hostname === 'api.openai.com';
  } catch {
    return false;
  }
}
