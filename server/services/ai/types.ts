// The provider-neutral AI contract (#21, #323). Every AI feature talks to an
// AiProvider; only adapters (openaiCompatible.ts, and the native ones of
// #326) know a vendor's wire format.

export type AiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: AiToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

/** A tool the AI may ask Norsona to run: JSON Schema parameters. */
export interface AiToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** The AI asking for a tool; `arguments` is the raw JSON text it sent. */
export interface AiToolCall {
  id: string;
  name: string;
  arguments: string;
  /**
   * What the adapter needs to send the call back as it came (Gemini's
   * thought signature); kept as is by the tool loop, read only by the adapter.
   */
  providerData?: Record<string, unknown>;
}

export interface AiChatRequest {
  messages: AiMessage[];
  tools?: AiToolSpec[];
  /** 'none' asks for an answer now (the last round of a tool loop). */
  toolChoice?: 'auto' | 'none';
  signal?: AbortSignal;
  /** Per request; the adapter's default otherwise. */
  timeoutMs?: number;
  /** Retries on rate limits and server errors; the adapter's default otherwise. */
  maxRetries?: number;
}

export interface AiChatResult {
  text: string | null;
  toolCalls: AiToolCall[];
  /** As the provider says it: 'stop', 'length', 'tool_calls', …; null when not given. */
  finishReason: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
}

/**
 * Tool calling for the configured model. Native providers declare it; for
 * OpenAI-compatible servers it depends on the model, so the connection test
 * finds out ('untested' until then).
 */
export type AiToolSupport = 'supported' | 'unsupported' | 'untested';

export interface AiCapabilities {
  /** The provider can list its models; otherwise the model id is typed in. */
  modelDiscovery: boolean;
  /** 'declared': the provider always takes tools; 'per-model': ask the connection test. */
  tools: 'declared' | 'per-model' | 'none';
}

export interface AiProvider {
  /** The adapter (shared/aiProviders.ts AI_PROVIDER_IDS). */
  readonly id: string;
  readonly model: string;
  readonly capabilities: AiCapabilities;
  chat(request: AiChatRequest): Promise<AiChatResult>;
  /** The provider's models, or null when it can't list them. */
  listModels(signal?: AbortSignal): Promise<string[] | null>;
}
