import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { usePlayerStore } from '../../store/index';
import { GenAiTab } from './GenAiTab';

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[];
let models: string[];

beforeEach(() => {
  calls = [];
  models = ['gpt-4.1', 'gpt-4.1-mini'];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url: String(url), body });
    const json = String(url) === '/api/health/llm' ? { status: 'ok', models } : {};
    return { ok: true, status: 200, json: async () => json } as Response;
  }) as unknown as typeof fetch;
  usePlayerStore.setState({
    aiSettings: { provider: 'openai-compatible', values: { llmModelName: '' }, secretsSet: ['llmApiKey'], fromEnvironment: [] },
    aiToolCatalog: null,
    llmConnected: false,
    getAuthHeader: () => ({}),
  } as never);
});
afterEach(cleanup);

const modelCalls = () => calls.filter(call => call.url === '/api/health/llm');

test('opening the model field lists the models, without Test Connection', async () => {
  render(<GenAiTab />);
  expect(modelCalls()).toHaveLength(0);
  fireEvent.focus(screen.getByLabelText('Model'));
  // A spinner while the list is on its way, gone once it's here.
  expect(screen.getByLabelText('Model').getAttribute('aria-busy')).toBe('true');
  expect(await screen.findByRole('option', { name: 'gpt-4.1-mini' })).toBeTruthy();
  expect(screen.getByLabelText('Model').getAttribute('aria-busy')).toBeNull();
  expect(modelCalls()).toEqual([{ url: '/api/health/llm', body: { provider: 'openai-compatible', values: {}, listOnly: true } }]);
  // The connection line doesn't claim a test was run.
  expect(screen.queryByText(/Reached the provider|Connection OK/)).toBeNull();

  // Listed once: opening it again doesn't ask again.
  fireEvent.blur(screen.getByLabelText('Model'));
  fireEvent.focus(screen.getByLabelText('Model'));
  expect(modelCalls()).toHaveLength(1);
});

test('a change still waiting is saved before the models are listed', async () => {
  jest.useFakeTimers();
  try {
    render(<GenAiTab />);
    fireEvent.change(screen.getByLabelText('API base URL'), { target: { value: 'http://localhost:1234/v1' } });
    fireEvent.focus(screen.getByLabelText('Model'));
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(modelCalls()).toHaveLength(1));
    const saveIndex = calls.findIndex(call => call.url === '/api/settings' && call.body.llmBaseUrl === 'http://localhost:1234/v1');
    expect(saveIndex).toBeGreaterThanOrEqual(0);
    expect(saveIndex).toBeLessThan(calls.indexOf(modelCalls()[0]));
  } finally {
    jest.useRealTimers();
  }
});

test('a provider that doesn\'t list its models is not asked', () => {
  usePlayerStore.setState({
    aiSettings: { provider: 'azure-openai', values: {}, secretsSet: [], fromEnvironment: [] },
  } as never);
  render(<GenAiTab />);
  const model = screen.getAllByRole('combobox').find(element => element.tagName === 'INPUT') as HTMLInputElement;
  fireEvent.focus(model);
  expect(modelCalls()).toHaveLength(0);
});

test('a saved key has its Remove inside the field', async () => {
  render(<GenAiTab />);
  const field = screen.getByLabelText(/^API key/);
  const remove = screen.getByRole('button', { name: 'Remove the saved API key' });
  expect(remove.parentElement).toBe(field.parentElement);
  expect(field.parentElement?.className).toContain('ai-secret-field--action');
  fireEvent.click(remove);
  await waitFor(() => expect(calls.some(call => call.url === '/api/settings' && call.body.llmApiKey === null)).toBe(true));
});

test("after Test Connection, \"doesn't call tools\" says why", async () => {
  usePlayerStore.setState({ aiSettings: { provider: 'openai-compatible', values: { llmModelName: 'gpt-4.1' }, secretsSet: ['llmApiKey'], fromEnvironment: [] } } as never);
  global.fetch = jest.fn(async (url: RequestInfo | URL) => {
    const json = String(url) === '/api/health/llm'
      ? { status: 'ok', models, generation: 'ok', tools: 'unsupported', toolsReason: 'The AI took no tools: Function tools are not supported for this model.' }
      : {};
    return { ok: true, status: 200, json: async () => json } as Response;
  }) as unknown as typeof fetch;
  render(<GenAiTab />);
  fireEvent.click(screen.getByRole('button', { name: /Test Connection/ }));
  expect(await screen.findByText(/gpt-4\.1 doesn't call tools: AI features ask it without lookups\. The AI took no tools: Function tools are not supported/)).toBeTruthy();
});

test('OpenAI has its own entry: key, model and an address only for a gateway', async () => {
  usePlayerStore.setState({ aiSettings: { provider: 'openai', values: { llmOpenAiModel: 'gpt-6.1-terra', llmOpenAiBaseUrl: '' }, secretsSet: ['llmOpenAiApiKey'], fromEnvironment: [] } } as never);
  render(<GenAiTab />);
  expect(screen.getByLabelText(/^API key/)).toBeTruthy();
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('gpt-6.1-terra');
  expect(screen.getByLabelText(/^API address/)).toBeTruthy();
  expect(screen.queryByLabelText(/^API base URL/)).toBeNull();
  // Its models are listed like the other entry's.
  fireEvent.focus(screen.getByLabelText('Model'));
  await waitFor(() => expect(modelCalls()).toEqual([{ url: '/api/health/llm', body: { provider: 'openai', values: {}, listOnly: true } }]));
});
