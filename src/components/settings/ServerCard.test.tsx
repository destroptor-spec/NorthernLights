import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ServerCard, formatUptime, type ServerCardData } from './ServerCard';
import { usePlayerStore } from '../../store';

const originalFetch = global.fetch;
let response: { ok: boolean; status: number; body: unknown };

const base: ServerCardData = {
  version: '1.0.1',
  commit: 'def5678abcde',
  buildDate: '2026-12-10T12:00:00.000Z',
  schema: { version: 1, known: 1, floor: 0 },
  details: {
    runtime: { uptimeSeconds: 3 * 86_400 + 4 * 3_600 },
    database: { connected: true, postgres: '16.13 (Debian 16.13-1.pgdg13+1)', pgvector: '0.8.2' },
    models: { state: 'ready', ready: 7, total: 7 },
    features: { analysis: { available: true } },
  },
  container: true,
  updatedFrom: { version: '1.0.0', commit: 'abc1234', at: '2026-12-12T10:00:00.000Z' },
  backups: {
    last: { name: 'aurora-x.dump', label: 'pre-update', createdAt: '2026-12-12T09:59:00.000Z' },
    schedule: { enabled: true, hour: 3, failing: false, lastError: null, lastFailureAt: null },
  },
};

beforeEach(() => {
  response = { ok: true, status: 200, body: base };
  global.fetch = jest.fn(async () => ({ ok: response.ok, status: response.status, json: async () => response.body })) as never;
  usePlayerStore.setState({ authToken: 'jwt' } as never);
});
afterEach(() => { global.fetch = originalFetch; });

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const row = async (label: string) => (await screen.findByText(label)).nextElementSibling as HTMLElement;

test('shows version, update, uptime, database, analysis, backups and how to update', async () => {
  render(<ServerCard />);
  expect(await screen.findByRole('heading', { name: 'Server' })).toBeTruthy();
  expect((await row('Version')).textContent).toBe(`1.0.1 · built ${day(base.buildDate!)} · def5678`);
  expect((await row('Updated')).textContent).toBe(`From 1.0.0 on ${day('2026-12-12T10:00:00.000Z')}`);
  expect((await row('Running for')).textContent).toBe('3 days, 4 hours');
  expect((await row('Database')).textContent).toBe('PostgreSQL 16.13 · pgvector 0.8.2 · schema 1');
  expect((await row('Analysis')).textContent).toBe('Ready');
  expect((await row('Backups')).textContent).toContain('(pre-update) · automatic daily at 03:00');
  expect(screen.getByText(/aurora-update <version>/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(global.fetch).toHaveBeenCalledWith('/api/admin/server', expect.objectContaining({ headers: expect.anything() }));
});

test('names the problems: database down, models missing, failing exports', async () => {
  response.body = {
    ...base,
    schema: undefined,
    updatedFrom: null,
    details: {
      ...base.details!,
      database: { connected: false, postgres: null, pgvector: null },
      models: { state: 'failed', ready: 2, total: 7 },
      features: { analysis: { available: false, reason: 'models-missing' } },
    },
    backups: {
      last: null,
      schedule: { enabled: true, hour: 3, failing: true, lastError: 'pg_dump not found.', lastFailureAt: null },
    },
  };
  render(<ServerCard />);
  expect((await row('Database')).textContent).toBe("Can't reach the database");
  expect((await row('Analysis')).textContent).toBe('Models missing (2 of 7)');
  const backups = await row('Backups');
  expect(within(backups).getByRole('alert').textContent).toBe('The automatic export failed: pg_dump not found. See Settings → Database → Backups.');
  expect(backups.textContent).toContain('None yet');
  expect(screen.queryByText('Updated')).toBeNull();
});

test('a checkout is told servers run the image, and a same-version update names the commit', async () => {
  response.body = { ...base, container: false, updatedFrom: { version: '1.0.1', commit: 'aaaaaaabbbb', at: '2026-12-12T10:00:00.000Z' } };
  render(<ServerCard />);
  expect((await row('Updated')).textContent).toBe(`From 1.0.1 (aaaaaaa) on ${day('2026-12-12T10:00:00.000Z')}`);
  expect(screen.getByText(/runs from a checkout/)).toBeTruthy();
  expect(screen.queryByText(/aurora-update <version>/)).toBeNull();
});

test('says so when the status cannot be read', async () => {
  response = { ok: false, status: 500, body: {} };
  render(<ServerCard />);
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't read the server status.");
});

test('formatUptime', () => {
  expect(formatUptime(20)).toBe('less than a minute');
  expect(formatUptime(61)).toBe('1 minute');
  expect(formatUptime(3_600 + 120)).toBe('1 hour, 2 minutes');
  expect(formatUptime(86_400)).toBe('1 day');
});

test('links the source code: the exact commit for an image, the repository for a checkout (AGPL-3.0)', async () => {
  const { unmount } = render(<ServerCard />);
  const link = within(await row('Source')).getByRole('link', { name: /Source code/ });
  expect(link.getAttribute('href')).toBe('https://github.com/destroptor-spec/NorthernLights/tree/def5678abcde');
  expect(link.getAttribute('target')).toBe('_blank');
  expect((await row('Source')).textContent).toContain('AGPL-3.0');
  unmount();

  response.body = { ...base, container: false };
  render(<ServerCard />);
  const checkoutLink = within(await row('Source')).getByRole('link', { name: /Source code/ });
  expect(checkoutLink.getAttribute('href')).toBe('https://github.com/destroptor-spec/NorthernLights');
});

describe('updates', () => {
  const update = { enabled: true, disabledByEnvironment: false, checkedAt: '2026-12-21T12:00:00.000Z', available: null, failed: false };

  test('a newer release: its notes and the command to run', async () => {
    response.body = { ...base, update: { ...update, available: { version: '1.0.2', url: 'https://github.com/destroptor-spec/NorthernLights/releases/tag/v1.0.2', publishedAt: null, preview: false } } };
    render(<ServerCard />);
    const updates = await row('Updates');
    expect(within(updates).getByRole('link', { name: /1\.0\.2 is available/ }).getAttribute('href')).toBe('https://github.com/destroptor-spec/NorthernLights/releases/tag/v1.0.2');
    expect(updates.textContent).toContain('Run ./aurora-update 1.0.2 in the folder with compose.yaml.');
  });

  test('the newest release, a failed check, and a check turned off on the server', async () => {
    response.body = { ...base, update };
    const { unmount } = render(<ServerCard />);
    expect((await row('Updates')).textContent).toMatch(/^You have the newest release \(checked /);
    unmount();
    response.body = { ...base, update: { ...update, failed: true } };
    const second = render(<ServerCard />);
    expect((await row('Updates')).textContent).toMatch(/^Couldn't reach GitHub/);
    second.unmount();
    response.body = { ...base, update: { ...update, enabled: false, disabledByEnvironment: true, checkedAt: null } };
    render(<ServerCard />);
    expect((await row('Updates')).textContent).toBe('Not checked: AURORA_UPDATE_CHECK is off');
    const toggle = screen.getByRole('switch', { name: 'Check for new releases' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  });

  test('Check now asks the server, and the switch saves', async () => {
    response.body = { ...base, update };
    render(<ServerCard />);
    await row('Updates');
    const calls = (global.fetch as jest.Mock).mock.calls as Array<[string, RequestInit?]>;
    response.body = { ...update, available: { version: '1.0.2', url: 'https://github.com/destroptor-spec/NorthernLights/releases/tag/v1.0.2', publishedAt: null, preview: false } };
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByRole('link', { name: /1\.0\.2 is available/ })).toBeTruthy();
    expect(calls.at(-1)).toEqual(['/api/admin/server/update-check', expect.objectContaining({ method: 'POST' })]);
    response.body = { ...update, enabled: false, checkedAt: null };
    fireEvent.click(screen.getByRole('switch', { name: 'Check for new releases' }));
    await waitFor(() => expect((screen.getByRole('switch', { name: 'Check for new releases' })).getAttribute('aria-checked')).toBe('false'));
    expect(calls.at(-1)).toEqual(['/api/admin/server/update-check', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ enabled: false }) })]);
  });
});
