// OpenAI gets its own entry in Settings → GenAI. A server that reached OpenAI
// through the "OpenAI-compatible server" entry (no provider saved, or that
// entry, with OpenAI's address or none) is moved to it once, at start: its
// saved key and model are copied to the OpenAI entry's own settings and taken
// off the compatible entry, so choosing that entry later never sends the
// OpenAI key to another server.
import { saveSettingsBatch } from '../../database';
import { isOpenAiAddress } from '../../../shared/aiProviders';
import { NO_KEY, settingText } from './config';

/** The model OpenAI setups used before any was chosen (the compatible entry's default). */
const OLD_DEFAULT_MODEL = 'gpt-4';

/** True when the settings were moved. Safe to run on every start: a moved server has llmProvider 'openai'. */
export async function moveOpenAiSettings(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const saved = await settingText('llmProvider');
  if (saved && saved !== 'openai-compatible') return false;
  const fromEnv = env.LLM_PROVIDER?.trim();
  if (!saved && fromEnv && fromEnv !== 'openai-compatible') return false;

  const address = await settingText('llmBaseUrl');
  const effective = address || env.LLM_BASE_URL?.trim() || '';
  if (effective && !isOpenAiAddress(effective)) return false;

  const key = await settingText('llmApiKey');
  const model = await settingText('llmModelName');
  // Nothing saved for OpenAI: a fresh server, or one set up by the environment only (it reads as OpenAI already).
  if (!saved && !key && !model && !address) return false;

  const changes: Record<string, string> = { llmProvider: 'openai', llmApiKey: '', llmModelName: '', llmBaseUrl: '' };
  if (key && key !== NO_KEY && !(await settingText('llmOpenAiApiKey'))) changes.llmOpenAiApiKey = key;
  if (!(await settingText('llmOpenAiModel'))) {
    const chosen = model || (env.LLM_MODEL_NAME?.trim() ? '' : OLD_DEFAULT_MODEL);
    if (chosen) changes.llmOpenAiModel = chosen;
  }
  // A regional address carries over; OpenAI's usual one is the entry's default.
  if (address && new URL(address).hostname.toLowerCase() !== 'api.openai.com' && !(await settingText('llmOpenAiBaseUrl'))) {
    changes.llmOpenAiBaseUrl = address;
  }
  await saveSettingsBatch(undefined, changes, {});
  console.log('[AI] OpenAI has its own entry now: moved the saved key and model to it');
  return true;
}
