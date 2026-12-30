// Runs the checks a machine can make, on a connected device.
//
//   node android/harness/run.mjs [--serial emulator-5554,emulator-5556] [--only outage,loudness]
//
// Needs the debug build (./gradlew :app:assembleDebug) and adb. Starts the test
// server itself and leaves it running. With several devices the checks are
// shared out, except the timed ones, which run alone so nothing slows them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectDevice } from './device.mjs';
import { CONTINUOUS } from './music.mjs';
import { startProxy } from './proxy.mjs';
import { firstStart, screenChecks } from './screens.mjs';
import { STATE, up } from './server.mjs';
import { breaks, level } from './sound.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APK = path.join(HERE, '../app/build/outputs/apk/debug/app-debug.apk');
const PROXY_PORT = Number(process.env.AURORA_ANDROID_PROXY_PORT || 3192);
const option = (name) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : undefined; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const check = (condition, message) => { if (!condition) throw new Error(message); };

const server = await up({ fresh: true });
const album = (name) => server.tracks.filter((track) => track.album === name);

/** The checks for one device behind its own network. */
function checksFor(device, network) {
  /** Starts a queue and returns its place in the log. */
  async function play(tracks, extras = {}) {
    const mark = device.mark();
    const list = tracks.map(({ id, title, artist, album: name, format, lossless, bitrate }) => ({ entryId: id, id, title, artist, album: name, format, lossless, bitrate }));
    await device.send('queue', { tracks: Buffer.from(JSON.stringify(list)).toString('base64'), quality: 'auto', ...extras });
    return mark;
  }
  const audible = (mark, seconds = 15) => device.wait('sound', mark, (event) => event.event === 'audible', seconds);
  const startTime = async (tracks, extras) => {
    const mark = await play(tracks, extras);
    const heard = await audible(mark);
    return heard.ms - device.since(mark, 'command')[0].ms;
  };
  const noErrors = (mark) => {
    const errors = device.since(mark, 'error');
    check(!errors.length, `player error: ${JSON.stringify(errors[0])}`);
  };
  /** Seconds of standstill: the player wanted to play and had nothing. */
  const stalls = (mark) => device.since(mark, 'state').filter((event) => event.state === 'buffering').length - 1;

  async function gapless(name, quality, tolerance) {
    const tracks = album(name);
    const mark = await play(tracks, { quality, record: true });
    await device.wait('end of the album', mark, (event) => event.event === 'state' && event.state === 'ended', CONTINUOUS.seconds * CONTINUOUS.tracks + 20);
    noErrors(mark);
    await device.send('stop');
    await device.wait('recording', mark, (event) => event.event === 'recorded', 10);
    const format = device.since(mark, 'record').at(-1);
    const samples = await device.sound(format);
    fs.writeFileSync(path.join(STATE, `${name} ${quality}.pcm`), samples); // to look at after a failure
    const found = breaks(samples, { rate: format.rate, channels: format.channels, hz: CONTINUOUS.hz, tolerance })
      // The very start and end of the album are not track changes.
      .filter(({ at }) => at > 0.2 && at < samples.length / format.channels / format.rate - 0.2);
    const seconds = samples.length / format.channels / format.rate;
    const summary = `${seconds.toFixed(3)} s of sound, expected ${CONTINUOUS.seconds * CONTINUOUS.tracks}; breaks: ${found.map((b) => `${b.length} ms at ${b.at} s`).join(', ') || 'none'}`;
    check(!found.length, summary);
    return summary;
  }

  /** Runs `work` on the phone's mobile connection. Traffic still goes through the proxy, over adb. */
  async function onMobile(work) {
    await device.shell('svc wifi disable');
    try {
      await sleep(2000);
      check((await device.shell('dumpsys connectivity')).match(/Active default network: (\d+)/), 'no mobile connection');
      return await work();
    } finally {
      await device.shell('svc wifi enable');
    }
  }

  /** As on a phone that has never played over this kind of connection. */
  async function freshStart() {
    let mark = device.mark();
    await device.send('forget-network');
    await device.wait('the command', mark, (event) => event.event === 'command', 5);
    await device.shell('am force-stop app.aurora.player');
    mark = device.mark();
    await device.open();
    await device.wait('the player service', mark, (event) => event.event === 'service', 20);
  }

  return {
    // First, while the server has made no streams yet.
    async 'start-auto-cold'() {
      const times = [];
      for (const track of server.tracks) times.push(await startTime([track]));
      const summary = `median ${median(times)} ms, slowest ${Math.max(...times)} ms, ${times.length} songs never streamed before`;
      check(median(times) <= 500, summary);
      return summary;
    },
    async 'start-direct'() {
      const times = [];
      for (let i = 0; i < 10; i++) times.push(await startTime([album('Noise')[i % 3]], { quality: 'source' }));
      const summary = `median ${median(times)} ms, slowest ${Math.max(...times)} ms, 10 runs`;
      check(median(times) <= 500, summary);
      return summary;
    },
    async 'start-auto'() {
      const times = [];
      for (let i = 0; i < 10; i++) times.push(await startTime([album('Noise')[i % 3]]));
      const summary = `median ${median(times)} ms, slowest ${Math.max(...times)} ms, 10 runs, streams already made`;
      check(median(times) <= 500, summary);
      return summary;
    },
    async qualities() {
      const results = [];
      for (const quality of ['64k', '128k', '160k', '320k']) {
        await device.send('stop');
        await sleep(300); // what the last song was still loading
        network.log.length = 0;
        const mark = await play([album('Noise')[0]], { quality });
        await audible(mark);
        noErrors(mark);
        const used = new Set(network.log.filter((entry) => entry.path.endsWith('.ts')).map((entry) => entry.quality));
        check(used.size === 1 && used.has(quality), `asked for ${quality}, loaded ${[...used].join(', ') || 'nothing'}`);
        results.push(quality);
      }
      return `${results.join(', ')} each loaded only their own stream`;
    },
    async formats() {
      const results = [];
      for (const track of album('Formats')) {
        const mark = await play([track], { quality: 'source' });
        await audible(mark);
        const position = await device.wait('three seconds of music', mark, (event) => event.event === 'tick' && event.position > 3000, 10);
        check(position, 'no progress');
        noErrors(mark);
        const format = device.since(mark, 'format')[0];
        results.push(`${track.title} ${format.mime.replace('audio/', '')} ${format.rate / 1000} kHz`);
      }
      return results.join(', ');
    },
    'gapless-direct-flac': () => gapless('Continuous FLAC', 'source', 0.002),
    'gapless-direct-mp3': () => gapless('Continuous MP3', 'source', 0.01),
    'gapless-hls': () => gapless('Continuous FLAC', '320k', 0.01),
    async loudness() {
      const tracks = album('Loudness');
      const results = [];
      for (const loudness of [false, true]) {
        const mark = await play(tracks, { quality: 'source', record: true, loudness });
        await device.wait('second track', mark, (event) => event.event === 'track' && event.index === 1, 60);
        await sleep(3000);
        await device.send('stop');
        await device.wait('recording', mark, (event) => event.event === 'recorded', 10);
        const format = device.since(mark, 'record').at(-1);
        const samples = await device.sound(format);
        results.push([level(samples, format, 2, 5), level(samples, format, 8.2, 2)]);
      }
      const [off, on] = results.map(([loud, quiet]) => loud - quiet);
      const summary = `loud and quiet track differ by ${off.toFixed(1)} dB without, ${on.toFixed(1)} dB with loudness`;
      check(off > 10 && Math.abs(on) < 1, summary);
      return summary;
    },
    async 'depth-24-bit'() {
      const mark = await play(album('Depth'), { quality: 'source', record: true });
      await device.wait('five seconds of music', mark, (event) => event.event === 'tick' && event.position > 5000, 20);
      await device.send('stop');
      await device.wait('recording', mark, (event) => event.event === 'recorded', 10);
      noErrors(mark);
      const format = device.since(mark, 'record').at(-1);
      const heard = level(await device.sound(format), format, 1, 3);
      const expected = 20 * Math.log10(2 ** -17 / Math.SQRT2);
      const summary = `a tone below 16 bits came out at ${heard.toFixed(1)} dB, expected ${expected.toFixed(1)}, ${format.rate / 1000} kHz`;
      check(Math.abs(heard - expected) < 0.5, summary);
      return summary;
    },
    async 'auto-original'() {
      await freshStart();
      network.set({ kbps: 8000, delayMs: 5 });
      const files = () => network.log.filter((entry) => entry.path.includes('/media/tracks/'));
      const tracks = album('Noise');
      let mark = await play(tracks, { original: true });
      await device.wait('a measured speed', mark, (event) => event.event === 'bandwidth' && event.kbps > 3000, 20);
      await sleep(6000); // it judges the next song again every five seconds
      network.log.length = 0;
      await device.send('next');
      await device.wait('the next song', mark, (event) => event.event === 'track' && event.index === 1, 10);
      await device.wait('music from the original file', mark, (event) => event.event === 'format' && event.mime === 'audio/flac', 10);
      noErrors(mark);
      network.set({ kbps: 4000, delayMs: 5 }); // so that the song isn't all here when Wi-Fi goes
      await device.send('seek', { position: 100_000 });
      await device.wait('20 s of music held', mark, (event) => event.event === 'tick' && event.position > 100_000 && event.buffered > 20_000, 40);
      check(files().length > 0, 'no original file was loaded on Wi-Fi');
      return await onMobile(async () => {
        // Over adb a connection outlives the Wi-Fi it began on. On a real phone it breaks.
        network.set({ offline: true });
        await sleep(200);
        network.set({ offline: false });
        network.log.length = 0;
        const left = await device.wait('a stream instead', mark, (event) => event.event === 'left-original', 60);
        const change = device.events.indexOf(left);
        await device.wait('music on mobile', change, (event) => event.event === 'tick' && event.playing && event.position > left.position + 2000, 20);
        noErrors(mark);
        check(device.since(mark, 'warmed').some((event) => event.ok && event.ms < left.ms - 5000), 'the stream was not asked for when Wi-Fi went');
        check(files().length === 0, `loaded an original over mobile data: ${files()[0]?.path}`);
        const [stopped, started] = [false, true].map((playing) => device.since(change, 'playing').find((event) => event.playing === playing));
        const pause = stopped ? started.ms - stopped.ms : 0;
        const summary = `original on Wi-Fi, ${((left.position - 100_000) / 1000).toFixed(0)} s more from what was held, then a stream after ${pause} ms`;
        check(pause <= 1000, summary);
        return summary;
      });
    },
    async 'original-too-slow'() {
      const mark = await play(album('Noise').slice(0, 2), { original: true, quality: 'auto' });
      await audible(mark);
      await device.wait('a measured speed', mark, (event) => event.event === 'bandwidth' && event.kbps > 5000, 20);
      await sleep(6000);
      network.set({ kbps: 4000, delayMs: 5 }); // so that the song isn't all here when it slows down
      await device.send('next');
      await device.wait('music from the original file', mark, (event) => event.event === 'format' && event.mime === 'audio/flac', 10);
      await device.send('seek', { position: 150_000 });
      await device.wait('25 s of music held', mark, (event) => event.event === 'tick' && event.position > 150_000 && event.buffered > 25_000, 30);
      network.set({ kbps: 200, delayMs: 50 });
      const left = await device.wait('a stream instead', mark, (event) => event.event === 'left-original', 60);
      const change = device.events.indexOf(left);
      await device.wait('music again', change, (event) => event.event === 'tick' && event.playing && event.position > left.position + 3000, 20);
      noErrors(mark);
      const [stopped, started] = [false, true].map((playing) => device.since(change, 'playing').find((event) => event.playing === playing));
      const pause = stopped ? started.ms - stopped.ms : 0;
      const summary = `Wi-Fi fell to 200 kbps: ${((left.position - 150_000) / 1000).toFixed(0)} s later a stream took over after ${pause} ms`;
      check(pause <= 2000, summary);
      return summary;
    },
    async 'auto-slow-seek'() {
      network.set({ kbps: 1500, delayMs: 20 });
      const mark = await play([album('Noise')[0]]);
      await device.wait('a measured speed', mark, (event) => event.event === 'tick' && event.position > 4000, 20);
      network.set({ kbps: 200, delayMs: 50 });
      await device.send('seek', { position: 200_500 }); // the middle of a piece, and the speed is still thought to be high
      const jumped = device.since(mark, 'command').at(-1);
      const heard = await device.wait('music after the jump', mark, (event) => event.event === 'playing' && event.playing && event.position >= 200_000, 20);
      await device.wait('music that goes on', mark, (event) => event.event === 'tick' && event.playing && event.position > 210_000, 25);
      noErrors(mark);
      return `jumped at 200 kbps: music after ${((heard.ms - jumped.ms) / 1000).toFixed(1)} s`;
    },
    'weak-signal': () => onMobile(async () => {
      const mark = await play([album('Noise')[0]]);
      await audible(mark);
      try {
        await device.adb('emu', 'gsm', 'signal-profile', '1');
        await device.wait('the weak signal', mark, (event) => event.event === 'tick' && event.weak, 20);
      } finally {
        await device.adb('emu', 'gsm', 'signal-profile', '4');
      }
      await device.wait('the good signal', device.mark(), (event) => event.event === 'tick' && !event.weak, 20);
      return 'the player noticed the signal fade and come back';
    }),
    async 'auto-good-network'() {
      const mark = await play([album('Noise')[1]]);
      const top = await device.wait('the highest stream', mark, (event) => event.event === 'quality' && event.kbps === 320, 30);
      return `320 kbps from ${(top.position / 1000).toFixed(0)} s into the song`;
    },
    'auto-slow-network': () => onMobile(async () => {
      await freshStart();
      network.set({ kbps: 150, delayMs: 120 });
      const mark = await play([album('Noise')[2]]);
      const heard = await audible(mark, 20);
      const start = heard.ms - device.since(mark, 'command')[0].ms;
      await sleep(45_000);
      noErrors(mark);
      const used = device.since(mark, 'quality').map((event) => event.kbps);
      const summary = `mobile at 150 kbps: sound after ${start} ms, streams ${used.join(' → ')} kbps, ${stalls(mark)} stop(s) in 45 s`;
      check(stalls(mark) === 0 && start <= 1500, summary);
      return summary;
    }),
    async 'auto-recovers'() {
      await freshStart();
      network.set({ kbps: 150, delayMs: 120 });
      const mark = await play([album('Noise')[0]]);
      await audible(mark, 20);
      await sleep(10_000);
      network.set({ kbps: 5000, delayMs: 40 });
      const top = await device.wait('the highest stream after the network improved', mark, (event) => event.event === 'quality' && event.kbps === 320, 110);
      noErrors(mark);
      return `streams ${device.since(mark, 'quality').map((event) => event.kbps).join(' → ')} kbps, best again at ${(top.position / 1000).toFixed(0)} s, ${stalls(mark)} stop(s)`;
    },
    async outage() {
      const mark = await play([album('Noise')[0]]);
      await audible(mark);
      await device.wait('two minutes of buffer', mark, (event) => event.event === 'tick' && event.buffered > 120_000, 30);
      network.set({ offline: true });
      await sleep(30_000);
      noErrors(mark);
      check(stalls(mark) === 0, 'the music stopped during the outage');
      network.set({ offline: false });
      // Beyond the buffer, so it has to load again.
      await device.send('seek', { position: 290_000 });
      const back = device.mark();
      await device.wait('music after the outage', back, (event) => event.event === 'tick' && event.playing && event.position > 291_000, 15);
      noErrors(mark);
      return 'played through 30 s without a network, then loaded again by itself';
    },
    async 'expired-token'() {
      const mark = await play([album('Noise')[1]]);
      await audible(mark);
      network.answer(/\.ts$/, 401, 1);
      await device.send('seek', { position: 280_000 });
      await device.wait('music after a refused token', mark, (event) => event.event === 'tick' && event.playing && event.position > 281_000, 15);
      noErrors(mark);
      return 'fetched a new token and went on';
    },
    async 'dropped-stream'() {
      // What the server answers after 30 idle minutes. The real wait is in the long run.
      const mark = await play([album('Noise')[2]], { quality: '320k' });
      await audible(mark);
      network.answer(/\.ts$/, 404, 1);
      await device.send('seek', { position: 280_000 });
      const back = await device.wait('music after a dropped stream', mark, (event) => event.event === 'tick' && event.playing && event.position > 280_500, 20);
      check(back.position < 283_000, `came back at ${back.position} ms, expected 280000`);
      return `opened the song again at ${(back.position / 1000).toFixed(1)} s, asked for 280 s`;
    },
    async screen_off() {
      const mark = await play(album('Continuous FLAC'), { quality: 'source' });
      await audible(mark);
      await device.shell('input keyevent KEYCODE_SLEEP');
      try {
        await device.shell('dumpsys battery unplug; dumpsys deviceidle force-idle').catch(() => {});
        await device.wait('the third track with the screen off', mark, (event) => event.event === 'track' && event.index === 2, 55);
        noErrors(mark);
      } finally {
        await device.shell('dumpsys deviceidle unforce; dumpsys battery reset; input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard').catch(() => {});
      }
      return 'two track changes with the screen off and Android forced into its idle state';
    },
    ...screenChecks(device, network, server),
  };
}

const TIMED = new Set(['start-auto-cold', 'start-direct', 'start-auto']);
const serials = (option('serial') ?? 'emulator-5554').split(',');
const names = Object.keys(checksFor());
const only = option('only')?.split(',');
const unknown = only?.filter((name) => !names.includes(name));
if (unknown?.length) { console.error(`Unknown: ${unknown.join(', ')}. Known: ${names.join(', ')}`); process.exit(2); }
const wanted = names.filter((name) => !only || only.includes(name));

async function prepare(serial, index) {
  const port = PROXY_PORT + index;
  const network = await startProxy({ port, target: server.url });
  const device = await connectDevice(serial);
  await device.install(APK);
  await device.adb('reverse', `tcp:${port}`, `tcp:${port}`);
  await device.shell('am force-stop app.aurora.player');
  await firstStart(device, server, `http://127.0.0.1:${port}`);
  console.log(`${serial}: ${device.name}, installed and signed in`);
  return { device, network, checks: checksFor(device, network) };
}

const results = [];
async function runCheck({ device, network, checks }, name) {
  network.reset();
  const started = Date.now();
  let result;
  try {
    result = { name, device: device.name, pass: true, detail: await checks[name]() };
  } catch (error) {
    result = { name, device: device.name, pass: false, detail: error.message };
  }
  result.requests = network.log.map((entry) => ({ ...entry, at: entry.at - started }));
  result.seconds = Math.round((Date.now() - started) / 1000);
  results.push(result);
  console.log(`  ${result.pass ? 'ok   ' : 'FAIL '} ${name}: ${result.detail}  [${result.seconds} s]`);
  await device.send('stop').catch(() => {});
}

const phones = await Promise.all(serials.map(prepare));
try {
  for (const name of wanted.filter((item) => TIMED.has(item))) await runCheck(phones[0], name);
  const queue = wanted.filter((item) => !TIMED.has(item));
  await Promise.all(phones.map(async (phone) => { while (queue.length) await runCheck(phone, queue.shift()); }));
} finally {
  fs.writeFileSync(path.join(STATE, 'last-run.json'), JSON.stringify({
    at: new Date().toISOString(), results, events: Object.fromEntries(phones.map(({ device }) => [device.serial, device.events])),
  }, null, 1));
  for (const { device, network } of phones) { device.close(); network.close(); }
}
const failed = results.filter(({ pass }) => !pass);
console.log(`${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
