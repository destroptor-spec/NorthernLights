/**
 * @jest-environment node
 *
 * Protected first setup (M2-3): creating the owner of a fresh server needs
 * the setup code from the log, unless the request comes from this machine.
 */
import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const users: { id: string; username: string; role: string; isOwner: boolean }[] = [];
let createDelayMs = 0;

jest.mock('../database', () => ({
  hasUsers: jest.fn(async () => users.length > 0),
  createUser: jest.fn(async (username: string, _hash: string, role: string, opts: { isOwner?: boolean } = {}) => {
    await new Promise(resolve => setTimeout(resolve, createDelayMs));
    const user = { id: `u${users.length + 1}`, username, role, isOwner: !!opts.isOwner };
    users.push(user);
    return user;
  }),
  getSystemSetting: jest.fn(async () => null),
  setSystemSetting: jest.fn(async () => {}),
}));
jest.mock('../services/auth.service', () => ({
  hashPassword: jest.fn(async () => 'hash'),
  generateToken: jest.fn(async () => 'session-token'),
}));
jest.mock('../services/scopedToken.service', () => ({ generateScopedToken: jest.fn(async (scope: string) => `${scope}-token`) }));
jest.mock('../services/hubRefresh.service', () => ({}));
jest.mock('../services/tokenCutoff.service', () => ({}));
jest.mock('../services/turnstile.service', () => ({}));
jest.mock('../services/authLog.service', () => ({ logAuthEvent: jest.fn() }));
jest.mock('../middleware/auth', () => ({ requireAdmin: jest.fn() }));
jest.mock('../middleware/rateLimit', () => ({
  createRateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import authRoutes from './auth.routes';
import { getSetupCode, retireSetupCode } from '../services/setupCode.service';
import { logAuthEvent } from '../services/authLog.service';

let server: Server;
let base: string;
let attempt = 0;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', authRoutes);
  server = await new Promise<Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
  users.length = 0;
  createDelayMs = 0;
  retireSetupCode();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  (logAuthEvent as jest.Mock).mockClear();
});

afterEach(() => jest.restoreAllMocks());

// A visitor from the LAN, as a reverse proxy on this machine passes it on.
// Each test uses its own address, so the per-address attempt limit stays out of the way.
const remote = () => ({ 'X-Forwarded-For': `192.168.1.${++attempt}` });

const setup = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/setup/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const owner = { username: 'owner', password: 'long-enough-password' };

describe('POST /api/setup/complete on a fresh server', () => {
  it('refuses a visitor without the setup code', async () => {
    const res = await setup(owner, remote());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'SETUP_CODE_REQUIRED' });
    expect(users).toHaveLength(0);
    expect(logAuthEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'setup', outcome: 'setup_code_missing' }));
  });

  it('refuses a wrong code', async () => {
    getSetupCode(() => {});
    const res = await setup({ ...owner, setupCode: 'AAAA-AAAA-AAAA-AAAA' }, remote());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'SETUP_CODE_WRONG' });
    expect(users).toHaveLength(0);
  });

  it('creates the owner with the code, and the code is gone after', async () => {
    const code = getSetupCode(() => {});
    const res = await setup({ ...owner, setupCode: code.toLowerCase() }, remote());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'account_created', token: 'session-token' });
    expect(users).toEqual([expect.objectContaining({ username: 'owner', role: 'admin', isOwner: true })]);

    // The server has its owner: nobody else gets in, with or without the old code.
    users.length = 0;
    const again = await setup({ username: 'intruder', password: 'long-enough-password', setupCode: code }, remote());
    expect(again.status).toBe(403);
    expect(await again.json()).toMatchObject({ code: 'SETUP_CODE_WRONG' });
  });

  it('needs no code from this machine itself', async () => {
    const res = await setup(owner);
    expect(res.status).toBe(200);
    expect(users).toHaveLength(1);
  });

  it('makes one owner when two requests race', async () => {
    createDelayMs = 100;
    const code = getSetupCode(() => {});
    const [a, b] = await Promise.all([
      setup({ ...owner, setupCode: code }, remote()),
      setup({ username: 'second', password: 'long-enough-password', setupCode: code }, remote()),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(users).toHaveLength(1);
  });

  it('is closed once an account exists', async () => {
    users.push({ id: 'u1', username: 'owner', role: 'admin', isOwner: true });
    const res = await setup({ username: 'x-admin', password: 'long-enough-password' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'Setup is already complete.' });
  });
});

describe('GET /api/setup/status', () => {
  const status = async (headers: Record<string, string> = {}) =>
    (await fetch(`${base}/api/setup/status`, { headers })).json();

  it('tells a visitor that the code is needed, and prints it', async () => {
    const logged = jest.spyOn(console, 'log').mockImplementation(() => {});
    expect(await status(remote())).toMatchObject({ needsSetup: true, setupCodeRequired: true });
    expect(logged.mock.calls.flat().join('\n')).toMatch(/\[Setup\] {5}[A-Z2-9]{4}-/);
  });

  it('tells this machine it is not', async () => {
    expect(await status()).toMatchObject({ needsSetup: true, setupCodeRequired: false });
  });

  it('says nothing about a code once an account exists', async () => {
    users.push({ id: 'u1', username: 'owner', role: 'admin', isOwner: true });
    expect(await status(remote())).not.toHaveProperty('setupCodeRequired');
  });
});
