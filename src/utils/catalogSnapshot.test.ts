import { get, set } from 'idb-keyval';
import { norsonaApiRequest } from '../api/norsonaApi';
import { loadCatalogSnapshot, readStoredCatalog } from './catalogSnapshot';

jest.mock('idb-keyval', () => ({ get: jest.fn(), set: jest.fn() }));
jest.mock('../api/norsonaApi', () => ({ norsonaApiRequest: jest.fn() }));
const catalog = { artists: [], albums: [], genres: [] };
beforeEach(() => jest.resetAllMocks());
it('reuses a complete catalog only after its account-scoped revision matches', async () => {
  jest.mocked(get).mockResolvedValue({ ...catalog, revision: 'one' });
  jest.mocked(norsonaApiRequest).mockResolvedValue({ revision: 'one' });
  const result = await loadCatalogSnapshot('alice', {}, new AbortController().signal);
  expect(get).toHaveBeenCalledWith('aurora-catalog-v2:alice');
  expect(result.catalog).toMatchObject(catalog);
});
it('discards a changed revision and never persists a walk spanning a library change', async () => {
  jest.mocked(get).mockResolvedValue({ ...catalog, revision: 'old' });
  jest.mocked(norsonaApiRequest).mockResolvedValueOnce({ revision: 'one' }).mockResolvedValueOnce({ revision: 'two' });
  const result = await loadCatalogSnapshot('alice', {}, new AbortController().signal);
  expect(result.catalog).toBeUndefined();
  await result.save(catalog);
  expect(set).not.toHaveBeenCalled();
});
it('hands over the stored lists before the server has said whether they hold', async () => {
  jest.mocked(get).mockResolvedValue({ ...catalog, revision: 'old' });
  let answer = (_: unknown) => {};
  jest.mocked(norsonaApiRequest).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
  const onStored = jest.fn();
  const loading = loadCatalogSnapshot('alice', {}, new AbortController().signal, onStored);
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(onStored).toHaveBeenCalledWith(expect.objectContaining(catalog));
  answer({ revision: 'new' });
  expect((await loading).catalog).toBeUndefined();
});
it('confirms the very lists the first page opened with, and only for that user', async () => {
  jest.mocked(get).mockImplementation(async () => ({ ...catalog, revision: 'one' }));
  jest.mocked(norsonaApiRequest).mockResolvedValue({ revision: 'one' });
  const opened = await readStoredCatalog('alice');
  expect((await loadCatalogSnapshot('alice', {}, new AbortController().signal)).catalog).toBe(opened);
  await readStoredCatalog('alice');
  await loadCatalogSnapshot('bob', {}, new AbortController().signal);
  expect(get).toHaveBeenLastCalledWith('aurora-catalog-v2:bob');
});
