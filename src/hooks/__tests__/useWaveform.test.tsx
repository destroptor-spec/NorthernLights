import { renderHook, waitFor } from '@testing-library/react';

const mockRequest = jest.fn();
jest.mock('../../api/norsonaApi', () => ({ norsonaApiRequest: (path: string) => mockRequest(path) }));
const mockState = { playlist: [] as { id: string }[], currentIndex: 0 as number | null, getAuthHeader: () => ({}) };
jest.mock('../../store/index', () => {
  const usePlayerStore = (select: (s: unknown) => unknown) => select(mockState);
  usePlayerStore.getState = () => mockState;
  return { usePlayerStore };
});
import { useWaveform } from '../useWaveform';

beforeEach(() => { mockRequest.mockReset().mockImplementation(async () => ({ peaks: [1, 2, 3] })); });

test('asks once for two bars, then for the next song, which is there when it starts', async () => {
  mockState.playlist = [{ id: 'a' }, { id: 'b' }];
  renderHook(() => useWaveform('a'));
  const { result, rerender } = renderHook(({ id }) => useWaveform(id), { initialProps: { id: 'a' } });
  expect(result.current).toBeNull();
  await waitFor(() => expect(result.current).toEqual([1, 2, 3]));
  await waitFor(() => expect(mockRequest.mock.calls.map(([path]) => path)).toEqual(['/tracks/a/waveform', '/tracks/b/waveform']));
  const shown = result.current;
  rerender({ id: 'a' });
  expect(result.current).toBe(shown); // the same list: nothing is drawn or swept again
  mockState.currentIndex = 1;
  rerender({ id: 'b' });
  expect(result.current).toEqual([1, 2, 3]);
});

test('shows none for a song without one, or without an answer', async () => {
  mockState.playlist = [];
  mockRequest.mockImplementation(async (path: string) => { if (path.includes('gone')) throw new Error('offline'); return { peaks: null }; });
  const { result, rerender } = renderHook(({ id }) => useWaveform(id), { initialProps: { id: 'gone' } });
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
  rerender({ id: 'silent' });
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
  expect(result.current).toBeNull();
});
