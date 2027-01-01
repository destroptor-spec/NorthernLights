import type { NativeCommand, NativeEvent } from '../nativeBridge';
import type { TrackInfo } from '../fileSystem';

const sent: NativeCommand[] = [];
const listeners = new Set<(event: NativeEvent) => void>();
jest.mock('../nativeBridge', () => ({
  nativeBridge: {
    send: (msg: NativeCommand) => sent.push(msg),
    listen: (listener: (event: NativeEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
}));
jest.mock('../../api/norsonaApi', () => ({
  ...jest.requireActual('../../api/norsonaApi'), norsonaApiRequest: jest.fn().mockResolvedValue({}),
}));
jest.useFakeTimers();
const { usePlayerStore } = require('../../store') as typeof import('../../store');
const { castManager } = require('../CastManager') as typeof import('../CastManager');
const { playbackManager } = require('../PlaybackManager') as typeof import('../PlaybackManager');
const { setPlaybackTimeState } = require('../../store/playbackTime') as typeof import('../../store/playbackTime');
const emit = (event: NativeEvent) => listeners.forEach(listener => listener(event));
const route = (state: Extract<NativeEvent, { type: 'castState' }>['state'], canFollow = false) =>
  emit({ type: 'castState', state, name: 'Living room', sessionId: state === 'NOT_CONNECTED' ? '' : 'sid', canFollow, following: false });
const playlist = ['one', 'two'].map(queueEntryId => ({
  id: 'song', title: 'Same song', artist: 'Artist', duration: 180, path: 'api-v1:song', queueEntryId,
  url: 'https://server/api/stream/song/playlist.m3u8?token=secret', artUrl: 'https://server/api/v1/artwork/abcd?sig=secret',
})) as TrackInfo[];
const join = () => emit({ type: 'castJoin', name: 'Living room', sessionId: 'sid', owner: 'other' });

beforeEach(() => {
  jest.advanceTimersByTime(1);
  route('NOT_CONNECTED');
  castManager.setCastingElsewhereCheck(null);
  usePlayerStore.setState({ authToken: 'secret', isInfinityMode: false, playlist, currentIndex: 1, playbackState: 'paused', sessionFollow: null });
  setPlaybackTimeState({ currentTime: 42, duration: 180 });
  sent.length = 0;
});
afterAll(() => { jest.clearAllTimers(); jest.useRealTimers(); });

test('Connect delegates selection, transfers the paused occurrence, and only explicit Stop requests local continuation', async () => {
  expect(castManager.openCastPicker('connect-menu')).toBe('opened');
  expect(sent).toEqual([{ type: 'chooseCast' }]);
  route('CONNECTING');
  join();
  expect(sent.at(-1)).toMatchObject({ type: 'castStart', index: 1, playing: false, positionMs: 42000,
    entries: [{ entryId: 'one' }, { entryId: 'two' }] });
  expect(JSON.stringify(sent)).not.toContain('secret');
  route('CONNECTED');
  expect(usePlayerStore.getState().castConnected).toBe(true);
  expect(castManager.getCastDeviceName()).toBe('Living room');
  expect(castManager.getCastSessionId()).toBe('sid');
  await castManager.disconnect();
  expect(sent.at(-1)).toEqual({ type: 'castEnd', sessionId: 'sid', resume: true, stopReceiver: true });
});

test('the app lists its devices, by name, and a choice names one of them', () => {
  expect(castManager.getCastDevices()).toBeNull();
  emit({ type: 'castDevices', devices: [{ id: 'b', name: 'Stue', kind: 'tv' }, { id: 'a', name: 'Bad', kind: 'speaker' }] });
  expect(castManager.getCastDevices()!.map(device => device.name)).toEqual(['Bad', 'Stue']);
  expect(castManager.castTo('b')).toBe(true);
  expect(sent).toEqual([{ type: 'castTo', id: 'b' }]);
  route('CONNECTING');
  expect(castManager.castTo('a')).toBe(false);
});

test('joining another of my outputs leaves the receiver and its queue alone', () => {
  castManager.setCastingElsewhereCheck(() => true);
  route('CONNECTING');
  join();
  expect(sent).toEqual([{ type: 'castEnd', sessionId: 'sid', resume: false, stopReceiver: false }]);
});

test('a session handover sends only grant identity, waits for acknowledgement, and ignores stale relays', async () => {
  route('CONNECTED', true);
  const grant = { sessionId: 'music', outputId: 'receiver:sid', generation: 3, expiresAt: '', token: 'secret', mediaToken: 'secret' };
  expect(await castManager.handOverSessionToReceiver({ ...grant, outputId: 'receiver:other' }, 'claim')).toBe(false);
  const answer = castManager.handOverSessionToReceiver(grant, 'claim');
  const message = sent.at(-1);
  if (message?.type !== 'castFollow') throw Error('missing handover');
  expect(message).toEqual({ type: 'castFollow', sessionId: 'music', outputId: 'receiver:sid', generation: 3, requestId: expect.any(Number) });
  emit({ type: 'castFollowAck', requestId: message.requestId, ok: true });
  expect(await answer).toBe(true);
  const status = { type: 'aurora.status', ts: 12, contentId: 'url?token=secret', queueEntryId: 'two', token: 'secret' };
  castManager.receiveRelayedStatus('stale', status);
  expect(sent).toHaveLength(1);
  castManager.receiveRelayedStatus('sid', status);
  expect(sent.at(-1)).toMatchObject({ type: 'castStatus', status: { queueEntryId: 'two' } });
  expect(JSON.stringify(sent)).not.toContain('secret');
});

test('native Cast receives one play command and a queue edit, without the web sender or a volume change', async () => {
  route('CONNECTED');
  const webLoad = jest.spyOn(castManager, 'ensureQueuePlayback');
  await usePlayerStore.getState().playAtIndex(0);
  expect(sent.filter(m => m.type === 'play')).toHaveLength(1);
  expect(sent.some(m => m.type === 'volume')).toBe(false);
  usePlayerStore.getState().restoreQueueSnapshot([...playlist].reverse(), 1);
  expect(sent.filter(m => m.type === 'queue')).toEqual([expect.objectContaining({ order: ['two', 'one'] })]);
  expect(webLoad).not.toHaveBeenCalled();
  playbackManager.seek(12.5);
  expect(sent.at(-1)).toMatchObject({ type: 'seek', positionMs: 12500 });
  expect(castManager.stopCastingBecauseReplaced('new owner')).toBe(true);
  expect(sent.at(-1)).toEqual({ type: 'castEnd', sessionId: 'sid', resume: false, stopReceiver: true });
});

test('restoration uses the receiver occurrence and refuses unknown entries, other owners and active local audio', () => {
  const { getNorsonaClientId } = jest.requireActual('../../api/norsonaApi');
  const restore = { type: 'castJoin', name: 'Living room', sessionId: 'sid', owner: getNorsonaClientId(), restoreEntry: 'one' } as const;
  route('CONNECTING');
  emit({ ...restore, sessionId: 'old' });
  expect(sent).toHaveLength(0);
  emit(restore);
  expect(sent.pop()).toMatchObject({ type: 'castStart', index: 0, sessionId: 'sid' });
  emit({ ...restore, restoreEntry: 'missing' });
  emit({ ...restore, owner: 'other' });
  usePlayerStore.setState({ playbackState: 'playing' });
  emit(restore);
  expect(sent).toEqual(Array(3).fill({ type: 'castEnd', sessionId: 'sid', resume: false, stopReceiver: false }));
});

test('a late follow acknowledgement cannot claim a different session', async () => {
  route('CONNECTED', true);
  const grant = { sessionId: 'music', outputId: 'receiver:sid', generation: 1, expiresAt: '', token: 'secret' };
  const handover = castManager.handOverSessionToReceiver(grant, 'claim');
  const message = sent.at(-1);
  if (message?.type !== 'castFollow') throw Error('missing handover');
  route('NOT_CONNECTED');
  emit({ type: 'castFollowAck', requestId: message.requestId, ok: true });
  expect(await handover).toBe(false);
  expect(castManager.receiverFollowsSession()).toBe(false);
});

test('a followed queue can be replaced while the receiver is still changing tracks', () => {
  route('CONNECTED', true);
  emit({ type: 'castState', state: 'CONNECTED', sessionId: 'sid', name: 'Living room', canFollow: true, following: true });
  const next = playlist.map(track => ({ ...track, queueEntryId: 'new-' + track.queueEntryId }));
  usePlayerStore.setState({ playlist: next, currentIndex: 0 });
  const queue = sent.at(-1);
  if (queue?.type !== 'queue') throw Error('missing queue');
  expect(queue.order).toEqual(['new-one', 'new-two']);
  const state = { seq: queue.seq, turn: 8, skipped: false, at: Date.now(), positionMs: 2000, durationMs: 180000, buffering: false, phase: 'playing' } as const;
  emit({ type: 'state', state: { ...state, entryId: 'two' } });
  emit({ type: 'state', state: { ...state, entryId: 'new-two', turn: 9 } });
  expect(usePlayerStore.getState().currentIndex).toBe(1);
  expect(playbackManager.getCurrentTime()).toBe(2);
  expect(sent.some(m => m.type === 'play')).toBe(false);
});

test('after a followed queue ends the next play can load media again', () => {
  route('CONNECTED', true);
  castManager.setReceiverFollowsSession(true);
  expect(castManager.receiverFollowsSession()).toBe(true);
  emit({ type: 'castState', state: 'CONNECTED', sessionId: 'sid', name: 'Living room', canFollow: true, following: true, mediaEnded: true });
  expect(castManager.receiverFollowsSession()).toBe(false);
});
