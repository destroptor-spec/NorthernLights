/**
 * @jest-environment node
 */
const mockStore = { ready: jest.fn(async () => false), download: jest.fn(async () => {}), status: jest.fn(), isDownloading: jest.fn(() => false) };
jest.mock('./modelStore', () => ({ ...jest.requireActual('./modelStore'), createModelStore: () => mockStore }));

import { downloadModels, downloadModelsAtStart, getNextModelRetryAt, stopModelRetries, whenModelsReady, MODEL_MANIFEST } from './downloadModels';

const delays = [1000, 5000, 20000];

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  stopModelRetries();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('downloadModelsAtStart', () => {
  it('reads the shipped manifest', () => {
    expect(MODEL_MANIFEST.files).toHaveLength(11);
  });

  it('plans nothing when the first attempt works', async () => {
    const onLateReady = jest.fn();
    const download = jest.fn(async () => {});
    await downloadModelsAtStart(onLateReady, { delays, download, ready: async () => true });
    expect(download).toHaveBeenCalledTimes(1);
    expect(getNextModelRetryAt()).toBeNull();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(download).toHaveBeenCalledTimes(1);
    expect(onLateReady).not.toHaveBeenCalled();
  });

  it('keeps trying with longer waits, then starts the waiting work', async () => {
    const onLateReady = jest.fn();
    let calls = 0;
    const download = jest.fn(async () => { if (++calls < 4) throw new Error('fetch failed'); });

    await downloadModelsAtStart(onLateReady, { delays, download, ready: async () => false });
    expect(download).toHaveBeenCalledTimes(1);
    expect(getNextModelRetryAt()).toBe(Date.now() + 1000);

    await jest.advanceTimersByTimeAsync(1000);
    expect(download).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(4999);
    expect(download).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(download).toHaveBeenCalledTimes(3);
    // The last wait repeats.
    await jest.advanceTimersByTimeAsync(20_000);
    expect(download).toHaveBeenCalledTimes(4);
    expect(onLateReady).toHaveBeenCalledTimes(1);
    expect(getNextModelRetryAt()).toBeNull();

    await jest.advanceTimersByTimeAsync(100_000);
    expect(download).toHaveBeenCalledTimes(4);
  });

  it('does not download again when Settings fetched the models meanwhile', async () => {
    const onLateReady = jest.fn();
    const download = jest.fn(async () => { throw new Error('fetch failed'); });
    await downloadModelsAtStart(onLateReady, { delays, download, ready: async () => true });
    await jest.advanceTimersByTimeAsync(1000);
    expect(download).toHaveBeenCalledTimes(1);
    expect(onLateReady).toHaveBeenCalledTimes(1);
  });
});

describe('whenModelsReady', () => {
  beforeEach(() => {
    jest.useRealTimers();
    mockStore.ready.mockReset();
    mockStore.download.mockReset().mockResolvedValue(undefined);
  });
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  it('waits for a download that gets all models, then calls back once', async () => {
    // A first scan that had to put analysis off while the models were downloading.
    mockStore.ready.mockResolvedValue(false);
    const callback = jest.fn();
    whenModelsReady(callback);
    await settle();
    expect(callback).not.toHaveBeenCalled();

    mockStore.ready.mockResolvedValue(true);
    await downloadModels();
    await settle();
    expect(callback).toHaveBeenCalledTimes(1);

    await downloadModels();
    await settle();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('calls back at once when the models are already there', async () => {
    mockStore.ready.mockResolvedValue(true);
    const callback = jest.fn();
    whenModelsReady(callback);
    await settle();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('keeps waiting after a failed download', async () => {
    mockStore.ready.mockResolvedValue(false);
    mockStore.download.mockRejectedValue(new Error('fetch failed'));
    const callback = jest.fn();
    whenModelsReady(callback);
    await expect(downloadModels()).rejects.toThrow('fetch failed');
    await settle();
    expect(callback).not.toHaveBeenCalled();
  });
});
