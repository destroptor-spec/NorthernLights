/** @jest-environment node */
jest.mock('../database', () => ({ getUserTokenCutoffs: jest.fn() }));

import { getUserTokenCutoffs } from '../database';
import { forgetTokenCutoffs, isTokenCurrent, resetTokenCutoffCacheForTests } from './tokenCutoff.service';

const lookup = jest.mocked(getUserTokenCutoffs);
const at = (seconds: number) => new Date(seconds * 1000);

beforeEach(() => {
  jest.clearAllMocks();
  resetTokenCutoffCacheForTests();
});

describe('isTokenCurrent', () => {
  it('lets every token of an account never signed out through', async () => {
    lookup.mockResolvedValue({ sessionsValidAfter: null, playbackTokensValidAfter: null });
    await expect(isTokenCurrent({ userId: 'u', iat: 1 })).resolves.toBe(true);
  });

  it('refuses sign-in tokens issued before the cut-off and keeps ones from that second on', async () => {
    lookup.mockResolvedValue({ sessionsValidAfter: new Date(1000_500), playbackTokensValidAfter: null });
    await expect(isTokenCurrent({ userId: 'u', iat: 999 })).resolves.toBe(false);
    await expect(isTokenCurrent({ userId: 'u', iat: 1000 })).resolves.toBe(true);
    await expect(isTokenCurrent({ userId: 'u', iat: 1001, scope: 'sse' })).resolves.toBe(true);
    await expect(isTokenCurrent({ userId: 'u', iat: 999, scope: 'sse' })).resolves.toBe(false);
  });

  it('judges media, receiver and output credentials by the playback cut-off alone', async () => {
    // A password change: sign-ins end, playback carries on.
    lookup.mockResolvedValue({ sessionsValidAfter: at(1000), playbackTokensValidAfter: null });
    for (const scope of ['media', 'receiver', 'output']) {
      await expect(isTokenCurrent({ userId: 'u', iat: 10, scope })).resolves.toBe(true);
    }
    // A reset: playback ends too.
    forgetTokenCutoffs('u');
    lookup.mockResolvedValue({ sessionsValidAfter: at(1000), playbackTokensValidAfter: at(1000) });
    await expect(isTokenCurrent({ userId: 'u', iat: 10, scope: 'media' })).resolves.toBe(false);
  });

  it('refuses tokens of an account that no longer exists', async () => {
    lookup.mockResolvedValue(null);
    await expect(isTokenCurrent({ userId: 'gone', iat: 1 })).resolves.toBe(false);
    await expect(isTokenCurrent({ iat: 1 })).resolves.toBe(false);
  });

  it('looks each account up once while cached, and again once forgotten', async () => {
    lookup.mockResolvedValue({ sessionsValidAfter: null, playbackTokensValidAfter: null });
    await Promise.all([isTokenCurrent({ userId: 'u', iat: 1 }), isTokenCurrent({ userId: 'u', iat: 1 })]);
    await isTokenCurrent({ userId: 'u', iat: 1 });
    expect(lookup).toHaveBeenCalledTimes(1);

    forgetTokenCutoffs('u');
    lookup.mockResolvedValue({ sessionsValidAfter: at(50), playbackTokensValidAfter: at(50) });
    await expect(isTokenCurrent({ userId: 'u', iat: 1 })).resolves.toBe(false);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('does not cache a lookup that started before the account was signed out', async () => {
    let finishStale!: (value: { sessionsValidAfter: null; playbackTokensValidAfter: null }) => void;
    lookup.mockReturnValueOnce(new Promise(resolve => { finishStale = resolve; }));
    const stale = isTokenCurrent({ userId: 'u', iat: 1 });

    forgetTokenCutoffs('u');
    finishStale({ sessionsValidAfter: null, playbackTokensValidAfter: null });
    await stale;

    lookup.mockResolvedValue({ sessionsValidAfter: at(50), playbackTokensValidAfter: at(50) });
    await expect(isTokenCurrent({ userId: 'u', iat: 1 })).resolves.toBe(false);
  });

  it('lets tokens through while the database cannot answer, keeping what it last knew', async () => {
    lookup.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }));
    await expect(isTokenCurrent({ userId: 'u', iat: 1 })).resolves.toBe(true);
  });
});
