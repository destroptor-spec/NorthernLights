// Amazon Bedrock through its Converse API (#326): one request shape for
// every model Bedrock hosts. Signs in with a Bedrock API key or an access
// key pair (Signature V4, awsSigV4.ts). Tool use depends on the model.
import { AiError } from './errors';
import { signAwsRequest, type AwsCredentials } from './awsSigV4';
import { parseArguments, requestJson, type FetchLike } from './http';
import type { AiCapabilities, AiChatRequest, AiChatResult, AiMessage, AiProvider } from './types';

export interface BedrockOptions {
  region: string;
  model: string;
  /** A Bedrock API key; else `credentials`. */
  apiKey?: string;
  credentials?: AwsCredentials;
  fetch?: FetchLike;
}

const MAX_TOKENS = 4096;
const ANSWER_NOW = 'Answer now without calling any tool.';

type Block = Record<string, unknown>;
interface WireMessage { role: 'user' | 'assistant'; content: Block[] }

/** System text apart; tool results as user turns; turns merged so roles alternate; no blank text. */
export function toConverseMessages(messages: AiMessage[]): { system: string[]; messages: WireMessage[] } {
  const system: string[] = [];
  const out: WireMessage[] = [];
  const push = (role: WireMessage['role'], blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content.trim()) system.push(message.content);
    } else if (message.role === 'user') {
      if (message.content.trim()) push('user', [{ text: message.content }]);
    } else if (message.role === 'tool') {
      push('user', [{ toolResult: { toolUseId: message.toolCallId, content: [{ text: message.content || '{}' }] } }]);
    } else if (message.role === 'assistant') {
      const blocks: Block[] = [];
      if (message.content?.trim()) blocks.push({ text: message.content });
      for (const call of message.toolCalls ?? []) blocks.push({ toolUse: { toolUseId: call.id, name: call.name, input: parseArguments(call.arguments) } });
      push('assistant', blocks);
    }
  }
  return { system, messages: out };
}

function errorType(headers: Headers, body: any): string {
  const raw = headers.get('x-amzn-errortype') ?? body?.__type ?? '';
  return String(raw).split(':')[0].split('#').pop() ?? '';
}

function describeError(status: number, body: any, headers: Headers) {
  const type = errorType(headers, body);
  const message: string | undefined = body?.message ?? body?.Message;
  const text = message ?? type;
  if (/AccessDenied|UnrecognizedClient|InvalidSignature|ExpiredToken|IncompleteSignature|MissingAuthenticationToken/.test(type)) return { message: text, kind: 'auth' as const };
  if (/Throttling|ServiceQuotaExceeded|TooManyRequests/.test(type)) return { message: text, kind: 'rate-limit' as const };
  if (/ResourceNotFound/.test(type) || /model identifier is invalid|model.*(not found|doesn't exist|isn't supported)|on-demand throughput isn.t supported/i.test(message ?? '')) {
    return { message: text, kind: 'model-unavailable' as const };
  }
  if (/ModelTimeout/.test(type)) return { message: text, kind: 'timeout' as const };
  if (/ValidationException/.test(type) && /tool use|doesn't support tool|toolConfig|tool_use|function/i.test(message ?? '')) return { message: text, kind: 'unsupported' as const };
  return { message: text, kind: null };
}

export class BedrockProvider implements AiProvider {
  readonly id = 'bedrock';
  readonly capabilities: AiCapabilities = { modelDiscovery: true, tools: 'per-model' };
  readonly model: string;
  private readonly options: BedrockOptions;

  constructor(options: BedrockOptions) {
    if (!options.apiKey && !options.credentials) throw new AiError('not-configured', 'Bedrock needs an API key or an access key');
    this.options = options;
    this.model = options.model;
  }

  private secrets(): string[] {
    return [this.options.apiKey ?? '', this.options.credentials?.secretAccessKey ?? '', this.options.credentials?.sessionToken ?? ''];
  }

  /** A request's headers, signed when signing in with an access key. */
  private headers(method: string, url: string, body: string): Record<string, string> {
    const base: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.options.apiKey) return { ...base, authorization: `Bearer ${this.options.apiKey}` };
    // Bedrock's runtime and control endpoints both sign as the "bedrock" service.
    return signAwsRequest({ method, url, headers: base, body }, { region: this.options.region, service: 'bedrock', credentials: this.options.credentials! });
  }

  async chat(request: AiChatRequest): Promise<AiChatResult> {
    const sentTools = Boolean(request.tools?.length);
    const { system, messages } = toConverseMessages(request.messages);
    // Converse has no "none": keep the tools (earlier tool turns need them) and ask for the answer.
    if (sentTools && request.toolChoice === 'none') {
      const last = messages[messages.length - 1];
      if (last?.role === 'user') last.content.push({ text: ANSWER_NOW });
      else messages.push({ role: 'user', content: [{ text: ANSWER_NOW }] });
    }
    const body = JSON.stringify({
      messages,
      ...(system.length ? { system: system.map(text => ({ text })) } : {}),
      inferenceConfig: { maxTokens: MAX_TOKENS },
      ...(sentTools ? {
        toolConfig: {
          tools: request.tools!.map(tool => ({ toolSpec: { name: tool.name, description: tool.description, inputSchema: { json: tool.parameters } } })),
          toolChoice: { auto: {} },
        },
      } : {}),
    });
    const url = `https://bedrock-runtime.${this.options.region}.amazonaws.com/model/${encodeURIComponent(this.model)}/converse`;
    const response: any = await requestJson(url, () => ({ method: 'POST', headers: this.headers('POST', url, body), body }), {
      fetch: this.options.fetch, signal: request.signal, timeoutMs: request.timeoutMs, maxRetries: request.maxRetries,
      secrets: this.secrets(), sentTools, describeError,
    });
    const content: any[] = Array.isArray(response.output?.message?.content) ? response.output.message.content : [];
    const text = content.filter(block => typeof block.text === 'string').map(block => block.text).join('');
    return {
      text: text || null,
      toolCalls: content.filter(block => block.toolUse?.name).map(block => ({
        id: String(block.toolUse.toolUseId),
        name: String(block.toolUse.name),
        arguments: JSON.stringify(block.toolUse.input ?? {}),
      })),
      finishReason: response.stopReason ?? null,
      usage: response.usage ? { inputTokens: response.usage.inputTokens ?? null, outputTokens: response.usage.outputTokens ?? null } : null,
    };
  }

  /** Inference profiles (what newer models are called through) first, then on-demand text models. */
  async listModels(signal?: AbortSignal): Promise<string[] | null> {
    const base = `https://bedrock.${this.options.region}.amazonaws.com`;
    const get = (url: string) => requestJson(url, () => ({ method: 'GET', headers: this.headers('GET', url, '') }), {
      fetch: this.options.fetch, signal, timeoutMs: 30_000, maxRetries: 1, secrets: this.secrets(), describeError,
    });
    const models: any = await get(`${base}/foundation-models?byOutputModality=TEXT`);
    const onDemand = (models.modelSummaries ?? [])
      .filter((model: any) => !Array.isArray(model.inferenceTypesSupported) || model.inferenceTypesSupported.includes('ON_DEMAND'))
      .map((model: any) => String(model.modelId));
    let profiles: string[] = [];
    try {
      const listed: any = await get(`${base}/inference-profiles?maxResults=1000`);
      profiles = (listed.inferenceProfileSummaries ?? []).map((profile: any) => String(profile.inferenceProfileId));
    } catch {
      // Without the right to list profiles, the models alone still help.
    }
    return [...new Set([...profiles, ...onDemand])];
  }
}
