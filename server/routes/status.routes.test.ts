/**
 * @jest-environment node
 *
 * /api/live, /api/ready and /api/version as a request meets them
 * (docs/archive/server-platform-m0.md M1-3).
 */
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const SECRETS: Record<string, string> = {
  llmApiKey: 'sk-llm-secret-value',
  llmBaseUrl: 'http://10.9.8.7:1234/v1',
  geniusApiKey: 'genius-secret-token',
  lastFmApiKey: 'lastfm-secret-key',
  theAudioDbApiKey: 'tadb-secret-key',
  fanartTvApiKey: 'fanart-secret-key',
  musicBrainzEnabled: 'true',
};

const query = jest.fn(async (text: string) => (text.includes('server_version')
  ? { rows: [{ postgres: '16.4', pgvector: '0.8.0' }] }
  : { rows: [{ '?column?': 1 }] }));
jest.mock('music-metadata', () => ({}), { virtual: true });
jest.mock('../database', () => ({
  initDB: jest.fn(async () => ({ query })),
  getSystemSetting: jest.fn(async (key: string) => SECRETS[key] ?? null),
  getSchemaState: jest.fn(() => null),
}));
jest.mock('../state', () => ({ dbConnected: false, isDatabaseConnecting: jest.fn(() => true), getUnsupportedExtensions: jest.fn(() => null), getSchemaProblem: jest.fn(() => null) }));
jest.mock('../services/auth.service', () => ({
  verifyToken: jest.fn(async (token: string) => ({
    'admin-session': { userId: 'a', username: 'admin', role: 'admin' },
    'listener-session': { userId: 'l', username: 'listener', role: 'user' },
    'admin-media-token': { userId: 'a', username: 'admin', role: 'admin', scope: 'media' },
  } as Record<string, unknown>)[token] ?? null),
}));
jest.mock('../services/downloadModels', () => ({
  getModelStatus: jest.fn(async () => [{ name: 'effnet', dir: '/models', files: [{ name: 'effnet', filename: 'x.pb', url: 'https://example.org/x.pb', size: 1, expectedSize: 2, state: 'missing', cached: false, downloading: false }] }]),
  isDownloadInProgress: jest.fn(() => false),
  getNextModelRetryAt: jest.fn(() => null),
}));

const state = jest.requireMock('../state') as { dbConnected: boolean; isDatabaseConnecting: jest.Mock; getUnsupportedExtensions: jest.Mock };

let server: Server;
let base: string;
let tmp: string;
const previousEnv = { ...process.env };

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-status-'));
  Object.assign(process.env, {
    NORSONA_DATA_DIR: path.join(tmp, 'data'),
    NORSONA_CACHE_DIR: path.join(tmp, 'cache'),
    DB_PASSWORD: 'db-secret-password',
    DB_HOST: 'db.internal.example',
    LLM_API_KEY: 'env-llm-secret',
    NORSONA_DB_RECOVERY_TOKEN: 'recovery-secret-token',
  });
  for (const dir of ['data/art-cache', 'cache']) fs.mkdirSync(path.join(tmp, dir), { recursive: true });
  const router = require('./status.routes').default;
  const app = express();
  app.use('/api', router);
  app.get('/api/other', (_req, res) => res.json({ reached: true }));
  server = await new Promise<Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  process.env = previousEnv;
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  state.dbConnected = true;
  state.isDatabaseConnecting.mockReturnValue(false);
  require('../services/providerHealth').resetProviderHealth();
});

const get = (route: string, token?: string) =>
  fetch(`${base}${route}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

describe('status routes', () => {
  it('/api/live answers while the database is down', async () => {
    state.dbConnected = false;
    const res = await get('/live');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('/api/ready is 503 with the database down and 200 once it is back', async () => {
    state.dbConnected = false;
    state.isDatabaseConnecting.mockReturnValue(true);
    const down = await get('/ready');
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ ready: false, checks: { database: 'connecting', schema: 'pending' } });

    state.dbConnected = true;
    const up = await get('/ready');
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ ready: true, checks: { database: 'ok', schema: 'ok', folders: { ok: true, notWritable: [] } } });
  });

  it('/api/ready names the extensions a connected database lacks, and nothing more', async () => {
    state.dbConnected = false;
    state.getUnsupportedExtensions.mockReturnValueOnce(['vector']);
    const res = await get('/ready');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ready: false, checks: { database: 'unsupported', extensions: ['vector'] } });
  });

  it('/api/ready is 503 when the database stops answering while marked connected', async () => {
    query.mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));
    const res = await get('/ready');
    expect(res.status).toBe(503);
    expect((await res.json()).checks.database).toBe('unreachable');
  });

  it('a provider outage leaves /api/ready at 200 and shows in the features', async () => {
    const { ProviderError, RateLimitError } = require('../services/metadata/errors');
    new ProviderError('genius', 'fetch failed (cause: ECONNRESET)');
    new RateLimitError('musicbrainz');
    expect((await get('/ready')).status).toBe(200);
    const info = await (await get('/version', 'admin-session')).json();
    expect(info.details.features.providers.genius).toMatchObject({ configured: true, status: 'failing' });
    expect(info.details.features.providers.musicbrainz).toMatchObject({ configured: true, status: 'rate-limited' });
    expect(info.details.features.providers.lastfm).toMatchObject({ configured: true, status: 'ok' });
  });

  it('/api/version gives the details to an admin session only', async () => {
    const anonymous = await (await get('/version')).json();
    expect(Object.keys(anonymous).sort()).toEqual(['apiVersion', 'buildDate', 'commit', 'name', 'version']);
    expect((await (await get('/version', 'listener-session')).json()).details).toBeUndefined();
    // A scoped token travels in media URLs; it never counts as a session.
    expect((await (await get('/version', 'admin-media-token')).json()).details).toBeUndefined();
    const admin = await (await get('/version', 'admin-session')).json();
    expect(admin.details).toMatchObject({
      database: { connected: true, postgres: '16.4', pgvector: '0.8.0' },
      models: { state: 'missing', ready: 0, total: 1 },
      features: { analysis: { available: false }, llm: { configured: true } },
    });
  });

  it('no response carries a secret, a host or a path', async () => {
    state.dbConnected = false;
    const bodies = [
      await (await get('/live')).text(),
      await (await get('/ready')).text(),
      await (await get('/version')).text(),
      await (await get('/version', 'admin-session')).text(),
    ];
    state.dbConnected = true;
    bodies.push(await (await get('/ready')).text(), await (await get('/version', 'admin-session')).text());
    const forbidden = [
      ...Object.values(SECRETS).filter(value => value !== 'true'),
      '10.9.8.7', 'db-secret-password', 'db.internal.example', 'env-llm-secret', 'recovery-secret-token',
      tmp, path.resolve(__dirname, '..', '..'), '/models', 'example.org',
    ];
    for (const body of bodies) {
      for (const value of forbidden) expect(body).not.toContain(value);
    }
  });

  it('only answers its own routes: other /api requests pass through untouched', async () => {
    const res = await get('/other');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBeNull();
  });
});
