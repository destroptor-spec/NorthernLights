import { usePlayerStore } from '../../store';
import { getPlaybackTimeSnapshot } from '../../store/playbackTime';
import type { TrackInfo } from '../fileSystem';
import type { NativeCommand, NativeEvent, NativePlayerState } from '../nativeBridge';
import { NativePlaybackManager, toNativeEntry } from '../NativePlaybackManager';

const track = (n: number) => ({
  id: `t${n}`, path: `api-v1:t${n}`, title: `Song ${n}`, artist: 'Someone', album: 'Album', duration: 200, queueEntryId: `e${n}`,
  url: 'https://x/stream?token=secret', rawUrl: 'https://x/raw?token=secret', artUrl: 'https://x/api/v1/artwork/ab12?sig=s&token=secret',
}) as unknown as TrackInfo;

let sent: NativeCommand[];
let say: (event: NativeEvent) => void;
let manager: NativePlaybackManager;
const callbacks = {
  onTrackChange: jest.fn(), onPlayStateChange: jest.fn(), onEnded: jest.fn(), onTimeUpdate: jest.fn(), onBufferingChange: jest.fn(), onDuration: jest.fn(),
};
const last = (type: NativeCommand['type']) => sent.filter((command) => command.type === type).at(-1) as any;
const state = (change: Partial<NativePlayerState> = {}): NativePlayerState => ({
  seq: 1, entryId: 'e1', turn: 1, skipped: false, positionMs: 0, at: Date.now(), durationMs: 200_000, phase: 'playing', buffering: false, ...change,
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  // Its own list: managers of earlier tests still follow the one store.
  const mine: NativeCommand[] = sent = [];
  usePlayerStore.setState({ playlist: [], currentIndex: null, playbackState: 'stopped', authToken: 'jwt', isInfinityMode: false } as never);
  manager = new NativePlaybackManager({ send: (command) => { mine.push(command); }, listen: (listener) => { say = listener; return () => undefined; } });
  manager.setCallbacks(callbacks);
  jest.advanceTimersByTime(1);
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

const start = async (count = 3) => {
  const playlist = Array.from({ length: count }, (_, i) => track(i + 1));
  usePlayerStore.setState({ playlist, currentIndex: 0 });
  await manager.playUrl('', '', '', '', '', '', '', { playlist, index: 0 });
  return playlist;
};

test('an entry carries the cover but no address, since those hold a token', () => {
  const entry = toNativeEntry(track(1));
  expect(entry).toMatchObject({ entryId: 'e1', id: 't1', title: 'Song 1', artHash: 'ab12' });
  expect(JSON.stringify(entry)).not.toContain('secret');
});

test('plays the whole queue, and later sends only what is new in it', async () => {
  const playlist = await start();
  expect(last('play')).toMatchObject({ seq: 1, order: ['e1', 'e2', 'e3'], index: 0, positionMs: 0 });
  expect(last('play').entries).toHaveLength(3);

  usePlayerStore.setState({ playlist: [playlist[0], track(9), playlist[2]] });
  expect(last('queue')).toMatchObject({ seq: 2, order: ['e1', 'e9', 'e3'] });
  expect(last('queue').entries.map((entry: { entryId: string }) => entry.entryId)).toEqual(['e9']);
});

test('follows the player to the next track, and tells repeat-one from a pause', async () => {
  await start();
  say({ type: 'state', state: state() });
  expect(callbacks.onTrackChange).not.toHaveBeenCalled();
  say({ type: 'state', state: state({ entryId: 'e2', turn: 2, skipped: true }) });
  expect(callbacks.onTrackChange).toHaveBeenLastCalledWith(1, { restarted: false, skipped: true });
  say({ type: 'state', state: state({ entryId: 'e2', turn: 2, phase: 'paused' }) });
  expect(callbacks.onTrackChange).toHaveBeenCalledTimes(1);
  say({ type: 'state', state: state({ entryId: 'e2', turn: 3 }) });
  expect(callbacks.onTrackChange).toHaveBeenLastCalledWith(1, { restarted: true, skipped: false });
});

test('what the player said before the last command is ignored', async () => {
  await start();
  manager.pause();
  say({ type: 'state', state: state({ seq: 1 }) });
  expect(callbacks.onPlayStateChange).not.toHaveBeenCalled();
  say({ type: 'state', state: state({ seq: 2, phase: 'paused' }) });
  expect(callbacks.onPlayStateChange).toHaveBeenLastCalledWith('paused');
});

test('counts the position on between reports, and stops while it buffers', async () => {
  await start();
  say({ type: 'state', state: state({ positionMs: 10_000 }) });
  jest.advanceTimersByTime(2000);
  expect(manager.getCurrentTime()).toBeCloseTo(12, 1);
  say({ type: 'state', state: state({ positionMs: 12_000, buffering: true }) });
  jest.advanceTimersByTime(5000);
  expect(manager.getCurrentTime()).toBeCloseTo(12, 1);
});

test('the end of the queue is told once', async () => {
  await start(1);
  say({ type: 'state', state: state({ phase: 'ended' }) });
  say({ type: 'state', state: state({ phase: 'ended' }) });
  expect(callbacks.onEnded).toHaveBeenCalledTimes(1);
});

test('a page opened while music plays shows that queue and changes nothing', () => {
  const entries = [track(1), track(2)].map(toNativeEntry);
  say({ type: 'welcome', appKeyId: null, order: ['e1', 'e2'], entries, sleepEndsAt: null, state: state({ seq: 7, entryId: 'e2', turn: 4, positionMs: 30_000 }) });
  const store = usePlayerStore.getState();
  expect(store.playlist.map((item) => item.title)).toEqual(['Song 1', 'Song 2']);
  expect(store.currentIndex).toBe(1);
  expect(callbacks.onPlayStateChange).toHaveBeenLastCalledWith('playing');
  expect(sent.some((command) => command.type === 'play' || command.type === 'queue')).toBe(false);
});

test('a play pressed before the welcome wins over it', async () => {
  await start();
  say({ type: 'welcome', appKeyId: null, order: ['e8'], entries: [toNativeEntry(track(8))], sleepEndsAt: null, state: state({ seq: 0, entryId: 'e8' }) });
  expect(usePlayerStore.getState().playlist.map((item) => item.id)).toEqual(['t1', 't2', 't3']);
});

test('Android closed the paused player: Play starts it again where the screen says', async () => {
  await start();
  manager.seek(42);
  say({ type: 'state', state: state({ seq: 2, entryId: null, phase: 'idle' }) });
  expect(getPlaybackTimeSnapshot().currentTime).toBeDefined();
  sent.length = 0;
  await manager.resume();
  expect(last('play')).toMatchObject({ index: 0, order: ['e1', 'e2', 'e3'] });
  expect(last('play').entries).toHaveLength(3);
});
