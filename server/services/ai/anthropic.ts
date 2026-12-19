// Anthropic's Messages API (#326), over fetch. Every Claude model takes
// tools, so tool calling is declared rather than tested.
import { AiError } from './errors';
import { parseArguments, requestJson, trimSlashes, type FetchLike } from './http';
import type { AiCapabilities, AiChatRequest, AiChatResult, AiMessage, AiProvider } from './types';

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

const API_VERSION = '2023-06-01';
/** Room for a playlist recipe or a review answer with its reasons. */
const MAX_TOKENS = 8192;

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

interface WireMessage { role: 'user' | 'assistant'; content: Block[] }

/** System text apart; user turns and tool results merged so roles alternate. */
export function toAnthropicMessages(messages: AiMessage[]): { system: string; messages: WireMessage[] } {
  const system: string[] = [];
  const out: WireMessage[] = [];
  const push = (role: WireMessage['role'], blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const message of messages) {
    if (message.role === 'system') system.push(message.content);
    else if (message.role === 'user') push('user', [{ type: 'text', text: message.content }]);
    else if (message.role === 'tool') push('user', [{ type: 'tool_result', tool_use_id: message.toolCallId, content: message.content }]);
    else if (message.role === 'assistant') {
      const blocks: Block[] = [];
      if (message.content?.trim()) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: parseArguments(call.arguments) });
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: '' }]);
    }
  }
  return { system: system.join('\n\n'), messages: out };
}

function describeError(status: number, body: any) {
  const type: string | undefined = body?.error?.type;
  const message: string | undefined = body?.error?.message;
  if (type === 'authentication_error' || type === 'permission_error') return { message, kind: 'auth' as const };
  if (type === 'rate_limit_error' || type === 'overloaded_error') return { message, kind: 'rate-limit' as const };
  if (type === 'not_found_error' || (status === 400 && /model/i.test(message ?? '') && !/tool/i.test(message ?? ''))) return { message, kind: 'model-unavailable' as const };
  return { message, kind: null };
}

export class AnthropicProvider implements AiProvider {
  readonly id = 'anthropic';
  readonly capabilities: AiCapabilities = { modelDiscovery: true, tools: 'declared' };
  readonly model: string;
  private readonly options: AnthropicOptions;
  private readonly base: string;

  constructor(options: AnthropicOptions) {
    this.options = options;
    this.model = options.model;
    this.base = trimSlashes(options.baseUrl || 'https://api.anthropic.com');
  }

  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', 'x-api-key': this.options.apiKey, 'anthropic-version': API_VERSION };
  }

  async chat(request: AiChatRequest): Promise<AiChatResult> {
    const sentTools = Boolean(request.tools?.length);
    const { system, messages } = toAnthropicMessages(request.messages);
    const body = {
      model: this.model,
      max_tokens: MAX_TOKENS,
      ...(system ? { system } : {}),
      messages,
      ...(sentTools ? {
        tools: request.tools!.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })),
        tool_choice: { type: request.toolChoice === 'none' ? 'none' : 'auto' },
      } : {}),
    };
    const response = await requestJson(`${this.base}/v1/messages`, () => ({ method: 'POST', headers: this.headers(), body: JSON.stringify(body) }), {
      fetch: this.options.fetch, signal: request.signal, timeoutMs: request.timeoutMs, maxRetries: request.maxRetries,
      secrets: [this.options.apiKey], sentTools, describeError,
    });
    if (!Array.isArray(response.content)) throw new AiError('provider', 'The AI provider sent an answer without content');
    const text = response.content.filter((block: any) => block?.type === 'text').map((block: any) => String(block.text ?? '')).join('');
    return {
      text: text || null,
      toolCalls: response.content
        .filter((block: any) => block?.type === 'tool_use')
        .map((block: any) => ({ id: String(block.id), name: String(block.name), arguments: JSON.stringify(block.input ?? {}) })),
      finishReason: response.stop_reason ?? null,
      usage: response.usage ? { inputTokens: response.usage.input_tokens ?? null, outputTokens: response.usage.output_tokens ?? null } : null,
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[] | null> {
    const models: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const url = `${this.base}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`;
      const response: any = await requestJson(url, () => ({ method: 'GET', headers: this.headers() }), {
        fetch: this.options.fetch, signal, timeoutMs: 30_000, maxRetries: 1, secrets: [this.options.apiKey], describeError,
      });
      for (const model of response.data ?? []) if (model?.id) models.push(String(model.id));
      if (!response.has_more || !response.last_id) break;
      after = String(response.last_id);
    }
    return models;
  }
}
