/** @jest-environment node */
const store: Record<string, unknown> = {};
let keyRow: { value: string; revision: string } | null = null;
const query = jest.fn(async () => ({ rows: keyRow ? [keyRow] : [] }));

jest.mock('../database', () => ({
  initDB: jest.fn(async () => ({ query })),
  getSystemSetting: jest.fn(async (key: string) => (key === 'lastFmApiKey' ? (keyRow ? JSON.parse(keyRow.value) : null) : store[key] ?? null)),
  setSystemSetting: jest.fn(async (key: string, value: unknown) => { store[key] = value; }),
}));
jest.mock('./metadata/providers/lastfm', () => ({ lastFmPlanProbe: jest.fn() }));

import { lastFmPlanProbe } from './metadata/providers/lastfm';
import {
  checkLastFmPlan, checkLastFmPlanFor, forgetLastFmKey, getLastFmPlan, lastFmProKey,
  noteLastFmProRequired, resetLastFmPlanState,
} from './lastfmPlan.service';

const probe = jest.mocked(lastFmPlanProbe);
const setKey = (key: string, revision: string) => { keyRow = { value: JSON.stringify(key), revision }; forgetLastFmKey(); };
const settle = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(store)) delete store[key];
  keyRow = null;
  resetLastFmPlanState();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

/**
 * Since 1 December 2026 Last.fm only lets a key call its other methods when
 * the key's owner has Pro. Norsona finds out the plan itself and turns the
 * Pro features off on Free.
 */
describe('the Last.fm plan', () => {
  it('is none without a key, and asks Last.fm nothing', async () => {
    expect(await getLastFmPlan()).toEqual({ plan: 'none', checkedAt: null });
    expect(await lastFmProKey()).toBe('');
    expect(probe).not.toHaveBeenCalled();
  });

  it('is unknown until checked, with the Pro features on meanwhile, then what Last.fm says', async () => {
    setKey('key-1', '100');
    probe.mockResolvedValue('pro');
    expect((await getLastFmPlan()).plan).toBe('unknown');
    expect(await lastFmProKey()).toBe('key-1');
    await settle();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith('key-1');
    expect(store.lastFmPlan).toMatchObject({ plan: 'pro', revision: '100' });
    expect((await getLastFmPlan()).plan).toBe('pro');
  });

  it('turns the Pro features off on Free and leaves the key for scrobbling', async () => {
    setKey('key-1', '100');
    probe.mockResolvedValue('free');
    expect(await checkLastFmPlan()).toMatchObject({ plan: 'free' });
    expect(await lastFmProKey()).toBe('');
  });

  it('checks a new key again', async () => {
    setKey('key-1', '100');
    probe.mockResolvedValue('free');
    await checkLastFmPlan();
    setKey('key-2', '101');
    probe.mockResolvedValue('pro');
    expect((await getLastFmPlan()).plan).toBe('unknown');
    await settle();
    expect(await getLastFmPlan()).toMatchObject({ plan: 'pro' });
  });

  it('switches to Free on a "Pro Required" answer for the saved key only', async () => {
    setKey('key-1', '100');
    probe.mockResolvedValue('pro');
    await checkLastFmPlan();
    await noteLastFmProRequired('another-key');
    expect((await getLastFmPlan()).plan).toBe('pro');
    await noteLastFmProRequired('key-1');
    expect((await getLastFmPlan()).plan).toBe('free');
    expect(await lastFmProKey()).toBe('');
  });

  it('keeps nothing when Last.fm cannot be reached, and waits before asking again', async () => {
    setKey('key-1', '100');
    probe.mockResolvedValue('unknown');
    expect(await checkLastFmPlan()).toEqual({ plan: 'unknown', checkedAt: null });
    expect(store.lastFmPlan).toBeUndefined();
    await getLastFmPlan();
    await settle();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('checks Free again after six hours, so a new Pro subscription unlocks by itself', async () => {
    setKey('key-1', '100');
    store.lastFmPlan = { plan: 'free', checkedAt: new Date(Date.now() - 7 * 3_600_000).toISOString(), revision: '100' };
    probe.mockResolvedValue('pro');
    expect((await getLastFmPlan()).plan).toBe('free');
    await settle();
    expect((await getLastFmPlan()).plan).toBe('pro');
  });

  it('does not check a recent answer again', async () => {
    setKey('key-1', '100');
    store.lastFmPlan = { plan: 'free', checkedAt: new Date(Date.now() - 3_600_000).toISOString(), revision: '100' };
    await getLastFmPlan();
    await settle();
    expect(probe).not.toHaveBeenCalled();
  });

  it('checks a key typed into Settings without keeping its answer, unless it is the saved key', async () => {
    setKey('key-1', '100');
    probe.mockResolvedValue('free');
    expect(await checkLastFmPlanFor('typed-key')).toMatchObject({ plan: 'free' });
    expect(store.lastFmPlan).toBeUndefined();
    expect(await checkLastFmPlanFor(' key-1 ')).toMatchObject({ plan: 'free' });
    expect(store.lastFmPlan).toMatchObject({ plan: 'free', revision: '100' });
  });
});
