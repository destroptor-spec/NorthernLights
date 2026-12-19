// HTTP for the native adapters (#326): one request with a deadline, retries
// on rate limits and server errors (as the OpenAI SDK does), and every
// failure as a typed, redacted AiError. No vendor SDK: each adapter speaks
// its provider's JSON over fetch.
import { AiError, redactSecrets } from './errors';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface AiHttpOptions {
  fetch?: FetchLike;
  signal?: AbortSignal;
  /** Whole request, retries included. */
  timeoutMs?: number;
  maxRetries?: number;
  /** Values never to show in an error. */
  secrets: Array<string | null | undefined>;
  /** Tools went with the request: a 400-type refusal is about them. */
  sentTools?: boolean;
  /** Turns a provider's error body into its message and kind. */
  describeError?: (status: number, body: unknown, headers: Headers) => { message?: string; kind?: AiError['code'] | null };
}

export const DEFAULT_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_RETRIES = 2;

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(attempt: number, headers: Headers | null): number {
  const after = headers?.get('retry-after');
  const seconds = after ? Number(after) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  return Math.min(500 * 2 ** attempt, 8_000) * (0.75 + Math.random() * 0.5);
}

function bodyMessage(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body.trim() ? body.trim().slice(0, 500) : undefined;
  const record = body as Record<string, any>;
  const error = record.error;
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  if (typeof record.message === 'string') return record.message;
  if (typeof record.Message === 'string') return record.Message;
  return undefined;
}

/** The AiError for an HTTP failure: by status, unless the provider's body says more. */
export function httpError(status: number, body: unknown, headers: Headers, options: Pick<AiHttpOptions, 'secrets' | 'sentTools' | 'describeError'>): AiError {
  const described = options.describeError?.(status, body, headers) ?? {};
  const raw = described.message ?? bodyMessage(body) ?? `HTTP ${status}`;
  const message = redactSecrets(raw, options.secrets);
  const kind = described.kind ?? null;
  if (kind === 'unsupported') return new AiError('unsupported', `The AI took no tools: ${message}`, status, 'tools');
  if (kind) return new AiError(kind, kindMessage(kind, message), status);
  if (status === 401 || status === 403) return new AiError('auth', `The AI provider refused the credentials: ${message}`, status);
  if (status === 429 || status === 529) return new AiError('rate-limit', `The AI provider is rate limiting: ${message}`, status);
  if (status === 408 || status === 504) return new AiError('timeout', 'The AI took too long to answer', status);
  if (options.sentTools && (status === 400 || status === 422 || status === 501) && /tool|function/i.test(message)) {
    return new AiError('unsupported', `The AI took no tools: ${message}`, status, 'tools');
  }
  if (status === 404) return new AiError('model-unavailable', `The model is not available: ${message}`, status);
  return new AiError('provider', message, status);
}

function kindMessage(kind: AiError['code'], message: string): string {
  switch (kind) {
    case 'auth': return `The AI provider refused the credentials: ${message}`;
    case 'rate-limit': return `The AI provider is rate limiting: ${message}`;
    case 'model-unavailable': return `The model is not available: ${message}`;
    case 'timeout': return 'The AI took too long to answer';
    default: return message;
  }
}

/**
 * Sends one JSON request and returns the parsed JSON answer. `init` is
 * built per attempt (a signed request carries its time).
 */
export async function requestJson<T = any>(
  url: string,
  init: () => Promise<RequestInit> | RequestInit,
  options: AiHttpOptions,
): Promise<T> {
  const doFetch = options.fetch ?? ((input, req) => fetch(input, req));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new AiError('timeout', 'The AI took too long to answer')), timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  const stopped = () => {
    if (options.signal?.aborted) return new AiError('cancelled', 'Cancelled');
    if (deadline.signal.aborted) return new AiError('timeout', 'The AI took too long to answer');
    return null;
  };
  try {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await doFetch(url, { ...(await init()), signal });
      } catch (error) {
        const halted = stopped();
        if (halted) throw halted;
        if (attempt < maxRetries) {
          await wait(retryDelay(attempt, null), signal).catch(() => {});
          const after = stopped();
          if (after) throw after;
          continue;
        }
        const detail = redactSecrets(String((error as Error)?.cause ?? (error as Error)?.message ?? error), options.secrets);
        throw new AiError('unreachable', `Could not reach the AI provider: ${detail}`);
      }
      const text = await response.text().catch(() => '');
      let body: unknown = text;
      try { body = text ? JSON.parse(text) : null; } catch { /* not JSON: keep the text */ }
      if (response.ok) {
        if (body === null || typeof body !== 'object') {
          throw new AiError('provider', redactSecrets(`The AI provider sent an answer that isn't JSON: ${text.slice(0, 200)}`, options.secrets), response.status);
        }
        return body as T;
      }
      if (RETRYABLE.has(response.status) && attempt < maxRetries) {
        await wait(retryDelay(attempt, response.headers), signal).catch(() => {});
        const after = stopped();
        if (after) throw after;
        continue;
      }
      throw httpError(response.status, body, response.headers, options);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** A tool call's arguments as an object (models sometimes send none, or broken JSON). */
export function parseArguments(text: string): Record<string, unknown> {
  if (!text?.trim()) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
  } catch {
    return { raw: text };
  }
}

/** A tool result as an object (Gemini and Bedrock take JSON objects). */
export function resultObject(content: string): Record<string, unknown> {
  try {
    const value = JSON.parse(content);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : { result: value };
  } catch {
    return { result: content };
  }
}

/** The tool name each earlier call id was for (Gemini and Ollama answer by name). */
export function toolNamesById(messages: Array<{ role: string; toolCalls?: Array<{ id: string; name: string }> }>): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
  return names;
}

export function trimSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}
