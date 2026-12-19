/**
 * @jest-environment node
 *
 * The OpenAI-compatible adapter's contract (#323): what goes on the wire,
 * what comes back, and every failure as a typed, redacted AiError.
 */
const create = jest.fn();
const list = jest.fn();
const constructed: Array<Record<string, unknown>> = [];
jest.mock('openai', () => jest.fn().mockImplementation((options: Record<string, unknown>) => {
  constructed.push(options);
  return { chat: { completions: { create } }, models: { list } };
}));

import { AiError } from './errors';
import { OpenAiCompatibleProvider } from './openaiCompatible';

const KEY = 'sk-live-0123456789abcdef';
const provider = () => new OpenAiCompatibleProvider({ baseUrl: 'http://localhost:1234/v1', apiKey: KEY, model: 'local-model' });
const apiError = (status: number | undefined, message: string, name = 'APIError') => Object.assign(new Error(message), { status, name });
const failure = async (promise: Promise<unknown>) => promise.then(() => { throw new Error('resolved'); }, (error) => error as AiError);

beforeEach(() => {
  create.mockReset();
  list.mockReset();
  constructed.length = 0;
});

describe('OpenAI-compatible adapter', () => {
  it('sends the messages and tools in the Chat Completions shape and reads the answer back', async () => {
    create.mockResolvedValue({
      choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{"q":"x"}' } }] } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    });
    const result = await provider().chat({
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: null, toolCalls: [{ id: 'c0', name: 'look', arguments: '{}' }] },
        { role: 'tool', toolCallId: 'c0', content: '{"ok":true}' },
      ],
      tools: [{ name: 'look', description: 'Looks.', parameters: { type: 'object', properties: {} } }],
      toolChoice: 'none',
      timeoutMs: 5000,
      maxRetries: 0,
    });
    expect(constructed[0]).toEqual({ baseURL: 'http://localhost:1234/v1', apiKey: KEY });
    const [body, options] = create.mock.calls[0];
    expect(body).toEqual({
      model: 'local-model',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'look', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c0', content: '{"ok":true}' },
      ],
      tools: [{ type: 'function', function: { name: 'look', description: 'Looks.', parameters: { type: 'object', properties: {} } } }],
      tool_choice: 'none',
    });
    expect(options).toMatchObject({ timeout: 5000, maxRetries: 0 });
    expect(result).toEqual({
      text: null,
      toolCalls: [{ id: 'c1', name: 'look', arguments: '{"q":"x"}' }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 12, outputTokens: 3 },
    });
  });

  it('sends no tools field without tools, and keeps the SDK defaults unless asked', async () => {
    create.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] });
    const result = await provider().chat({ messages: [{ role: 'user', content: 'Hi' }] });
    expect(create.mock.calls[0][0]).toEqual({ model: 'local-model', messages: [{ role: 'user', content: 'Hi' }] });
    expect(create.mock.calls[0][1]).toEqual({ signal: undefined });
    expect(result).toMatchObject({ text: 'OK', toolCalls: [], usage: null });
  });

  it('lists the models', async () => {
    list.mockResolvedValue({ data: [{ id: 'a' }, { id: 'b' }] });
    await expect(provider().listModels()).resolves.toEqual(['a', 'b']);
  });

  it.each([
    ['a refused key', apiError(401, `Incorrect API key provided: ${KEY}`), 'auth'],
    ['no permission', apiError(403, 'Forbidden'), 'auth'],
    ['a rate limit', apiError(429, 'Too many requests'), 'rate-limit'],
    ['a timeout', apiError(undefined, 'Request timed out.', 'APIConnectionTimeoutError'), 'timeout'],
    ['a server that is down', apiError(undefined, 'Connection error.', 'APIConnectionError'), 'unreachable'],
    ['an unknown model', apiError(404, 'The model `gone` does not exist'), 'model-unavailable'],
    ['a server error', apiError(500, 'Internal error'), 'provider'],
  ])('turns %s into a typed error', async (_label, error, code) => {
    create.mockRejectedValue(error);
    const thrown = await failure(provider().chat({ messages: [{ role: 'user', content: 'Hi' }] }));
    expect(thrown).toBeInstanceOf(AiError);
    expect(thrown.code).toBe(code);
    expect(thrown.message).not.toContain(KEY);
  });

  it('says a request with tools was refused for the tools', async () => {
    create.mockRejectedValue(apiError(400, '"tools" is not supported by this model'));
    const thrown = await failure(provider().chat({ messages: [{ role: 'user', content: 'Hi' }], tools: [{ name: 't', description: 'd', parameters: {} }] }));
    expect(thrown).toMatchObject({ code: 'unsupported', capability: 'tools', status: 400 });
  });

  it('reports a cancelled request as cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    create.mockRejectedValue(apiError(undefined, 'Request was aborted.', 'APIUserAbortError'));
    const thrown = await failure(provider().chat({ messages: [{ role: 'user', content: 'Hi' }], signal: controller.signal }));
    expect(thrown.code).toBe('cancelled');
  });

  it('keeps the key out of a failed model list too', async () => {
    list.mockRejectedValue(apiError(401, `Bad key ${KEY}, also Bearer abc.def`));
    const thrown = await failure(provider().listModels());
    expect(thrown.code).toBe('auth');
    expect(thrown.message).not.toContain(KEY);
    expect(thrown.message).not.toContain('abc.def');
  });
});
