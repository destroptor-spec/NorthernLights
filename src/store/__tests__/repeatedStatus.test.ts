/** @jest-environment jsdom */
// A Cast device says what it plays every few seconds. A phone that slept gets
// all of it on waking, and each used to save the whole queue several times:
// 24 s of a frozen screen for an hour and 300 songs on a slow phone.
import type { PlaybackCallbacks } from '../../utils/PlaybackManager';

let mockCallbacks: PlaybackCallbacks;
jest.mock('../../utils/PlaybackManager', () => ({
  playbackManager: { setCallbacks: (callbacks: PlaybackCallbacks) => { mockCallbacks = callbacks; }, setVolume: jest.fn() },
}));
jest.mock('../../utils/CastManager', () => ({
  castManager: {
    isConnected: () => true, receiverFollowsSession: () => false, hasStoredSession: () => false,
    setDiagnosticsVerbose: jest.fn(), addStateChangeListener: jest.fn(),
  },
}));

import { usePlayerStore } from '../index';

const queue = ['a', 'b'].map((id) => ({ id, queueEntryId: id, path: `/${id}.mp3`, title: id, duration: 100 }));
const saved = () => JSON.parse(localStorage.getItem('player-store')!).state;
const status = (state: 'playing' | 'paused', time: number) => {
  mockCallbacks.onDuration?.(100);
  mockCallbacks.onTimeUpdate?.(time);
  mockCallbacks.onBufferingChange?.(false);
  mockCallbacks.onVolumeChange?.(0.5);
  mockCallbacks.onPlayStateChange?.(state);
};

it('saves the queue for news only, not for each repeated status', () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as unknown as typeof fetch;
  usePlayerStore.setState({ playlist: queue as never, currentIndex: 0, isInfinityMode: false });
  status('playing', 1);
  const write = jest.spyOn(Storage.prototype, 'setItem');
  const changed = jest.fn();
  const stop = usePlayerStore.subscribe(changed);
  for (let i = 2; i < 30; i++) status('playing', i);
  expect(write).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  stop();

  status('paused', 30);
  expect(saved().playbackState).toBe('paused');
  mockCallbacks.onTrackChange?.(1);
  expect(saved().currentIndex).toBe(1);
  write.mockRestore();
});
