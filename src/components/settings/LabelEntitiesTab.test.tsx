import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LabelEntitiesTab, describeLabelDecision } from './LabelEntitiesTab';
import { LibraryEntitiesTab } from './LibraryEntitiesTab';
import { usePlayerStore } from '../../store';
import type { LabelReviewDecision, LabelReviewEntry, LabelReviewPreview } from '../../../shared/labelReview';

const response = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
const originalFetch = global.fetch;

const label = (id: string, name: string, releases: number, mbid: string | null = null) =>
  ({ id, name, releases, tracks: releases * 10, mbid, mbType: null });

const joined: LabelReviewEntry = {
  key: 'split:columbialegacy',
  signature: 'a01caf7312f3a56a',
  kind: 'split',
  subject: 'Columbia,Legacy',
  labels: [label('cl', 'Columbia,Legacy', 4)],
  splitInto: ['Columbia', 'Legacy'],
  totalTracks: 53,
  outcomes: [{ id: 'split', label: '2 labels' }, { id: 'keep', label: 'One label' }],
};

const preview: LabelReviewPreview = {
  key: joined.key,
  signature: joined.signature,
  outcomes: [
    {
      id: 'split',
      pages: [
        { labelId: 'cl', name: 'Columbia,Legacy', status: 'removed', releasesBefore: 4, releases: 0, added: [], removed: ['Kind of Blue'] },
        { labelId: 'c', name: 'Columbia', status: 'changed', releasesBefore: 234, releases: 238, added: ['Kind of Blue'], removed: [] },
        { labelId: null, name: 'Legacy', status: 'new', releasesBefore: 0, releases: 4, added: ['Kind of Blue'], removed: [] },
      ],
    },
    { id: 'keep', pages: [] },
  ],
};

const decision: LabelReviewDecision = {
  id: 'd1', key: 'merge:yo yo>yoyo', kind: 'merge', decision: 'merged', names: ['Yo-Yo Records', 'YoYo Records'],
  decidedAt: new Date().toISOString(), undoableUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(),
};

let entries: LabelReviewEntry[];
const addToast = jest.fn();
const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
  const path = String(url);
  if (path === '/api/library/label-reviews') return response({ entries });
  if (path === '/api/library/label-reviews/decisions') return response({ decisions: [decision] });
  if (path.startsWith('/api/library/label-reviews/preview')) return response(preview);
  if (path === '/api/library/label-reviews/decide' && init?.method === 'POST') {
    entries = [];
    return response({ status: 'decided', decisionId: 'd2' });
  }
  if (path.endsWith('/undo')) return response({ status: 'undone' });
  return response({});
});

beforeEach(() => {
  entries = [joined];
  addToast.mockReset();
  fetchMock.mockClear();
  usePlayerStore.setState({ addToast, fetchLibraryFromServer: jest.fn(async () => {}) } as never);
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => { global.fetch = originalFetch; });

test('opens the first question with the label pages each answer makes', async () => {
  render(<LabelEntitiesTab />);

  const row = await screen.findByRole('button', { name: /One label, or several\?.*Columbia,Legacy/ });
  expect(row.getAttribute('aria-expanded')).toBe('true');

  const split = (await screen.findByText('2 labels')).closest('label')!;
  expect(within(split).getByText('Page removed')).toBeTruthy();
  expect(within(split).getByText('234 → 238')).toBeTruthy();
  expect(within(split).getByText('New page')).toBeTruthy();
  const keep = screen.getByText('One label').closest('label')!;
  expect(within(keep).getByText('The label pages stay as they are.')).toBeTruthy();
});

test('applies the chosen answer and offers Undo in the toast', async () => {
  render(<LabelEntitiesTab />);
  const apply = await screen.findByRole('button', { name: 'Apply' });
  fireEvent.click(await screen.findByRole('radio', { name: /2 labels/ }));
  fireEvent.click(apply);

  await waitFor(() => expect(addToast).toHaveBeenCalled());
  const decide = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/decide'))!;
  expect(JSON.parse(String(decide[1]!.body))).toEqual({ key: joined.key, signature: joined.signature, outcomeId: 'split' });
  const [message, , options] = addToast.mock.calls[0];
  expect([message, options.actionLabel]).toEqual(['Split Columbia,Legacy into Columbia and Legacy', 'Undo']);
  expect(await screen.findByText('Nothing to review')).toBeTruthy();
});

test('lists recent decisions in words and undoes one', async () => {
  render(<LabelEntitiesTab />);
  fireEvent.click(await screen.findByText('Decided'));
  fireEvent.click(screen.getByRole('button', { name: 'Undo: Yo-Yo Records is YoYo Records' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/library/label-reviews/decisions/d1/undo')).toBe(true));
});

test('describes every kind of decision', () => {
  expect(describeLabelDecision({ decision: 'kept', names: ['GoodGroove'] })).toBe('Kept GoodGroove as one label');
  expect(describeLabelDecision({ decision: 'dismissed', names: ['Atlantic Records UK', 'Atlantic'] })).toBe('Kept Atlantic Records UK and Atlantic apart');
  expect(describeLabelDecision({ decision: 'publisher', names: ['Songs In The Key Of Knife'] })).toBe('Songs In The Key Of Knife is a publisher');
  expect(describeLabelDecision({ decision: 'label', names: ['Kobalt Music Services Ltd.'] })).toBe('Kobalt Music Services Ltd. is a label');
});

test('Library entities has a Labels tab', async () => {
  render(<LibraryEntitiesTab />);
  fireEvent.click(screen.getByRole('tab', { name: 'Labels' }));
  expect(await screen.findByRole('button', { name: /One label, or several\?/ })).toBeTruthy();
});

describe('Analyze with AI', () => {
  let analyzeReply: Response;
  let run = 0;
  beforeEach(() => {
    // Answers are remembered for the visit per question and signature: each test asks a fresh one.
    run += 1;
    entries = [{ ...joined, signature: `${joined.signature}-${run}` }];
    fetchMock.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url);
      if (path === '/api/library/label-reviews/analyze' && init?.method === 'POST') return analyzeReply;
      if (path === '/api/library/label-reviews') return response({ entries });
      if (path === '/api/library/label-reviews/decisions') return response({ decisions: [] });
      if (path.startsWith('/api/library/label-reviews/preview')) return response(preview);
      return response({});
    });
  });

  test('shows only when an AI is set up', async () => {
    usePlayerStore.setState({ aiConfigured: false } as never);
    render(<LabelEntitiesTab />);
    await screen.findByText('2 labels');
    expect(screen.queryByRole('button', { name: 'Analyze with AI' })).toBeNull();
  });

  test('marks the suggestion, chooses it, and leaves Apply to the owner', async () => {
    usePlayerStore.setState({ aiConfigured: true } as never);
    analyzeReply = response({ outcomeId: 'split', confidence: 'high', reasons: ['Columbia and Legacy are two labels in MusicBrainz.'] });
    render(<LabelEntitiesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze with AI' }));

    expect(await screen.findByText('Suggestion: 2 labels')).toBeTruthy();
    expect(screen.getByText('Columbia and Legacy are two labels in MusicBrainz.')).toBeTruthy();
    const split = screen.getByRole('radio', { name: /2 labels/ }) as HTMLInputElement;
    await waitFor(() => expect(split.checked).toBe(true));
    expect(within(split.closest('label')!).getByText('Suggested')).toBeTruthy();
    const ask = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/analyze'))!;
    expect(JSON.parse(String(ask[1]!.body))).toEqual({ key: joined.key, signature: entries[0].signature });
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/decide'))).toBe(false);
  });

  test('an answer that just arrived animates in; a remembered one is simply there', async () => {
    usePlayerStore.setState({ aiConfigured: true } as never);
    analyzeReply = response({ outcomeId: 'keep', confidence: 'high', reasons: [] });
    const first = render(<LabelEntitiesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze with AI' }));
    const bubble = await screen.findByRole('region', { name: 'AI suggestion' });
    expect(bubble.closest('.entity-review-analysis-fold')!.hasAttribute('data-arrived')).toBe(true);
    first.unmount();

    render(<LabelEntitiesTab />);
    const again = await screen.findByRole('region', { name: 'AI suggestion' });
    expect(again.closest('.entity-review-analysis-fold')!.hasAttribute('data-arrived')).toBe(false);
  });

  test('asking again: the card pulses, the old suggestion folds away, and the new one is chosen', async () => {
    usePlayerStore.setState({ aiConfigured: true } as never);
    analyzeReply = response({ outcomeId: 'keep', confidence: 'high', reasons: ['First answer.'] });
    // A second question, so Skip has somewhere to go.
    entries = [entries[0], { ...entries[0], key: 'split:other', subject: 'Other,Label' }];
    render(<LabelEntitiesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze with AI' }));
    expect(await screen.findByText('First answer.')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('radio', { name: /One label/ }) as HTMLInputElement).checked).toBe(true));
    expect((screen.getByRole('button', { name: 'Skip' }) as HTMLButtonElement).disabled).toBe(false);

    let answer!: (reply: Response) => void;
    analyzeReply = new Promise<Response>(resolve => { answer = resolve; }) as unknown as Response;
    fireEvent.click(screen.getByRole('button', { name: 'Analyze again' }));
    const panel = document.querySelector('.entity-review-entry__panel')!;
    expect(panel.getAttribute('aria-busy')).toBe('true');
    expect(panel.hasAttribute('data-analyzing')).toBe(true);
    expect(document.querySelector('.entity-review-analysis-fold')!.hasAttribute('data-leaving')).toBe(true);
    expect(screen.queryByRole('region', { name: 'AI suggestion' })).toBeNull();
    expect(screen.queryByText('Suggested')).toBeNull();
    expect(screen.getByRole('button', { name: 'Analyze again' })).toBeTruthy();
    // Apply and Skip wait for the answer, by click or key.
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Skip' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(panel, { key: 'Enter' });
    fireEvent.keyDown(panel, { key: 's' });
    await waitFor(() => expect(screen.queryByText('First answer.')).toBeNull());

    answer(response({ outcomeId: 'split', confidence: 'high', reasons: ['Second answer.'] }));
    expect(await screen.findByText('Second answer.')).toBeTruthy();
    expect(panel.hasAttribute('data-analyzing')).toBe(false);
    expect(document.querySelector('.entity-review-entry__panel')).toBe(panel);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Skip' }) as HTMLButtonElement).disabled).toBe(false);
    await waitFor(() => expect((screen.getByRole('radio', { name: /2 labels/ }) as HTMLInputElement).checked).toBe(true));
  });

  test('says so when it answered without lookups', async () => {
    usePlayerStore.setState({ aiConfigured: true } as never);
    analyzeReply = response({ outcomeId: 'split', confidence: 'low', reasons: ['Two known labels.'], withoutLookups: true });
    render(<LabelEntitiesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze with AI' }));
    expect(await screen.findByText(/Answered without lookups: this AI server takes no tools/)).toBeTruthy();
  });

  test('MusicBrainz busy: a toast, and no suggestion', async () => {
    usePlayerStore.setState({ aiConfigured: true } as never);
    analyzeReply = response({ error: 'MusicBrainz is busy. Try again later.', code: 'LOOKUP_UNAVAILABLE' }, 503);
    render(<LabelEntitiesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze with AI' }));

    await waitFor(() => expect(addToast).toHaveBeenCalledWith('MusicBrainz is busy. Try again later.', 'error'));
    expect(screen.queryByText(/Suggestion:/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Suggested')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Analyze with AI' })).toBeTruthy();
  });
});
