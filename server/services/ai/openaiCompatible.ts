// The OpenAI-compatible adapter: OpenAI itself and every server that speaks
// its Chat Completions protocol (LM Studio, Ollama's /v1, OpenRouter, vLLM,
// Mistral, DeepSeek, xAI…). Whether a model takes tools is per model here.
import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import { AiError, redactSecrets } from './errors';
import type { AiCapabilities, AiChatRequest, AiChatResult, AiMessage, AiProvider } from './types';

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
}

function toWire(message: AiMessage): ChatCompletionMessageParam {
  switch (message.role) {
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    case 'assistant':
      return message.toolCalls?.length
        ? {
            role: 'assistant',
            content: message.content,
            tool_calls: message.toolCalls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments } })),
          }
        : { role: 'assistant', content: message.content ?? '' };
    default:
      return { role: message.role, content: message.content };
  }
}

/** The vendor error as an AiError, with the key and anything key-shaped taken out. */
export function toAiError(error: unknown, context: { apiKey: string; sentTools: boolean; signal?: AbortSignal }): AiError {
  if (error instanceof AiError) return error;
  const raw = error as { status?: number; name?: string; message?: string; code?: string };
  const message = redactSecrets(String(raw?.message || 'The AI did not answer'), [context.apiKey]);
  const status = typeof raw?.status === 'number' ? raw.status : null;
  if (context.signal?.aborted || raw?.name === 'APIUserAbortError' || raw?.name === 'AbortError') return new AiError('cancelled', 'Cancelled', status);
  if (raw?.name === 'APIConnectionTimeoutError' || (status === null && /timed? ?out/i.test(message))) return new AiError('timeout', 'The AI took too long to answer', status);
  if (raw?.name === 'APIConnectionError' || (status === null && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|connection/i.test(message))) {
    return new AiError('unreachable', `Could not reach the AI server: ${message}`, status);
  }
  if (status === 401 || status === 403) return new AiError('auth', `The AI server refused the API key: ${message}`, status);
  if (status === 429) return new AiError('rate-limit', `The AI server is rate limiting: ${message}`, status);
  // A server or model that takes no tools answers the request with them as invalid.
  if (context.sentTools && (status === 400 || status === 404 || status === 422 || status === 501)) {
    return new AiError('unsupported', `The AI took no tools: ${message}`, status, 'tools');
  }
  if (status === 404 || (status === 400 && /model/i.test(message))) return new AiError('model-unavailable', `The model is not available: ${message}`, status);
  return new AiError('provider', message, status);
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id = 'openai-compatible';
  readonly capabilities: AiCapabilities = { modelDiscovery: true, tools: 'per-model' };
  readonly model: string;
  private readonly client: OpenAI;
  private readonly apiKey: string;

  constructor(options: OpenAiCompatibleOptions) {
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.client = new OpenAI({ baseURL: options.baseUrl, apiKey: options.apiKey });
  }

  async chat(request: AiChatRequest): Promise<AiChatResult> {
    const sentTools = Boolean(request.tools?.length);
    const tools: ChatCompletionTool[] | undefined = sentTools
      ? request.tools!.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))
      : undefined;
    try {
      const response = await this.client.chat.completions.create({
        model: this.model,
        messages: request.messages.map(toWire),
        ...(tools ? { tools, tool_choice: request.toolChoice ?? 'auto' } : {}),
      }, {
        signal: request.signal,
        ...(request.timeoutMs !== undefined ? { timeout: request.timeoutMs } : {}),
        ...(request.maxRetries !== undefined ? { maxRetries: request.maxRetries } : {}),
      });
      const choice = response.choices?.[0];
      const message = choice?.message;
      return {
        text: message?.content ?? null,
        toolCalls: (message?.tool_calls ?? [])
          .filter(call => call.type === 'function')
          .map(call => ({ id: call.id, name: call.function.name, arguments: call.function.arguments ?? '' })),
        finishReason: choice?.finish_reason ?? null,
        usage: response.usage
          ? { inputTokens: response.usage.prompt_tokens ?? null, outputTokens: response.usage.completion_tokens ?? null }
          : null,
      };
    } catch (error) {
      throw toAiError(error, { apiKey: this.apiKey, sentTools, signal: request.signal });
    }
  }

  async listModels(signal?: AbortSignal): Promise<string[] | null> {
    try {
      const page = await this.client.models.list({ signal });
      return page.data.map(model => model.id);
    } catch (error) {
      throw toAiError(error, { apiKey: this.apiKey, sentTools: false, signal });
    }
  }
}
