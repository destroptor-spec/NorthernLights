/**
 * @jest-environment node
 *
 * The adapter contract (#21, #326): every provider, given its own wire
 * format, answers text, asks for tools and takes their results back, and
 * turns every failure into the same typed, redacted AiError: malformed
 * answers, refused credentials, rate limits (retried), timeouts, missing
 * models, refused tools, cancelling and an unreachable server.
 */
import { generateKeyPairSync } from 'crypto';
import { makeLlmConfig } from './config';
import { forgetGoogleTokens } from './googleAuth';
import { createAiProvider } from './index';
import type { AiChatRequest, AiMessage, AiProvider, AiToolCall } from './types';

type Answer = { status?: number; body: unknown; headers?: Record<string, string> };
type Call = { url: string; method: string; headers: Record<string, string>; body: any };

const SECRET = 'sekret-key-0123456789';
const PING = { name: 'norsona_ping', description: 'Answers pong.', parameters: { type: 'object', properties: { word: { type: ['string', 'null'] } }, required: ['word'], additionalProperties: false } };

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SERVICE_ACCOUNT = JSON.stringify({ type: 'service_account', client_email: 'norsona@project.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' });

interface Spec {
  name: string;
  config: ReturnType<typeof makeLlmConfig>;
  /** The secret a failure must never show. */
  secret: string;
  chatUrl: RegExp;
  text(content: string): unknown;
  toolCall(): unknown;
  /** The request body for the round trip after a tool call (toolChoice 'none'). */
  checkRoundTrip(body: any, call: AiToolCall): void;
  refusedTools: Answer;
  missingModel: Answer;
  rateLimited: Answer;
  models?: { body: unknown; expected: string[] };
}

const openAiText = (content: string) => ({ id: 'x', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
const openAiTool = () => ({ id: 'x', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'norsona_ping', arguments: '{"word":"norsona"}' } }] } }] });
const openAiRoundTrip = (body: any, call: AiToolCall) => {
  expect(body.messages[0]).toEqual({ role: 'system', content: 'Be brief.' });
  expect(body.messages[2].tool_calls[0]).toMatchObject({ id: call.id, function: { name: 'norsona_ping', arguments: '{"word":"norsona"}' } });
  expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: call.id, content: '{"pong":true}' });
  expect(body.tool_choice).toBe('none');
};
const geminiText = (content: string) => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }, { text: content }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } });
const geminiTool = () => ({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'norsona_ping', args: { word: 'norsona' } }, thoughtSignature: 'SIG' }] }, finishReason: 'STOP' }] });
const geminiRoundTrip = (body: any) => {
  expect(body.systemInstruction).toEqual({ parts: [{ text: 'Be brief.' }] });
  expect(body.contents[1]).toEqual({ role: 'model', parts: [{ functionCall: { name: 'norsona_ping', args: { word: 'norsona' } }, thoughtSignature: 'SIG' }] });
  expect(body.contents[2]).toEqual({ role: 'user', parts: [{ functionResponse: { name: 'norsona_ping', response: { pong: true } } }] });
  expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: 'NONE' } });
  // Gemini's schema subset: ["string", "null"] as nullable, unknown keywords dropped.
  expect(body.tools[0].functionDeclarations[0].parameters).toEqual({ type: 'object', properties: { word: { type: 'string', nullable: true } }, required: ['word'] });
};
const googleError = (code: number, status: string, message: string): Answer => ({ status: code, body: { error: { code, status, message } } });

const SPECS: Spec[] = [
  {
    name: 'openai-compatible',
    config: makeLlmConfig('openai-compatible', { baseUrl: 'http://llm.test/v1', apiKey: SECRET, model: 'qwen' }),
    secret: SECRET,
    chatUrl: /^http:\/\/llm\.test\/v1\/chat\/completions$/,
    text: openAiText,
    toolCall: openAiTool,
    checkRoundTrip: openAiRoundTrip,
    refusedTools: { status: 400, body: { error: { message: 'tools are not supported' } } },
    missingModel: { status: 404, body: { error: { message: 'model qwen not found' } } },
    rateLimited: { status: 429, body: { error: { message: 'slow down' } } },
    models: { body: { object: 'list', data: [{ id: 'qwen', object: 'model' }] }, expected: ['qwen'] },
  },
  {
    name: 'openai',
    config: makeLlmConfig('openai', { baseUrl: 'https://api.openai.com/v1', apiKey: SECRET, model: 'gpt-6.1-terra' }),
    secret: SECRET,
    chatUrl: /^https:\/\/api\.openai\.com\/v1\/responses$/,
    text: content => ({ id: 'resp_1', object: 'response', status: 'completed', output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: content, annotations: [] }] }], usage: { input_tokens: 3, output_tokens: 1 } }),
    toolCall: () => ({
      id: 'resp_2', object: 'response', status: 'completed',
      output: [
        { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENCRYPTED' },
        { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'norsona_ping', arguments: '{"word":"norsona"}', status: 'completed' },
      ],
    }),
    checkRoundTrip: (body, call) => {
      expect(body.input).toEqual([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Ping it.' },
        // The model's own reasoning goes back before its call (nothing is stored at OpenAI).
        { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENCRYPTED' },
        { type: 'function_call', call_id: call.id, name: 'norsona_ping', arguments: '{"word":"norsona"}' },
        { type: 'function_call_output', call_id: call.id, output: '{"pong":true}' },
      ]);
      expect(body).toMatchObject({ model: 'gpt-6.1-terra', store: false, include: ['reasoning.encrypted_content'], tool_choice: 'none' });
      expect(body.tools[0]).toEqual({ type: 'function', name: 'norsona_ping', description: 'Answers pong.', parameters: PING.parameters, strict: false });
      expect(body.messages).toBeUndefined();
    },
    refusedTools: { status: 400, body: { error: { message: 'Function tools are not supported for this model.', type: 'invalid_request_error', param: 'tools' } } },
    missingModel: { status: 400, body: { error: { message: "The requested model 'gpt-nope' does not exist.", type: 'invalid_request_error', code: 'model_not_found' } } },
    rateLimited: { status: 429, body: { error: { message: 'Rate limit reached', type: 'requests' } } },
    models: { body: { object: 'list', data: [{ id: 'gpt-6.1-terra', object: 'model' }] }, expected: ['gpt-6.1-terra'] },
  },
  {
    name: 'azure-openai',
    config: makeLlmConfig('azure-openai', { baseUrl: 'https://res.openai.azure.com/openai/', apiKey: SECRET, model: 'gpt-dep', apiVersion: '2024-10-21' }),
    secret: SECRET,
    chatUrl: /^https:\/\/res\.openai\.azure\.com\/openai\/deployments\/gpt-dep\/chat\/completions\?api-version=2024-10-21$/,
    text: openAiText,
    toolCall: openAiTool,
    checkRoundTrip: openAiRoundTrip,
    refusedTools: { status: 400, body: { error: { message: 'tools is not supported in this model' } } },
    missingModel: { status: 404, body: { error: { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } } },
    rateLimited: { status: 429, body: { error: { message: 'Rate limit is exceeded.' } } },
  },
  {
    name: 'anthropic',
    config: makeLlmConfig('anthropic', { apiKey: SECRET, model: 'claude-sonnet-5-5', baseUrl: 'https://api.anthropic.com' }),
    secret: SECRET,
    chatUrl: /^https:\/\/api\.anthropic\.com\/v1\/messages$/,
    text: content => ({ content: [{ type: 'text', text: content }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 1 } }),
    toolCall: () => ({ content: [{ type: 'text', text: 'Pinging.' }, { type: 'tool_use', id: 'toolu_1', name: 'norsona_ping', input: { word: 'norsona' } }], stop_reason: 'tool_use' }),
    checkRoundTrip: (body, call) => {
      expect(body.system).toBe('Be brief.');
      expect(body.messages).toEqual([
        { role: 'user', content: [{ type: 'text', text: 'Ping it.' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Pinging.' }, { type: 'tool_use', id: call.id, name: 'norsona_ping', input: { word: 'norsona' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: '{"pong":true}' }] },
      ]);
      expect(body.tool_choice).toEqual({ type: 'none' });
      expect(body.tools[0]).toEqual({ name: 'norsona_ping', description: 'Answers pong.', input_schema: PING.parameters });
      expect(body.max_tokens).toBeGreaterThan(0);
    },
    refusedTools: { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'tools.0: unsupported tool type' } } },
    missingModel: { status: 404, body: { type: 'error', error: { type: 'not_found_error', message: 'model: claude-nope' } } },
    rateLimited: { status: 529, body: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } },
    models: { body: { data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }], has_more: false }, expected: ['claude-sonnet-5-5', 'claude-haiku-5-5'] },
  },
  {
    name: 'gemini',
    config: makeLlmConfig('gemini', { apiKey: SECRET, model: 'models/gemini-2.5-flash' }),
    secret: SECRET,
    chatUrl: /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent$/,
    text: geminiText,
    toolCall: geminiTool,
    checkRoundTrip: geminiRoundTrip,
    refusedTools: googleError(400, 'INVALID_ARGUMENT', 'Function calling is not enabled for models/gemma-3'),
    missingModel: googleError(404, 'NOT_FOUND', 'models/gemini-nope is not found for API version v1beta'),
    rateLimited: googleError(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded'),
    models: {
      body: { models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }] },
      expected: ['gemini-2.5-flash'],
    },
  },
  {
    name: 'vertex',
    config: makeLlmConfig('vertex', { project: 'my-project', region: 'europe-west1', serviceAccount: SERVICE_ACCOUNT, model: 'gemini-2.5-flash' }),
    secret: 'ya29.access-token',
    chatUrl: /^https:\/\/europe-west1-aiplatform\.googleapis\.com\/v1\/projects\/my-project\/locations\/europe-west1\/publishers\/google\/models\/gemini-2\.5-flash:generateContent$/,
    text: geminiText,
    toolCall: geminiTool,
    checkRoundTrip: geminiRoundTrip,
    refusedTools: googleError(400, 'INVALID_ARGUMENT', 'Function calling is not enabled for this model'),
    missingModel: googleError(404, 'NOT_FOUND', 'Publisher Model `gemini-nope` was not found'),
    rateLimited: googleError(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded'),
  },
  {
    name: 'ollama',
    config: makeLlmConfig('ollama', { baseUrl: 'http://ollama.test:11434/v1/', model: 'qwen3:8b' }),
    secret: SECRET,
    chatUrl: /^http:\/\/ollama\.test:11434\/api\/chat$/,
    text: content => ({ model: 'qwen3:8b', message: { role: 'assistant', content }, done: true, done_reason: 'stop', prompt_eval_count: 3, eval_count: 1 }),
    toolCall: () => ({ model: 'qwen3:8b', message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'norsona_ping', arguments: { word: 'norsona' } } }] }, done: true, done_reason: 'stop' }),
    checkRoundTrip: body => {
      expect(body.messages).toEqual([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Ping it.' },
        { role: 'assistant', content: '', tool_calls: [{ function: { name: 'norsona_ping', arguments: { word: 'norsona' } } }] },
        { role: 'tool', content: '{"pong":true}', tool_name: 'norsona_ping' },
      ]);
      expect(body.stream).toBe(false);
      // No tool_choice in Ollama: the last round goes without tools.
      expect(body.tools).toBeUndefined();
    },
    refusedTools: { status: 400, body: { error: 'registry.ollama.ai/library/gemma:2b does not support tools' } },
    missingModel: { status: 404, body: { error: "model 'qwen9' not found" } },
    rateLimited: { status: 429, body: { error: 'too many requests' } },
    models: { body: { models: [{ name: 'qwen3:8b', model: 'qwen3:8b' }, { name: 'llama3.2:latest' }] }, expected: ['qwen3:8b', 'llama3.2:latest'] },
  },
  {
    name: 'bedrock',
    config: makeLlmConfig('bedrock', { region: 'eu-central-1', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: SECRET, model: 'eu.anthropic.claude-sonnet-4-5-20250929-v1:0' }),
    secret: SECRET,
    chatUrl: /^https:\/\/bedrock-runtime\.eu-central-1\.amazonaws\.com\/model\/eu\.anthropic\.claude-sonnet-4-5-20250929-v1%3A0\/converse$/,
    text: content => ({ output: { message: { role: 'assistant', content: [{ text: content }] } }, stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 1 } }),
    toolCall: () => ({ output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 'tooluse_1', name: 'norsona_ping', input: { word: 'norsona' } } }] } }, stopReason: 'tool_use' }),
    checkRoundTrip: (body, call) => {
      expect(body.system).toEqual([{ text: 'Be brief.' }]);
      expect(body.messages).toEqual([
        { role: 'user', content: [{ text: 'Ping it.' }] },
        { role: 'assistant', content: [{ toolUse: { toolUseId: call.id, name: 'norsona_ping', input: { word: 'norsona' } } }] },
        { role: 'user', content: [{ toolResult: { toolUseId: call.id, content: [{ text: '{"pong":true}' }] } }, { text: 'Answer now without calling any tool.' }] },
      ]);
      // Converse has no "none": the tools stay (earlier turns use them).
      expect(body.toolConfig.tools[0].toolSpec).toMatchObject({ name: 'norsona_ping', inputSchema: { json: PING.parameters } });
    },
    refusedTools: { status: 400, body: { message: "This model doesn't support tool use." }, headers: { 'x-amzn-errortype': 'ValidationException:http://internal.amazon.com/coral/com.amazon.bedrock/' } },
    missingModel: { status: 400, body: { message: 'The provided model identifier is invalid.' }, headers: { 'x-amzn-errortype': 'ValidationException:http://internal.amazon.com/coral/com.amazon.bedrock/' } },
    rateLimited: { status: 429, body: { message: 'Too many requests, please wait before trying again.' }, headers: { 'x-amzn-errortype': 'ThrottlingException' } },
    models: {
      body: { modelSummaries: [{ modelId: 'anthropic.claude-3-haiku-20240307-v1:0', inferenceTypesSupported: ['ON_DEMAND'] }, { modelId: 'anthropic.claude-sonnet-4-5-20250929-v1:0', inferenceTypesSupported: ['INFERENCE_PROFILE'] }] },
      expected: ['anthropic.claude-3-haiku-20240307-v1:0'],
    },
  },
];

/** A fetch that answers chat requests in turn, Google's token address always, and records what it was sent. */
function fakeFetch(answers: Answer[], options: { hang?: boolean; fail?: boolean } = {}) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    if (url === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'ya29.access-token', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    const headers = Object.fromEntries(new Headers(init.headers as HeadersInit).entries());
    const raw = typeof init.body === 'string' ? init.body : '';
    calls.push({ url, method: init.method ?? 'GET', headers, body: raw ? JSON.parse(raw) : null });
    if (options.fail) throw new TypeError('fetch failed');
    if (options.hang) {
      return new Promise((_, reject) => {
        const signal = init.signal;
        const abort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
        if (signal?.aborted) abort();
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
    const answer = answers.shift() ?? { status: 500, body: { error: { message: 'no answer left' } } };
    return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json', ...(answer.headers ?? {}) },
    });
  };
  return { fetch, calls };
}

const conversation = (call: AiToolCall): AiMessage[] => [
  { role: 'system', content: 'Be brief.' },
  { role: 'user', content: 'Ping it.' },
  { role: 'assistant', content: call.name === 'norsona_ping' && call.id === 'toolu_1' ? 'Pinging.' : null, toolCalls: [call] },
  { role: 'tool', toolCallId: call.id, content: '{"pong":true}' },
];

const ask = (provider: AiProvider, extra: Partial<AiChatRequest> = {}) =>
  provider.chat({ messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Ping it.' }], maxRetries: 0, ...extra });

beforeEach(() => forgetGoogleTokens());

describe.each(SPECS)('$name', spec => {
  const make = (fake: ReturnType<typeof fakeFetch>) => createAiProvider(spec.config, { fetch: fake.fetch });

  it('answers text with its finish reason', async () => {
    const fake = fakeFetch([{ body: spec.text('OK') }]);
    const result = await ask(make(fake));
    expect(result).toMatchObject({ text: 'OK', toolCalls: [] });
    expect(result.finishReason).toBeTruthy();
    expect(fake.calls[0].url).toMatch(spec.chatUrl);
    expect(fake.calls[0].method).toBe('POST');
  });

  it('asks for a tool, and takes its result back in its own format', async () => {
    const fake = fakeFetch([{ body: spec.toolCall() }, { body: spec.text('pong') }]);
    const provider = make(fake);
    const first = await ask(provider, { tools: [PING], toolChoice: 'auto' });
    expect(first.toolCalls).toHaveLength(1);
    const call = first.toolCalls[0];
    expect(call).toMatchObject({ name: 'norsona_ping' });
    expect(JSON.parse(call.arguments)).toEqual({ word: 'norsona' });
    expect(call.id).toBeTruthy();
    const second = await provider.chat({ messages: conversation(call), tools: [PING], toolChoice: 'none', maxRetries: 0 });
    expect(second.text).toBe('pong');
    spec.checkRoundTrip(fake.calls[1].body, call);
  });

  it("an answer that isn't JSON is a provider error", async () => {
    const fake = fakeFetch([{ body: '<html>Bad gateway</html>', headers: { 'content-type': 'text/html' } }]);
    await expect(ask(make(fake))).rejects.toMatchObject({ name: 'AiError', code: 'provider' });
  });

  it('refused credentials are an auth error, without the secret', async () => {
    const fake = fakeFetch([{ status: 401, body: { error: { type: 'authentication_error', status: 'UNAUTHENTICATED', message: `invalid key ${spec.secret}` }, message: `invalid key ${spec.secret}` }, headers: { 'x-amzn-errortype': 'UnrecognizedClientException' } }]);
    const error = await ask(make(fake)).catch(caught => caught);
    expect(error).toMatchObject({ name: 'AiError', code: 'auth' });
    expect(error.message).not.toContain(spec.secret);
  });

  it('a rate limit is retried, and reported when retries run out', async () => {
    const retried = fakeFetch([{ ...spec.rateLimited, headers: { ...(spec.rateLimited.headers ?? {}), 'retry-after': '0' } }, { body: spec.text('OK') }]);
    await expect(ask(make(retried), { maxRetries: 1 })).resolves.toMatchObject({ text: 'OK' });
    expect(retried.calls).toHaveLength(2);
    const fake = fakeFetch([spec.rateLimited]);
    await expect(ask(make(fake))).rejects.toMatchObject({ code: 'rate-limit' });
  });

  it('a slow answer times out', async () => {
    const fake = fakeFetch([], { hang: true });
    await expect(ask(make(fake), { timeoutMs: 30 })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('cancelling stops the request', async () => {
    const fake = fakeFetch([], { hang: true });
    const controller = new AbortController();
    const pending = ask(make(fake), { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('a server out of reach is unreachable', async () => {
    const fake = fakeFetch([], { fail: true });
    await expect(ask(make(fake))).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('a missing model is model-unavailable', async () => {
    const fake = fakeFetch([spec.missingModel]);
    await expect(ask(make(fake))).rejects.toMatchObject({ code: 'model-unavailable' });
  });

  it('a model that takes no tools says so, as tools', async () => {
    const fake = fakeFetch([spec.refusedTools]);
    await expect(ask(make(fake), { tools: [PING], toolChoice: 'auto' })).rejects.toMatchObject({ code: 'unsupported', capability: 'tools' });
  });

  it('lists its models when it can, else says it can not', async () => {
    const provider = make(fakeFetch(spec.models ? [{ body: spec.models.body }, { body: { inferenceProfileSummaries: [{ inferenceProfileId: 'eu.anthropic.claude-sonnet-4-5-20250929-v1:0' }] } }] : []));
    if (!spec.models) {
      expect(provider.capabilities.modelDiscovery).toBe(false);
      await expect(provider.listModels()).resolves.toBeNull();
      return;
    }
    expect(provider.capabilities.modelDiscovery).toBe(true);
    const models = await provider.listModels();
    expect(models).toEqual(expect.arrayContaining(spec.models.expected));
    if (spec.name === 'bedrock') expect(models![0]).toBe('eu.anthropic.claude-sonnet-4-5-20250929-v1:0');
  });
});

const spec = (name: string) => SPECS.find(entry => entry.name === name)!;

describe('signing in', () => {
  it('Anthropic sends its key and API version; Gemini its key header; Ollama a key only when set', async () => {
    const anthropic = fakeFetch([{ body: spec('anthropic').text('OK') }]);
    await ask(createAiProvider(spec('anthropic').config, { fetch: anthropic.fetch }));
    expect(anthropic.calls[0].headers).toMatchObject({ 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' });
    const gemini = fakeFetch([{ body: geminiText('OK') }]);
    await ask(createAiProvider(spec('gemini').config, { fetch: gemini.fetch }));
    expect(gemini.calls[0].headers['x-goog-api-key']).toBe(SECRET);
    expect(gemini.calls[0].url).not.toContain(SECRET);
    const ollama = fakeFetch([{ body: spec('ollama').text('OK') }, { body: spec('ollama').text('OK') }]);
    await ask(createAiProvider(spec('ollama').config, { fetch: ollama.fetch }));
    expect(ollama.calls[0].headers.authorization).toBeUndefined();
    await ask(createAiProvider(makeLlmConfig('ollama', { baseUrl: 'http://ollama.test:11434', model: 'm', apiKey: 'k' }), { fetch: ollama.fetch }));
    expect(ollama.calls[1].headers.authorization).toBe('Bearer k');
  });

  it('Vertex trades the service account for a token once, and sends it', async () => {
    const fake = fakeFetch([{ body: geminiText('a') }, { body: geminiText('b') }]);
    const provider = createAiProvider(spec('vertex').config, { fetch: fake.fetch });
    await ask(provider);
    await ask(provider);
    expect(fake.calls.map(call => call.headers.authorization)).toEqual(['Bearer ya29.access-token', 'Bearer ya29.access-token']);
  });

  it('Bedrock signs with an access key, or sends a Bedrock API key', async () => {
    const signed = fakeFetch([{ body: spec('bedrock').text('OK') }]);
    await ask(createAiProvider(spec('bedrock').config, { fetch: signed.fetch }));
    expect(signed.calls[0].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-central-1\/bedrock\/aws4_request, SignedHeaders=accept;content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/);
    const keyed = fakeFetch([{ body: spec('bedrock').text('OK') }]);
    await ask(createAiProvider(makeLlmConfig('bedrock', { region: 'us-east-1', apiKey: 'ABSK-key', model: 'amazon.nova-lite-v1:0' }), { fetch: keyed.fetch }));
    expect(keyed.calls[0].headers.authorization).toBe('Bearer ABSK-key');
  });
});
