// The AI providers Norsona can talk to (#21, #326): one catalog for the server
// (which settings and environment variables make up each provider's
// configuration) and for Settings → GenAI (which fields to show). Each
// provider keeps its own settings, so switching back and forth loses nothing;
// only the one chosen in `llmProvider` is ever asked.

export const AI_PROVIDER_IDS = ['openai', 'anthropic', 'gemini', 'vertex', 'ollama', 'azure-openai', 'bedrock', 'openai-compatible'] as const;
export type AiProviderId = typeof AI_PROVIDER_IDS[number];

/** What a field is to the adapter. */
export type AiFieldRole =
  | 'baseUrl' | 'apiKey' | 'model' | 'apiVersion' | 'region' | 'project'
  | 'accessKeyId' | 'secretAccessKey' | 'sessionToken' | 'serviceAccount';

export interface AiProviderField {
  role: AiFieldRole;
  /** The system setting it is saved as. */
  setting: string;
  label: string;
  /** Secrets are write-only: saved, never sent back to a browser. */
  kind: 'text' | 'secret' | 'secret-multiline';
  required?: boolean;
  /** Used when neither the setting nor the environment has a value. */
  defaultValue?: string;
  placeholder?: string;
  help?: string;
  /** Environment variables read when the setting is empty, first set wins. */
  env?: readonly string[];
}

export interface AiProviderInfo {
  id: AiProviderId;
  label: string;
  /** One line under the provider picker. */
  description: string;
  fields: readonly AiProviderField[];
  /** The provider lists its models; otherwise the model id is typed in. */
  modelDiscovery: boolean;
  /** 'declared': every model takes tools; 'per-model': Test Connection finds out. */
  tools: 'declared' | 'per-model';
  /** Where the prompts go: shown beside the picker. */
  privacy: 'local' | 'cloud' | 'either';
}

const MODEL_ENV = ['LLM_MODEL_NAME'] as const;

/** OpenAI's address, which the OpenAI entry uses unless a gateway is set. */
export const OPENAI_API_ADDRESS = 'https://api.openai.com/v1';

/**
 * OpenAI's own server: api.openai.com and its regional hosts
 * (eu.api.openai.com). Compares the host, so "api.openai.com.example.net"
 * is not OpenAI.
 */
export function isOpenAiAddress(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'api.openai.com' || host.endsWith('.api.openai.com');
  } catch {
    return false;
  }
}

export const AI_PROVIDERS: readonly AiProviderInfo[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    description: "OpenAI's API, through its Responses interface",
    modelDiscovery: true,
    tools: 'per-model',
    privacy: 'cloud',
    fields: [
      // LLM_API_KEY: servers set up through the environment before OpenAI had an entry of its own.
      { role: 'apiKey', setting: 'llmOpenAiApiKey', label: 'API key', kind: 'secret', required: true, placeholder: 'sk-…', env: ['OPENAI_API_KEY', 'LLM_API_KEY'] },
      { role: 'model', setting: 'llmOpenAiModel', label: 'Model', kind: 'text', required: true, placeholder: 'gpt-6.1-terra', env: MODEL_ENV },
      { role: 'baseUrl', setting: 'llmOpenAiBaseUrl', label: 'API address', kind: 'text', defaultValue: OPENAI_API_ADDRESS, placeholder: OPENAI_API_ADDRESS, env: ['OPENAI_BASE_URL'], help: 'Change only for a regional address (https://eu.api.openai.com/v1) or a gateway in front of OpenAI.' },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: "Claude through Anthropic's own Messages API.",
    modelDiscovery: true,
    tools: 'declared',
    privacy: 'cloud',
    fields: [
      { role: 'apiKey', setting: 'llmAnthropicApiKey', label: 'API key', kind: 'secret', required: true, placeholder: 'sk-ant-…', env: ['ANTHROPIC_API_KEY'] },
      { role: 'model', setting: 'llmAnthropicModel', label: 'Model', kind: 'text', required: true, placeholder: 'claude-sonnet-5-5', env: MODEL_ENV },
      { role: 'baseUrl', setting: 'llmAnthropicBaseUrl', label: 'API address', kind: 'text', defaultValue: 'https://api.anthropic.com', placeholder: 'https://api.anthropic.com', help: 'Change only for a gateway in front of Anthropic.' },
    ],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Gemini through the Gemini API (Google AI Studio key).',
    modelDiscovery: true,
    tools: 'per-model',
    privacy: 'cloud',
    fields: [
      { role: 'apiKey', setting: 'llmGeminiApiKey', label: 'API key', kind: 'secret', required: true, placeholder: 'AIza…', env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
      { role: 'model', setting: 'llmGeminiModel', label: 'Model', kind: 'text', required: true, placeholder: 'gemini-2.5-flash', env: MODEL_ENV },
    ],
  },
  {
    id: 'vertex',
    label: 'Google Vertex AI',
    description: 'Gemini in your own Google Cloud project, signed in with a service account.',
    modelDiscovery: false,
    tools: 'per-model',
    privacy: 'cloud',
    fields: [
      { role: 'project', setting: 'llmVertexProject', label: 'Project ID', kind: 'text', required: true, placeholder: 'my-project', env: ['GOOGLE_CLOUD_PROJECT'] },
      { role: 'region', setting: 'llmVertexLocation', label: 'Location', kind: 'text', defaultValue: 'global', placeholder: 'global / europe-west1', env: ['GOOGLE_CLOUD_LOCATION'] },
      { role: 'serviceAccount', setting: 'llmVertexServiceAccount', label: 'Service account key (JSON)', kind: 'secret-multiline', required: true, placeholder: 'Paste the key file’s JSON', env: ['LLM_VERTEX_SERVICE_ACCOUNT'], help: 'A key for a service account with the Vertex AI User role. Or set GOOGLE_APPLICATION_CREDENTIALS to the key file.' },
      { role: 'model', setting: 'llmVertexModel', label: 'Model', kind: 'text', required: true, placeholder: 'gemini-2.5-flash', env: MODEL_ENV },
    ],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    description: "Ollama's own API, no OpenAI compatibility layer needed.",
    modelDiscovery: true,
    tools: 'per-model',
    privacy: 'local',
    fields: [
      { role: 'baseUrl', setting: 'llmOllamaBaseUrl', label: 'Server address', kind: 'text', defaultValue: 'http://localhost:11434', placeholder: 'http://localhost:11434', env: ['OLLAMA_HOST'] },
      { role: 'model', setting: 'llmOllamaModel', label: 'Model', kind: 'text', required: true, placeholder: 'qwen3:8b', env: MODEL_ENV },
      { role: 'apiKey', setting: 'llmOllamaApiKey', label: 'API key', kind: 'secret', placeholder: 'Only for a server behind a key', env: ['OLLAMA_API_KEY'] },
    ],
  },
  {
    id: 'azure-openai',
    label: 'Azure OpenAI',
    description: 'A model deployment in Azure OpenAI or Azure AI Foundry.',
    modelDiscovery: false,
    tools: 'per-model',
    privacy: 'cloud',
    fields: [
      { role: 'baseUrl', setting: 'llmAzureEndpoint', label: 'Endpoint', kind: 'text', required: true, placeholder: 'https://my-resource.openai.azure.com', env: ['AZURE_OPENAI_ENDPOINT'] },
      { role: 'apiKey', setting: 'llmAzureApiKey', label: 'API key', kind: 'secret', required: true, env: ['AZURE_OPENAI_API_KEY'] },
      { role: 'model', setting: 'llmAzureDeployment', label: 'Deployment name', kind: 'text', required: true, placeholder: 'gpt-4.1', env: ['AZURE_OPENAI_DEPLOYMENT', ...MODEL_ENV] },
      { role: 'apiVersion', setting: 'llmAzureApiVersion', label: 'API version', kind: 'text', defaultValue: '2024-10-21', placeholder: '2024-10-21', env: ['OPENAI_API_VERSION'] },
    ],
  },
  {
    id: 'bedrock',
    label: 'Amazon Bedrock',
    description: 'Models in Amazon Bedrock through its Converse API.',
    modelDiscovery: true,
    tools: 'per-model',
    privacy: 'cloud',
    fields: [
      { role: 'region', setting: 'llmBedrockRegion', label: 'Region', kind: 'text', required: true, placeholder: 'eu-central-1', env: ['AWS_REGION', 'AWS_DEFAULT_REGION'] },
      { role: 'apiKey', setting: 'llmBedrockApiKey', label: 'Bedrock API key', kind: 'secret', placeholder: 'Or an access key below', env: ['AWS_BEARER_TOKEN_BEDROCK'] },
      { role: 'accessKeyId', setting: 'llmBedrockAccessKeyId', label: 'Access key ID', kind: 'text', placeholder: 'AKIA…', env: ['AWS_ACCESS_KEY_ID'] },
      { role: 'secretAccessKey', setting: 'llmBedrockSecretAccessKey', label: 'Secret access key', kind: 'secret', env: ['AWS_SECRET_ACCESS_KEY'] },
      { role: 'sessionToken', setting: 'llmBedrockSessionToken', label: 'Session token', kind: 'secret', placeholder: 'Only for temporary credentials', env: ['AWS_SESSION_TOKEN'] },
      { role: 'model', setting: 'llmBedrockModel', label: 'Model or inference profile', kind: 'text', required: true, placeholder: 'eu.anthropic.claude-sonnet-4-5-20250929-v1:0', env: MODEL_ENV },
    ],
  },
  {
    id: 'openai-compatible',
    label: 'Other OpenAI-compatible server',
    description: 'LM Studio, Ollama (/v1), OpenRouter, Mistral, DeepSeek, xAI, Cohere (compatibility API), vLLM…',
    modelDiscovery: true,
    tools: 'per-model',
    privacy: 'either',
    fields: [
      { role: 'baseUrl', setting: 'llmBaseUrl', label: 'API base URL', kind: 'text', required: true, placeholder: 'http://localhost:1234/v1', env: ['LLM_BASE_URL'], help: 'LM Studio: http://localhost:1234/v1. Ollama: http://localhost:11434/v1. Mistral: https://api.mistral.ai/v1. Cohere: https://api.cohere.ai/compatibility/v1.' },
      { role: 'apiKey', setting: 'llmApiKey', label: 'API key', kind: 'secret', placeholder: 'Leave blank for a local server without one', env: ['LLM_API_KEY'] },
      // gpt-4 was the model before any was chosen; kept so such setups keep working.
      { role: 'model', setting: 'llmModelName', label: 'Model', kind: 'text', required: true, defaultValue: 'gpt-4', placeholder: 'qwen3', env: MODEL_ENV },
    ],
  },
];

export const DEFAULT_AI_PROVIDER: AiProviderId = 'openai';

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

export function aiProviderInfo(id: AiProviderId): AiProviderInfo {
  return AI_PROVIDERS.find(provider => provider.id === id)!;
}

/** Every setting an AI provider is saved in, and the secret ones. */
export const AI_PROVIDER_SETTINGS: readonly string[] = AI_PROVIDERS.flatMap(provider => provider.fields.map(field => field.setting));
export const AI_SECRET_SETTINGS: readonly string[] = AI_PROVIDERS.flatMap(provider =>
  provider.fields.filter(field => field.kind !== 'text').map(field => field.setting));

/**
 * What Settings → GenAI gets: the provider chosen, the non-secret values as
 * saved, and which secrets are saved (never their values).
 */
export interface AiSettingsView {
  provider: AiProviderId;
  values: Record<string, string>;
  secretsSet: string[];
  /** Fields whose value comes from the server's environment, not Settings. */
  fromEnvironment: string[];
}

/**
 * A provider's missing required fields, given which settings have a value.
 * Bedrock needs a Bedrock API key or an access key pair.
 */
export function missingAiFields(id: AiProviderId, has: (field: AiProviderField) => boolean): AiProviderField[] {
  const info = aiProviderInfo(id);
  const missing = info.fields.filter(field => field.required && !has(field));
  if (id === 'bedrock') {
    const byRole = (role: AiFieldRole) => info.fields.find(field => field.role === role)!;
    const keyPair = has(byRole('accessKeyId')) && has(byRole('secretAccessKey'));
    if (!has(byRole('apiKey')) && !keyPair) missing.push(byRole('apiKey'));
  }
  return missing;
}
