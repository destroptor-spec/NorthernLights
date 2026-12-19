// Google Gemini (#326): the Gemini API with an AI Studio key, and Vertex AI
// in the admin's own Google Cloud project with a service account. Both take
// the same generateContent body; only the address and the sign-in differ.
import { randomUUID } from 'crypto';
import { AiError } from './errors';
import { googleAccessToken, parseServiceAccount, type ServiceAccount } from './googleAuth';
import { requestJson, resultObject, toolNamesById, trimSlashes, parseArguments, type FetchLike } from './http';
import type { AiCapabilities, AiChatRequest, AiChatResult, AiMessage, AiProvider } from './types';

type Part = Record<string, unknown>;
interface Content { role: 'user' | 'model'; parts: Part[] }

/** Schema keywords Gemini's function declarations accept (an OpenAPI subset). */
const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'anyOf', 'title']);

/** A JSON Schema as Gemini takes it: unknown keywords dropped, ["x", "null"] as nullable. */
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (!SCHEMA_KEYS.has(key)) continue;
    if (key === 'type' && Array.isArray(value)) {
      const types = value.filter(type => type !== 'null');
      out.type = types[0] ?? 'string';
      if (types.length < value.length) out.nullable = true;
    } else if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, geminiSchema(sub)]));
    } else if (key === 'items' || key === 'anyOf') {
      out[key] = geminiSchema(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** System text apart; tool answers by name; turns merged so roles alternate. */
export function toGeminiContents(messages: AiMessage[]): { system: string; contents: Content[] } {
  const names = toolNamesById(messages);
  // A functionResponse answers by the id Gemini gave its call, when it gave one.
  const givenIds = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) if (typeof call.providerData?.id === 'string') givenIds.set(call.id, call.providerData.id);
  }
  const system: string[] = [];
  const contents: Content[] = [];
  const push = (role: Content['role'], parts: Part[]) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const message of messages) {
    if (message.role === 'system') system.push(message.content);
    else if (message.role === 'user') push('user', [{ text: message.content }]);
    else if (message.role === 'tool') {
      const providerId = givenIds.get(message.toolCallId);
      push('user', [{
        functionResponse: {
          name: names.get(message.toolCallId) ?? 'tool',
          ...(providerId ? { id: providerId } : {}),
          response: resultObject(message.content),
        },
      }]);
    } else if (message.role === 'assistant') {
      const parts: Part[] = [];
      if (message.content?.trim()) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) {
        const data = call.providerData ?? {};
        parts.push({
          functionCall: { name: call.name, args: parseArguments(call.arguments), ...(typeof data.id === 'string' ? { id: data.id } : {}) },
          ...(typeof data.thoughtSignature === 'string' ? { thoughtSignature: data.thoughtSignature } : {}),
        });
      }
      push('model', parts.length ? parts : [{ text: '' }]);
    }
  }
  return { system: system.join('\n\n'), contents };
}

function describeError(status: number, body: any) {
  const message: string | undefined = body?.error?.message ?? (Array.isArray(body) ? body[0]?.error?.message : undefined);
  const state: string | undefined = body?.error?.status ?? (Array.isArray(body) ? body[0]?.error?.status : undefined);
  if (state === 'UNAUTHENTICATED' || state === 'PERMISSION_DENIED' || (status === 400 && /API key not valid/i.test(message ?? ''))) return { message, kind: 'auth' as const };
  if (state === 'RESOURCE_EXHAUSTED') return { message, kind: 'rate-limit' as const };
  if (state === 'NOT_FOUND') return { message, kind: 'model-unavailable' as const };
  if (/function calling is not enabled|does not support (function|tool)/i.test(message ?? '')) return { message, kind: 'unsupported' as const };
  return { message, kind: null };
}

interface GeminiTarget {
  /** generateContent's address for the model. */
  url: string;
  headers: Record<string, string>;
  secrets: string[];
}

abstract class GoogleGenAiProvider implements AiProvider {
  abstract readonly id: string;
  abstract readonly capabilities: AiCapabilities;
  readonly model: string;
  protected readonly fetchImpl?: FetchLike;

  constructor(model: string, fetchImpl?: FetchLike) {
    this.model = model.replace(/^models\//, '');
    this.fetchImpl = fetchImpl;
  }

  protected abstract target(): Promise<GeminiTarget>;
  abstract listModels(signal?: AbortSignal): Promise<string[] | null>;

  async chat(request: AiChatRequest): Promise<AiChatResult> {
    const sentTools = Boolean(request.tools?.length);
    const { system, contents } = toGeminiContents(request.messages);
    const body = {
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(sentTools ? {
        tools: [{ functionDeclarations: request.tools!.map(tool => ({ name: tool.name, description: tool.description, parameters: geminiSchema(tool.parameters) })) }],
        toolConfig: { functionCallingConfig: { mode: request.toolChoice === 'none' ? 'NONE' : 'AUTO' } },
      } : {}),
    };
    const target = await this.target();
    const response: any = await requestJson(target.url, () => ({
      method: 'POST', headers: { 'content-type': 'application/json', ...target.headers }, body: JSON.stringify(body),
    }), { fetch: this.fetchImpl, signal: request.signal, timeoutMs: request.timeoutMs, maxRetries: request.maxRetries, secrets: target.secrets, sentTools, describeError });
    const candidate = response.candidates?.[0];
    if (!candidate) {
      const blocked = response.promptFeedback?.blockReason;
      throw new AiError('provider', blocked ? `The AI provider blocked the request: ${blocked}` : 'The AI provider sent no answer');
    }
    const parts: any[] = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
    const text = parts.filter(part => typeof part.text === 'string' && !part.thought).map(part => part.text).join('');
    return {
      text: text || null,
      toolCalls: parts.filter(part => part.functionCall?.name).map(part => ({
        id: typeof part.functionCall.id === 'string' ? part.functionCall.id : `call_${randomUUID()}`,
        name: String(part.functionCall.name),
        arguments: JSON.stringify(part.functionCall.args ?? {}),
        providerData: {
          ...(typeof part.functionCall.id === 'string' ? { id: part.functionCall.id } : {}),
          ...(typeof part.thoughtSignature === 'string' ? { thoughtSignature: part.thoughtSignature } : {}),
        },
      })),
      finishReason: candidate.finishReason ?? null,
      usage: response.usageMetadata
        ? { inputTokens: response.usageMetadata.promptTokenCount ?? null, outputTokens: response.usageMetadata.candidatesTokenCount ?? null }
        : null,
    };
  }
}

export interface GeminiOptions { apiKey: string; model: string; baseUrl?: string; fetch?: FetchLike }

export class GeminiProvider extends GoogleGenAiProvider {
  readonly id = 'gemini';
  readonly capabilities: AiCapabilities = { modelDiscovery: true, tools: 'per-model' };
  private readonly apiKey: string;
  private readonly base: string;

  constructor(options: GeminiOptions) {
    super(options.model, options.fetch);
    this.apiKey = options.apiKey;
    this.base = trimSlashes(options.baseUrl || 'https://generativelanguage.googleapis.com');
  }

  protected async target(): Promise<GeminiTarget> {
    return {
      url: `${this.base}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`,
      headers: { 'x-goog-api-key': this.apiKey },
      secrets: [this.apiKey],
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[] | null> {
    const models: string[] = [];
    let token = '';
    for (let page = 0; page < 10; page += 1) {
      const response: any = await requestJson(`${this.base}/v1beta/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`,
        () => ({ method: 'GET', headers: { 'x-goog-api-key': this.apiKey } }),
        { fetch: this.fetchImpl, signal, timeoutMs: 30_000, maxRetries: 1, secrets: [this.apiKey], describeError });
      for (const model of response.models ?? []) {
        if (Array.isArray(model.supportedGenerationMethods) && !model.supportedGenerationMethods.includes('generateContent')) continue;
        if (model.name) models.push(String(model.name).replace(/^models\//, ''));
      }
      if (!response.nextPageToken) break;
      token = String(response.nextPageToken);
    }
    return models;
  }
}

export interface VertexOptions { project: string; location: string; serviceAccount: string; model: string; fetch?: FetchLike }

export class VertexProvider extends GoogleGenAiProvider {
  readonly id = 'vertex';
  readonly capabilities: AiCapabilities = { modelDiscovery: false, tools: 'per-model' };
  private readonly project: string;
  private readonly location: string;
  private readonly account: ServiceAccount;

  constructor(options: VertexOptions) {
    super(options.model, options.fetch);
    this.project = options.project;
    this.location = options.location || 'global';
    this.account = parseServiceAccount(options.serviceAccount);
  }

  protected async target(): Promise<GeminiTarget> {
    const token = await googleAccessToken(this.account, this.fetchImpl);
    const host = this.location === 'global' ? 'aiplatform.googleapis.com' : `${this.location}-aiplatform.googleapis.com`;
    const model = this.model.includes('/') ? this.model : `publishers/google/models/${this.model}`;
    return {
      url: `https://${host}/v1/projects/${encodeURIComponent(this.project)}/locations/${encodeURIComponent(this.location)}/${model}:generateContent`,
      headers: { authorization: `Bearer ${token}` },
      secrets: [this.account.private_key, token],
    };
  }

  async listModels(): Promise<string[] | null> {
    return null;
  }
}
