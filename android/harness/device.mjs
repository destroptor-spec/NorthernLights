// One Android device over adb: the emulator, Waydroid or a phone.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import readline from 'node:readline';

const run = promisify(execFile);
const PACKAGE = 'app.aurora.player';
const quote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;

export async function connectDevice(serial) {
  const adb = async (...args) => (await run('adb', ['-s', serial, ...args], { maxBuffer: 1 << 28, timeout: 60_000 })).stdout;
  const shell = (command) => adb('shell', command);

  // Follow the app's event log for the whole run.
  const events = [];
  const listeners = new Set();
  await adb('logcat', '-c').catch(() => {});
  const logcat = spawn('adb', ['-s', serial, 'logcat', '-v', 'raw', '-s', 'AuroraHarness:I', 'AndroidRuntime:E'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const crash = [];
  readline.createInterface({ input: logcat.stdout }).on('line', (line) => {
    if (!line.startsWith('{')) { if (!line.startsWith('-----')) crash.push(line); return; }
    events.push(JSON.parse(line));
    for (const listener of [...listeners]) listener();
  });

  return {
    serial, events, crash, adb, shell,
    name: `${(await shell('getprop ro.product.model')).trim()}, Android ${(await shell('getprop ro.build.version.release')).trim()}`,

    async install(apk) { await adb('install', '-r', '-g', apk); },
    async open() { await shell(`am start -W -n ${PACKAGE}/.MainActivity`); },

    /** Sends one command to the debug build. Values: strings, whole numbers and booleans. */
    async send(command, extras = {}) {
      const parts = Object.entries(extras).map(([name, value]) => (
        typeof value === 'boolean' ? `--ez ${name} ${value}`
          : typeof value === 'number' ? `--ei ${name} ${Math.round(value)}`
            : `--es ${name} ${quote(value)}`));
      await shell(`am broadcast -n ${PACKAGE}/.HarnessReceiver -a ${PACKAGE}.HARNESS --es do ${command} ${parts.join(' ')}`);
    },

    /** A place in the log. Pass it to `wait` and `since` to look only at what came after. */
    mark: () => events.length,
    since: (mark, name) => events.slice(mark).filter((event) => !name || event.event === name),

    /** The first event after `mark` that `match` accepts. */
    wait(what, mark, match, seconds) {
      return new Promise((resolve, reject) => {
        let next = mark;
        const finish = (settle, value) => { clearTimeout(timer); listeners.delete(look); settle(value); };
        const look = () => {
          for (; next < events.length; next++) if (match(events[next])) return finish(resolve, events[next]);
        };
        const timer = setTimeout(() => finish(reject, new Error(
          `${what}: not seen within ${seconds} s${crash.length ? `; the app crashed: ${crash.slice(0, 4).join(' | ')}` : ''}`)), seconds * 1000);
        listeners.add(look);
        look();
      });
    },

    /** The recorded samples, -1 to 1, whatever format Android was given. `encoding` is Android's: 2 is 16-bit, 4 is float. */
    async sound({ encoding }) {
      const { stdout } = await run('adb', ['-s', serial, 'exec-out', 'cat', `/sdcard/Android/data/${PACKAGE}/files/sound.pcm`],
        { encoding: 'buffer', maxBuffer: 1 << 28, timeout: 60_000 });
      const bytes = new Uint8Array(stdout).buffer; // its own memory, so it starts at a whole sample
      if (encoding === 4) return new Float32Array(bytes, 0, stdout.length >> 2);
      if (encoding === 2) return Float32Array.from(new Int16Array(bytes, 0, stdout.length >> 1), (sample) => sample / 32768);
      throw new Error(`the sound came out in format ${encoding}, which the harness can't read`);
    },

    close() { logcat.kill(); },
  };
}
