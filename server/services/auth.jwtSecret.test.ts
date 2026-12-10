/**
 * A fresh server has no JWT secret yet. Setup signs three tokens at once
 * (session, media, event stream); they must all get the same, stored secret.
 */
describe('getJwtSecret on a fresh server', () => {
  function load(stored: { value: string | null }) {
    const getSystemSetting = jest.fn(async () => stored.value);
    const setSystemSetting = jest.fn(async (_key: string, value: string) => { stored.value = value; });
    let auth!: typeof import('./auth.service');
    jest.isolateModules(() => {
      jest.doMock('../database', () => ({ getSystemSetting, setSystemSetting, getUserTokenCutoffs: async () => ({ sessionsValidAfter: null, playbackTokensValidAfter: null }) }));
      auth = require('./auth.service');
    });
    return { auth, getSystemSetting, setSystemSetting };
  }

  afterEach(() => jest.dontMock('../database'));

  it('generates and stores one secret when several tokens are signed at once', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const stored = { value: null as string | null };
    const { auth, setSystemSetting } = load(stored);
    const user = { userId: 'u1', username: 'owner', role: 'admin' };
    const tokens = await Promise.all([auth.generateToken(user), auth.generateToken(user), auth.generateToken(user)]);
    expect(setSystemSetting).toHaveBeenCalledTimes(1);
    for (const token of tokens) {
      expect(await auth.verifyToken(token)).toMatchObject({ userId: 'u1' });
    }
    expect(await auth.getJwtSecret()).toBe(stored.value);
    log.mockRestore();
  });

  it('tries again after a failed lookup', async () => {
    const stored = { value: 'stored-secret' as string | null };
    const { auth, getSystemSetting } = load(stored);
    getSystemSetting.mockRejectedValueOnce(new Error('database down'));
    await expect(auth.getJwtSecret()).rejects.toThrow('database down');
    await expect(auth.getJwtSecret()).resolves.toBe('stored-secret');
  });
});
