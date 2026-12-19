// Ollama's own API (#326): /api/chat and /api/tags, for servers without the
// OpenAI compatibility layer. Whether a model takes tools is per model.
import { randomUUID } from 'crypto';
import { requestJson, toolNamesById, trimSlashes, parseArguments, type FetchLike } from './http';
import type { AiCapabilities, AiChatRequest, AiChatResult, AiMessage, AiProvider } from './types';

export interface OllamaOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  fetch?: FetchLike;
}

/** The server's root: "http://host:11434/v1" or ".../api" typed by habit point to the same place. */
export function ollamaRoot(baseUrl: string): string {
  let root = trimSlashes(baseUrl || 'http://localhost:11434');
  if (!/^https?:\/\//i.test(root)) root = `http://${root}`;
  for (const suffix of ['/v1', '/api']) if (root.toLowerCase().endsWith(suffix)) root = root.slice(0, -suffix.length);
  return trimSlashes(root);
}

export function toOllamaMessages(messages: AiMessage[]): Array<Record<string, unknown>> {
  const names = toolNamesById(messages);
  return messages.map(message => {
    if (message.role === 'tool') return { role: 'tool', content: message.content, tool_name: names.get(message.toolCallId) ?? 'tool' };
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        content: message.content ?? '',
        ...(message.toolCalls?.length
          ? { tool_calls: message.toolCalls.map(call => ({ function: { name: call.name, arguments: parseArguments(call.arguments) } })) }
          : {}),
      };
    }
    return { role: message.role, content: message.content };
  });
}

function describeError(status: number, body: any) {
  const message: string | undefined = typeof body?.error === 'string' ? body.error : undefined;
  if (/does not support tools/i.test(message ?? '')) return { message, kind: 'unsupported' as const };
  if (status === 404 || /model .* not found|pull the model/i.test(message ?? '')) return { message, kind: 'model-unavailable' as const };
  return { message, kind: null };
}

export class OllamaProvider implements AiProvider {
  readonly id = 'ollama';
  readonly capabilities: AiCapabilities = { modelDiscovery: true, tools: 'per-model' };
  readonly model: string;
  private readonly root: string;
  private readonly options: OllamaOptions;

  constructor(options: OllamaOptions) {
    this.options = options;
    this.model = options.model;
    this.root = ollamaRoot(options.baseUrl);
  }

  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}) };
  }

  async chat(request: AiChatRequest): Promise<AiChatResult> {
    // Ollama has no tool_choice: the last round of a tool loop goes without tools.
    const sentTools = Boolean(request.tools?.length) && request.toolChoice !== 'none';
    const body = {
      model: this.model,
      messages: toOllamaMessages(request.messages),
      stream: false,
      ...(sentTools ? { tools: request.tools!.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) } : {}),
    };
    const response: any = await requestJson(`${this.root}/api/chat`, () => ({ method: 'POST', headers: this.headers(), body: JSON.stringify(body) }), {
      fetch: this.options.fetch, signal: request.signal, timeoutMs: request.timeoutMs, maxRetries: request.maxRetries,
      secrets: [this.options.apiKey], sentTools, describeError,
    });
    const message = response.message ?? {};
    const calls: any[] = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    return {
      text: typeof message.content === 'string' && message.content ? message.content : null,
      toolCalls: calls.filter(call => call?.function?.name).map(call => ({
        id: typeof call.id === 'string' ? call.id : `call_${randomUUID()}`,
        name: String(call.function.name),
        arguments: typeof call.function.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function.arguments ?? {}),
      })),
      finishReason: response.done_reason ?? null,
      usage: response.prompt_eval_count !== undefined || response.eval_count !== undefined
        ? { inputTokens: response.prompt_eval_count ?? null, outputTokens: response.eval_count ?? null }
        : null,
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[] | null> {
    const response: any = await requestJson(`${this.root}/api/tags`, () => ({ method: 'GET', headers: this.headers() }), {
      fetch: this.options.fetch, signal, timeoutMs: 30_000, maxRetries: 1, secrets: [this.options.apiKey], describeError,
    });
    return (response.models ?? []).map((model: any) => String(model.model ?? model.name)).filter(Boolean);
  }
}
