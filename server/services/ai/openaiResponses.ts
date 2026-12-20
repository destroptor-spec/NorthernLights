// The OpenAI entry: OpenAI's API through its Responses interface. OpenAI
// documents tool calling there: newer models (gpt-6.1-terra) refuse function
// tools on Chat Completions while they reason. Servers that only copy
// OpenAI's protocol (LM Studio, OpenRouter, vLLM…) stay on Chat Completions
// (openaiCompatible.ts); OpenAI's address typed there comes here too.
import type OpenAI from 'openai';
import type { FunctionTool, Response, ResponseInputItem } from 'openai/resources/responses/responses';
import { isOpenAiAddress } from '../../../shared/aiProviders';
import { AiError, redactSecrets } from './errors';
import { OpenAiCompatibleProvider, toAiError } from './openaiCompatible';
import type { AiChatRequest, AiChatResult, AiMessage, AiToolCall } from './types';

/** OpenAI's own server (api.openai.com, and its regional hosts such as eu.api.openai.com). */
export const isOpenAiApi = isOpenAiAddress;

/**
 * The model's reasoning before a tool call, as OpenAI sent it (encrypted:
 * nothing is stored at OpenAI). It goes back with the call, so the model
 * carries on from its own reasoning when it gets the tool's result.
 */
type ReasoningItems = Extract<ResponseInputItem, { type: 'reasoning' }>[];

function toInput(messages: AiMessage[]): ResponseInputItem[] {
  const input: ResponseInputItem[] = [];
  for (const message of messages) {
    switch (message.role) {
      case 'tool':
        input.push({ type: 'function_call_output', call_id: message.toolCallId, output: message.content });
        break;
      case 'assistant': {
        const reasoning = (message.toolCalls?.[0]?.providerData?.reasoning ?? []) as ReasoningItems;
        input.push(...reasoning);
        if (message.content) input.push({ role: 'assistant', content: message.content });
        for (const call of message.toolCalls ?? []) {
          input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments });
        }
        break;
      }
      default:
        input.push({ role: message.role, content: message.content });
    }
  }
  return input;
}

function fromResponse(response: Response): AiChatResult {
  const texts: string[] = [];
  const reasoning: ReasoningItems = [];
  const toolCalls: AiToolCall[] = [];
  for (const item of response.output) {
    if (item.type === 'reasoning') reasoning.push(item);
    else if (item.type === 'function_call') toolCalls.push({ id: item.call_id, name: item.name, arguments: item.arguments ?? '' });
    else if (item.type === 'message') {
      for (const part of item.content) if (part.type === 'output_text') texts.push(part.text);
    }
  }
  if (toolCalls.length && reasoning.length) toolCalls[0].providerData = { reasoning };
  const finishReason = toolCalls.length
    ? 'tool_calls'
    : response.status === 'incomplete'
      ? (response.incomplete_details?.reason === 'max_output_tokens' ? 'length' : response.incomplete_details?.reason ?? 'incomplete')
      : 'stop';
  const text = texts.join('');
  return {
    text: text || null,
    toolCalls,
    finishReason,
    usage: response.usage ? { inputTokens: response.usage.input_tokens ?? null, outputTokens: response.usage.output_tokens ?? null } : null,
  };
}

export class OpenAiResponsesProvider extends OpenAiCompatibleProvider {
  override readonly id: string;

  constructor(options: ConstructorParameters<typeof OpenAiCompatibleProvider>[0], id: 'openai' | 'openai-compatible' = 'openai') {
    super(options);
    this.id = id;
  }

  override async chat(request: AiChatRequest): Promise<AiChatResult> {
    const sentTools = Boolean(request.tools?.length);
    const tools: FunctionTool[] | undefined = sentTools
      ? request.tools!.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }))
      : undefined;
    try {
      const response = await (this.client as OpenAI).responses.create({
        model: this.model,
        input: toInput(request.messages),
        // Nothing kept at OpenAI; the reasoning comes back encrypted instead.
        store: false,
        include: ['reasoning.encrypted_content'],
        ...(tools ? { tools, tool_choice: request.toolChoice ?? 'auto' } : {}),
      }, {
        signal: request.signal,
        ...(request.timeoutMs !== undefined ? { timeout: request.timeoutMs } : {}),
        ...(request.maxRetries !== undefined ? { maxRetries: request.maxRetries } : {}),
      });
      if (!Array.isArray((response as { output?: unknown })?.output)) {
        throw new AiError('provider', redactSecrets(`OpenAI sent an answer that isn't a response: ${String(typeof response === 'string' ? response : JSON.stringify(response)).slice(0, 200)}`, [this.apiKey]));
      }
      if (response.status === 'failed') {
        throw new AiError('provider', redactSecrets(`OpenAI could not answer: ${response.error?.message ?? 'no reason given'}`, [this.apiKey]));
      }
      return fromResponse(response);
    } catch (error) {
      throw toAiError(error, { apiKey: this.apiKey, sentTools, signal: request.signal });
    }
  }
}
