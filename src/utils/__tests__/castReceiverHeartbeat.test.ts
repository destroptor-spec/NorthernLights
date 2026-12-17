import fs from 'fs';
import path from 'path';
import vm from 'vm';

/**
 * Beoplay speakers stall more the longer one receiver page runs, and recover
 * when it reloads (prod 2026-12). The heartbeat says how loaded the page is:
 * page age, the script heap where Chrome reports it, and the queue length.
 */
function startReceiver(memory: Record<string, number> | null, queueLength: number) {
  const html = fs.readFileSync(path.join(process.cwd(), 'public/receiver.html'), 'utf8');
  const receiverDoc = new DOMParser().parseFromString(html, 'text/html');
  const inlineScript = receiverDoc.body.querySelector('script:not([src])')!;
  const script = inlineScript.textContent ?? '';
  inlineScript.remove();
  document.body.innerHTML = receiverDoc.body.innerHTML;
  const items = Array.from({ length: queueLength }, (_, i) => ({ itemId: i + 1, media: { contentId: `t${i}` } }));
  const queue = {
    getItems: () => items, getCurrentItemIndex: () => 0, getCurrentItem: () => items[0] ?? null,
    insertItems: jest.fn(), removeItems: jest.fn(), updateItems: jest.fn(),
  };
  const player = {
    getQueueManager: () => queue, getMediaInformation: () => null,
    getPlayerState: () => 'PLAYING', getCurrentTimeSec: () => 42, getDurationSec: () => 180,
    setMessageInterceptor: jest.fn(), setMediaElement: jest.fn(), addEventListener: jest.fn(), setPlaybackConfig: jest.fn(),
    play: jest.fn(), pause: jest.fn(), seek: jest.fn(), load: jest.fn(), stop: jest.fn(),
  };
  const context = {
    getPlayerManager: () => player, addEventListener: jest.fn(), getDeviceCapabilities: () => null,
    addCustomMessageListener: jest.fn(), sendCustomMessage: jest.fn(), start: jest.fn(), stop: jest.fn(),
    canDisplayType: () => false,
  };
  const cast = { framework: {
    CastReceiverContext: { getInstance: () => context },
    PlaybackConfig: class {}, CastReceiverOptions: class {},
    system: {
      EventType: { READY: 'READY', ERROR: 'ERROR' }, MessageType: { JSON: 'JSON' },
      DeviceCapabilities: { DISPLAY_SUPPORTED: 'display_supported' },
    },
    events: { EventType: { ERROR: 'ERROR', BUFFERING: 'BUFFERING', SEEKING: 'SEEKING', MEDIA_STATUS: 'MEDIA_STATUS' } },
    messages: { MessageType: { LOAD: 'LOAD' }, StreamType: { BUFFERED: 'BUFFERED' },
      HlsSegmentFormat: { TS: 'TS' }, Command: { ALL_BASIC_MEDIA: 1, QUEUE_NEXT: 2, QUEUE_PREV: 4 } },
  } };
  const fakePerformance: Record<string, unknown> = { now: () => 3725_400 };
  if (memory) fakePerformance.memory = memory;
  const fakeWindow = Object.create(window);
  fakeWindow.performance = fakePerformance;
  const fetch = jest.fn((_url: string, _init: { body: string }) => Promise.resolve({ ok: true }));
  const sandbox = { window: fakeWindow, document, cast, URL, console, performance: fakePerformance, fetch,
    navigator: { userAgent: 'CrKey/1.56' }, setInterval: jest.fn(), setTimeout: jest.fn(), clearTimeout: jest.fn() };
  vm.runInNewContext(script, sandbox);
  if (!context.start.mock.calls.length) throw new Error(document.getElementById('debug-panel')?.textContent || 'Receiver did not start');
  const load = player.setMessageInterceptor.mock.calls.find(([type]) => type === 'LOAD')![1] as (request: unknown) => unknown;
  load({ media: { contentId: 'https://music.example.test/api/stream/track/playlist.m3u8', customData: { token: 'media-token' }, metadata: { title: 'Track' } } });
  const mediaStatus = player.addEventListener.mock.calls.find(([type]) => type === 'MEDIA_STATUS')![1] as (event: unknown) => void;
  mediaStatus({ mediaStatus: { playerState: 'PLAYING' } });
  const heartbeats = fetch.mock.calls
    .filter(([url]) => String(url).startsWith('/api/cast/log'))
    .map(([, init]) => JSON.parse(init.body) as { message: string; detail: string })
    .filter((line) => line.message.endsWith('Receiver heartbeat: media-status'))
    .map((line) => line.detail);
  return heartbeats;
}

const MB = 1048576;

test('the heartbeat carries page age, heap in MB and queue length', () => {
  const heartbeats = startReceiver({ usedJSHeapSize: 20.25 * MB, totalJSHeapSize: 31 * MB, jsHeapSizeLimit: 1024 * MB }, 3);
  expect(heartbeats).toHaveLength(1);
  expect(heartbeats[0]).toMatch(/ overlay=active page=3725 heap=20\.3\/31\.0\/1024\.0MB queue=3$/);
});

test('without performance.memory the heartbeat leaves the heap out', () => {
  const heartbeats = startReceiver(null, 0);
  expect(heartbeats).toHaveLength(1);
  expect(heartbeats[0]).toMatch(/ overlay=active page=3725 queue=0$/);
});
