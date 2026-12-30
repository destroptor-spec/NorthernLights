/** @jest-environment node */
// Connecting MusicBrainz and Last.fm: who may start it, which callbacks count,
// and where the browser may be sent afterwards.
const system = new Map<string, unknown>();
const users = new Map<string, unknown>();
const setSystemSetting = jest.fn(async (key: string, value: unknown) => { system.set(key, value); });
jest.mock('../database', () => ({
  getSystemSetting: jest.fn(async (key: string) => system.get(key) ?? null),
  setSystemSetting,
  getUserSetting: jest.fn(async (user: string, key: string) => users.get(`${user}:${key}`) ?? null),
  setUserSetting: jest.fn(async (user: string, key: string, value: unknown) => { users.set(`${user}:${key}`, value); }),
}));
const lfmFetch = jest.fn(async (_user: string, method: string): Promise<unknown> =>
  method === 'auth.getToken' ? { token: 'request-token' } : { session: { key: 'session-key', name: 'bo' } });
jest.mock('../services/lastfm.service', () => ({ lfmFetch }));
jest.mock('../services/lastfmPlan.service', () => ({}));
jest.mock('../services/popularTracks.service', () => ({}));
jest.mock('../services/listenbrainz.service', () => ({}));
jest.mock('../services/musicbrainz.service', () => ({}));
jest.mock('../services/debugLogger.service', () => ({ writeDebugLog: jest.fn() }));
jest.mock('../services/artistImageEnrichment.service', () => ({}));
jest.mock('../services/metadata', () => ({}));
jest.mock('../services/metadata/providers/musicbrainz', () => ({}));
jest.mock('../services/youtube.service', () => ({}));

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import router from './providers.routes';
import { startMusicBrainzSignIn, takeMusicBrainzSignIn } from '../services/providerSignIn';

const APP = 'https://music.example.com';
const realFetch = global.fetch;
const provider = jest.fn(async (url: string) => new Response(
  JSON.stringify(url.endsWith('/token') ? { access_token: 'new', refresh_token: 'r', expires_in: 60 } : { sub: 'bo' }), { status: 200 }));
let server: Server;
let base: string;

beforeAll(async () => {
  process.env.ALLOWED_ORIGINS = `${APP},http://localhost:3000`;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.get('x-role');
    if (role) req.user = { userId: 'u1', username: 'bo', role } as typeof req.user;
    next();
  });
  app.use('/api', router);
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/providers`;
  global.fetch = ((url: string, init?: RequestInit) =>
    String(url).startsWith('http://127.0.0.1') ? realFetch(url, init) : provider(String(url))) as typeof fetch;
});

afterAll(async () => {
  global.fetch = realFetch;
  delete process.env.ALLOWED_ORIGINS;
  jest.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  system.clear(); users.clear();
  setSystemSetting.mockClear(); provider.mockClear(); lfmFetch.mockClear();
  for (const key of ['musicBrainzClientId', 'musicBrainzClientSecret', 'lastFmApiKey', 'lastFmSharedSecret']) system.set(key, 'configured');
});

const call = (path: string, role?: string, method = 'GET') =>
  fetch(`${base}${path}`, { method, redirect: 'manual', headers: role ? { 'x-role': role } : {} });
const goesTo = async (path: string) => (await call(path)).headers.get('location');

async function mbState(origin: string): Promise<string> {
  const { url } = await (await call(`/musicbrainz/authorize?origin=${encodeURIComponent(origin)}`, 'admin')).json();
  return new URL(url).searchParams.get('state')!;
}

describe('MusicBrainz', () => {
  it('only admins may connect or disconnect', async () => {
    expect((await call(`/musicbrainz/authorize?origin=${APP}`, 'user')).status).toBe(403);
    expect((await call('/musicbrainz/disconnect', 'user', 'POST')).status).toBe(403);
    expect(setSystemSetting).not.toHaveBeenCalled();
    expect((await call('/musicbrainz/disconnect', 'admin', 'POST')).status).toBe(200);
  });

  it('connects with the state it gave out, once', async () => {
    const state = await mbState(APP);
    expect(await goesTo(`/musicbrainz/callback?code=c&state=${state}`)).toBe(`${APP}/?mb_connected=1`);
    expect(system.get('musicBrainzAccessToken')).toBe('new');
    provider.mockClear();
    expect(await goesTo(`/musicbrainz/callback?code=c&state=${state}`)).toBe('/?mb_error=state_mismatch');
    expect(provider).not.toHaveBeenCalled();
  });

  it.each(['', '&state=', '&state=uid:u1', '&state=norsona', '&state[]=x'])('a callback nobody started changes nothing (%s)', async (state) => {
    expect(await goesTo(`/musicbrainz/callback?code=c${state}`)).toBe('/?mb_error=state_mismatch');
    expect(provider).not.toHaveBeenCalled();
    expect(setSystemSetting).not.toHaveBeenCalled();
  });

  it.each(['https://evil.example', `${APP}.evil.example`, `${APP}@evil.example`, '//evil.example', 'javascript:alert(1)'])('never returns to %s', async (origin) => {
    expect(await goesTo(`/musicbrainz/callback?code=c&state=${await mbState(origin)}`)).toBe('/?mb_connected=1');
  });

  it('passes on what MusicBrainz says when it is refused', async () => {
    expect(await goesTo(`/musicbrainz/callback?error=access_denied&state=${await mbState('http://localhost:3000')}`))
      .toBe('http://localhost:3000/?mb_error=access_denied');
  });

  it('a connection left for ten minutes no longer counts', () => {
    const state = startMusicBrainzSignIn(APP, 0);
    expect(takeMusicBrainzSignIn(state, 10 * 60 * 1000)).toBeNull();
  });
});

describe('Last.fm', () => {
  it('connects and returns to the app when the state matches', async () => {
    await call(`/lastfm/authorize?origin=${APP}`, 'user');
    const state = users.get('u1:lastFmPendingState');
    expect(await goesTo(`/lastfm/callback?cb_user=u1&cb_state=${state}&token=t`)).toBe(`${APP}/?lfm_connected=1`);
    expect(users.get('u1:lastFmSessionKey')).toBe('session-key');
  });

  it('without the right state it stays on this server and changes nothing', async () => {
    await call(`/lastfm/authorize?origin=${APP}`, 'user');
    lfmFetch.mockClear();
    expect(await goesTo('/lastfm/callback?cb_user=u1&cb_state=wrong&token=t')).toBe('/?lfm_error=state_mismatch');
    expect(await goesTo('/lastfm/callback?cb_user=u1&cb_state=wrong&error=x')).toBe('/?lfm_error=state_mismatch');
    expect(await goesTo('/lastfm/callback?cb_user=u1')).toBe('/?lfm_error=missing_state');
    expect(lfmFetch).not.toHaveBeenCalled();
    expect(users.get('u1:lastFmSessionKey')).toBeUndefined();
  });

  it('an address saved before this check is not trusted either', async () => {
    users.set('u1:lastFmPendingState', 's');
    users.set('u1:lastFmAppOrigin', 'https://evil.example');
    expect(await goesTo('/lastfm/callback?cb_user=u1&cb_state=s&token=t')).toBe('/?lfm_connected=1');
  });
});
