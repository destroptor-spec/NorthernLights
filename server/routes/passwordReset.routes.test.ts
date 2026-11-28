/** @jest-environment node */
jest.mock('music-metadata', () => ({}), { virtual: true });
jest.mock('../database', () => ({
  getUserById: jest.fn(),
  getUserByUsername: jest.fn(),
  setUserPassword: jest.fn(async () => true),
  updateLastLogin: jest.fn(),
  updateUser: jest.fn(),
  changeProtectedAccount: jest.fn(),
}));
jest.mock('../services/auth.service', () => ({
  ...jest.requireActual('../services/auth.service'),
  verifyPassword: jest.fn(async () => true),
  hashPassword: jest.fn(async (pw: string) => `hash:${pw}`),
  generateToken: jest.fn(async () => 'token'),
}));
jest.mock('../services/scopedToken.service', () => ({
  ...jest.requireActual('../services/scopedToken.service'),
  generateScopedToken: jest.fn(async (scope: string) => `${scope}-token`),
}));
jest.mock('../services/tokenCutoff.service', () => ({ forgetTokenCutoffs: jest.fn(), isTokenCurrent: jest.fn(async () => true) }));
jest.mock('../services/turnstile.service', () => ({ getTurnstileConfig: jest.fn(async () => ({ enabled: false })), verifyTurnstileToken: jest.fn() }));
jest.mock('../services/hubRefresh.service', () => ({ queueLlmHubRefreshForUser: jest.fn() }));
jest.mock('../services/authLog.service', () => ({ logAuthEvent: jest.fn() }));

import type { Request, Response } from 'express';
import adminRouter from './admin.routes';
import authRouter from './auth.routes';
import { getUserById, getUserByUsername, setUserPassword, updateUser } from '../database';
import { forgetTokenCutoffs } from '../services/tokenCutoff.service';
import { logAuthEvent } from '../services/authLog.service';
import { generateTemporaryPassword } from '../services/auth.service';

async function call(router: any, method: string, path: string, req: Record<string, unknown>) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route.stack.some((h: any) => h.method === method));
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), set: jest.fn().mockReturnThis() };
  const handlers = layer.route.stack.map((h: any) => h.handle);
  await handlers[handlers.length - 1]({ params: {}, query: {}, body: {}, ip: '127.0.0.1', headers: {}, get: () => undefined, ...req } as unknown as Request, res as unknown as Response, jest.fn());
  return res;
}

const ADMIN = { userId: '00000000-0000-4000-8000-000000000001', username: 'andreas', role: 'admin' };
const BO = '00000000-0000-4000-8000-000000000002';
const OWNER = '00000000-0000-4000-8000-000000000003';

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getUserById).mockImplementation(async (id: string) => ({
    [BO]: { id: BO, username: 'bo', role: 'user', is_owner: false },
    [OWNER]: { id: OWNER, username: 'owner', role: 'admin', is_owner: true },
  } as Record<string, unknown>)[id] as never ?? null);
});

describe('generateTemporaryPassword', () => {
  it('makes four groups of four unambiguous characters', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const pw = generateTemporaryPassword();
      expect(pw).toMatch(/^[a-hjkmnp-z2-9]{4}(-[a-hjkmnp-z2-9]{4}){3}$/);
      seen.add(pw);
    }
    expect(seen.size).toBe(50);
  });
});

describe('POST /api/admin/users/:id/reset-password', () => {
  it('sets a new password, signs the account out everywhere and shows the password once', async () => {
    const res = await call(adminRouter, 'post', '/users/:id/reset-password', { user: ADMIN, params: { id: BO } });
    const body = res.json.mock.calls[0][0];
    expect(body).toMatchObject({ status: 'reset', username: 'bo' });
    expect(body.password).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    expect(setUserPassword).toHaveBeenCalledWith(BO, `hash:${body.password}`, {
      mustChange: true,
      signOutAt: expect.any(Date),
      includePlayback: true,
    });
    expect(forgetTokenCutoffs).toHaveBeenCalledWith(BO);
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(logAuthEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'password_reset', username: 'bo', actor: 'andreas' }));
  });

  it('refuses the owner\'s account', async () => {
    const res = await call(adminRouter, 'post', '/users/:id/reset-password', { user: ADMIN, params: { id: OWNER } });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(setUserPassword).not.toHaveBeenCalled();
  });

  it('refuses the admin\'s own account', async () => {
    const res = await call(adminRouter, 'post', '/users/:id/reset-password', { user: ADMIN, params: { id: ADMIN.userId } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(setUserPassword).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown or malformed id without asking the database to parse it', async () => {
    const missing = await call(adminRouter, 'post', '/users/:id/reset-password', { user: ADMIN, params: { id: '00000000-0000-4000-8000-0000000000ff' } });
    expect(missing.status).toHaveBeenCalledWith(404);
    const malformed = await call(adminRouter, 'post', '/users/:id/reset-password', { user: ADMIN, params: { id: 'nope' } });
    expect(malformed.status).toHaveBeenCalledWith(404);
    expect(getUserById).toHaveBeenCalledTimes(1);
  });
});

it('PUT /api/admin/users/:id no longer sets a password', async () => {
  const res = await call(adminRouter, 'put', '/users/:id', { user: ADMIN, params: { id: OWNER }, body: { password: 'a-long-enough-password' } });
  expect(res.status).toHaveBeenCalledWith(400);
  expect(updateUser).not.toHaveBeenCalled();
});

describe('POST /api/auth/login after a reset', () => {
  let attempt = 0;
  const login = (body: Record<string, unknown>) => {
    // A fresh name per call keeps the per-name attempt counter out of the way.
    const username = `bo${++attempt}`;
    jest.mocked(getUserByUsername).mockResolvedValue({ id: BO, username, role: 'user', password_hash: 'h', must_change_password: true } as never);
    return call(authRouter, 'post', '/login', { body: { username, password: 'k7mq-x3vd-ph9t-c2wn', ...body } });
  };

  it('asks for a new password instead of signing in', async () => {
    const res = await login({});
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'password_change_required' });
    expect(setUserPassword).not.toHaveBeenCalled();
  });

  it('refuses a short new password', async () => {
    const res = await login({ newPassword: 'short' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'password_too_short' });
  });

  it('refuses keeping the password the admin gave out', async () => {
    const res = await login({ newPassword: 'k7mq-x3vd-ph9t-c2wn' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'password_unchanged' });
  });

  it('sets the new password and signs in', async () => {
    const res = await login({ newPassword: 'my-own-new-password' });
    expect(setUserPassword).toHaveBeenCalledWith(BO, 'hash:my-own-new-password', {
      mustChange: false,
      signOutAt: expect.any(Date),
      includePlayback: false,
    });
    expect(forgetTokenCutoffs).toHaveBeenCalledWith(BO);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0]).toMatchObject({ token: 'token', mediaToken: 'media-token', sseToken: 'sse-token' });
  });

  it('ignores newPassword on an account without a reset', async () => {
    jest.mocked(getUserByUsername).mockResolvedValue({ id: BO, username: 'carl', role: 'user', password_hash: 'h', must_change_password: false } as never);
    const res = await call(authRouter, 'post', '/login', { body: { username: 'carl', password: 'whatever-it-is', newPassword: 'something-else-entirely' } });
    expect(setUserPassword).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0]).toMatchObject({ token: 'token' });
  });
});

it('POST /api/auth/change-password signs out other sign-ins but not playback, and hands this device new tokens', async () => {
  jest.mocked(getUserByUsername).mockResolvedValue({ id: BO, username: 'bo', role: 'user', password_hash: 'h' } as never);
  const res = await call(authRouter, 'post', '/change-password', {
    user: { userId: BO, username: 'bo', role: 'user' },
    body: { currentPassword: 'old-password-here', newPassword: 'new-password-here', rememberMe: false },
  });
  expect(setUserPassword).toHaveBeenCalledWith(BO, 'hash:new-password-here', {
    mustChange: false,
    signOutAt: expect.any(Date),
    includePlayback: false,
  });
  expect(forgetTokenCutoffs).toHaveBeenCalledWith(BO);
  expect(res.json.mock.calls[0][0]).toMatchObject({ status: 'changed', token: 'token', mediaToken: 'media-token', sseToken: 'sse-token' });
});
