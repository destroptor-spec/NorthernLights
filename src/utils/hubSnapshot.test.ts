const store = new Map<string, unknown>();
jest.mock('idb-keyval', () => ({
  get: jest.fn(async (key: string) => store.get(key)),
  set: jest.fn(async (key: string, value: unknown) => { store.set(key, value); }),
  del: jest.fn(async (key: string) => { store.delete(key); }),
}));
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const fresh = () => { jest.resetModules(); return require('./hubSnapshot') as typeof import('./hubSnapshot'); };
beforeEach(() => store.clear());

it('gives the same user the Hub back after a restart, and nobody else', async () => {
  const before = fresh();
  before.saveHubSnapshot('u1', { collections: [{ id: 'c1' }] });
  before.saveHubSnapshot('u1', { smart: { jumpBackIn: [] } });
  await settle();
  const after = fresh();
  await after.primeHubSnapshot();
  expect(after.readHubSnapshot('u1')).toMatchObject({ collections: [{ id: 'c1' }], smart: { jumpBackIn: [] } });
  expect(after.readHubSnapshot('u2')).toBeNull();
  expect(after.readHubSnapshot(undefined)).toBeNull();
});

it("replaces another user's Hub rather than mixing the two", () => {
  const snapshot = fresh();
  snapshot.saveHubSnapshot('u1', { collections: [{ id: 'c1' }] });
  snapshot.saveHubSnapshot('u2', { smart: {} });
  expect(snapshot.readHubSnapshot('u1')).toBeNull();
  expect(snapshot.readHubSnapshot('u2')?.collections).toBeUndefined();
});

it('is gone after signing out, also when a read was still under way', async () => {
  store.set('aurora-hub-v1', { userId: 'u1', collections: [] });
  const snapshot = fresh();
  const reading = snapshot.primeHubSnapshot();
  snapshot.clearHubSnapshot();
  await reading;
  await settle();
  expect(snapshot.readHubSnapshot('u1')).toBeNull();
  expect(store.size).toBe(0);
});
