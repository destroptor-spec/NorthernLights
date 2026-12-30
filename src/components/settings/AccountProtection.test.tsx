import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AccountTab } from './AccountTab';
import { AdminDashboard } from './AdminDashboard';
import { usePlayerStore } from '../../store';

/**
 * The server owner and the last admin can't delete their account or be
 * deleted by another admin; the UI hides the action instead of letting the
 * server refuse it after a password prompt.
 */
const originalFetch = global.fetch;
let routes: Record<string, unknown>;
beforeEach(() => {
  routes = {};
  global.fetch = jest.fn(async (url: string) => ({
    ok: true, status: 200, json: async () => routes[url] ?? {}, headers: { get: () => null },
  })) as never;
  usePlayerStore.setState({ authToken: 'jwt', currentUser: { id: 'me', username: 'andreas', role: 'admin' }, toasts: [] } as never);
});
afterEach(() => { global.fetch = originalFetch; });

describe('My Account', () => {
  it.each([
    ['owner', /You own this Norsona server/],
    ['last-admin', /You're the only admin/],
  ])('explains instead of offering Delete Account for the %s', async (protection, message) => {
    routes['/api/auth/account-protection'] = { protection };
    render(<AccountTab onClose={() => {}} />);
    await screen.findByText(message);
    expect(screen.queryByRole('button', { name: 'Delete Account' })).toBeNull();
  });

  it('offers Delete Account to everyone else', async () => {
    routes['/api/auth/account-protection'] = { protection: null };
    render(<AccountTab onClose={() => {}} />);
    await screen.findByRole('button', { name: 'Delete Account' });
  });
});

describe('Admin → Users', () => {
  const user = (id: string, username: string, role: string, isOwner = false) =>
    ({ id, username, role, is_owner: isOwner, created_at: 0, last_login_at: 0 });
  beforeEach(() => { routes['/api/admin/invites'] = { invites: [] }; });
  const row = (name: string) => within(screen.getByRole('table')).getByText(name).closest('tr') as HTMLElement;

  const actionsFor = (name: string) => within(row(name)).queryByRole('button', { name: `Actions for ${name}` });
  const openActions = (name: string) => {
    fireEvent.click(actionsFor(name)!);
    return screen.getByRole('button', { name: 'Reset password' }).closest('div[class*="menu-bg"]') as HTMLElement;
  };

  it('marks the owner and offers no actions on their row or your own', async () => {
    usePlayerStore.setState({ currentUser: { id: 'u2', username: 'second', role: 'admin' } } as never);
    routes['/api/admin/users'] = { users: [user('me', 'andreas', 'admin', true), user('u2', 'second', 'admin'), user('u3', 'listener', 'user')] };
    render(<AdminDashboard />);
    await screen.findByText('andreas');
    expect(within(row('andreas')).getByText('OWNER')).toBeTruthy();
    expect(actionsFor('andreas')).toBeNull();
    expect(actionsFor('second')).toBeNull();
  });

  it('offers Reset password and Delete user in the row\'s menu', async () => {
    usePlayerStore.setState({ currentUser: { id: 'u2', username: 'second', role: 'admin' } } as never);
    routes['/api/admin/users'] = { users: [user('me', 'andreas', 'admin', true), user('u2', 'second', 'admin'), user('u3', 'listener', 'user')] };
    render(<AdminDashboard />);
    await screen.findByText('andreas');
    fireEvent.contextMenu(row('listener'));
    expect(screen.getByRole('button', { name: 'Reset password' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    const menu = openActions('listener');
    expect(within(menu).getByText('listener')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('button', { name: 'Delete user' }));
    expect(await screen.findByRole('dialog', { name: 'Delete listener?' })).toBeTruthy();
  });

  it('never offers to delete the last admin, and says why', async () => {
    routes['/api/admin/users'] = { users: [user('me', 'andreas', 'user'), user('u2', 'only-admin', 'admin')] };
    render(<AdminDashboard />);
    await waitFor(() => expect(screen.getByText('only-admin')).toBeTruthy());
    const menu = openActions('only-admin');
    expect(within(menu).queryByRole('button', { name: 'Delete user' })).toBeNull();
    expect(within(menu).getByText(/only admin account/)).toBeTruthy();
  });
});
