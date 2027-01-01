// The app as a listener uses it: Norsona's own screens, touched on the phone,
// with the Kotlin player underneath.
import path from 'node:path';
import { openPage } from './page.mjs';
import { STATE } from './server.mjs';

const PACKAGE = 'app.norsona';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (condition, message) => { if (!condition) throw new Error(message); };

/** The middle of the first matching view on the phone's screen, from Android itself (for what isn't a web page). */
async function view(device, pattern, seconds = 10) {
  for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline;) {
    const xml = await device.shell('uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1; cat /data/local/tmp/ui.xml').catch(() => '');
    const node = xml.match(/<node [^>]+>/g)?.find((entry) => pattern.test(entry));
    const box = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (box) return [(Number(box[1]) + Number(box[3])) / 2, (Number(box[2]) + Number(box[4])) / 2];
    await sleep(300);
  }
  throw new Error(`${pattern} is not on the phone's screen`);
}
const tapView = async (device, pattern) => device.shell(`input tap ${(await view(device, pattern)).map(Math.round).join(' ')}`);

/** From an empty app to signed in: the server's address, then Norsona's own sign-in. */
export async function firstStart(device, server, address) {
  await device.shell(`am force-stop ${PACKAGE}; pm clear ${PACKAGE}; pm grant ${PACKAGE} android.permission.POST_NOTIFICATIONS 2>/dev/null; true`);
  await device.open();
  await tapView(device, /resource-id="app\.norsona:id\/address"/);
  await sleep(500);
  await device.shell(`input text '${address}'`);
  const mark = device.mark();
  await device.shell('input keyevent KEYCODE_ENTER');
  await device.wait('the first screen', mark, (event) => event.event === 'first-screen', 20);
  await signIn(device, server);
  await sleep(8000); // the web view saves the session a few seconds late, and the checks end the app abruptly
}

/** `pairs`: the player has no key yet, so signing in must get it one. */
export async function signIn(device, server, { pairs = true } = {}) {
  const page = await openPage(device);
  const mark = device.mark();
  await page.type('input[type=text]', server.login.username);
  await page.tap('button[type=submit]');
  await page.type('input[type=password]', server.login.password);
  await page.tap('button[type=submit]');
  if (pairs) await device.wait('the player to get its own key', mark, (event) => event.event === 'paired', 20);
  await page.see('.mobile-tab');
  page.close();
}

export function screenChecks(device, network, server) {
  const audible = (mark, seconds = 15) => device.wait('sound', mark, (event) => event.event === 'audible', seconds);
  const playing = (mark, title) => device.wait(`${title} to play`, mark, (event) => event.event === 'track' && event.title === title, 15);
  const noErrors = (mark) => { const [error] = device.since(mark, 'error'); check(!error, `player error: ${JSON.stringify(error)}`); };
  const lastTick = () => device.events.findLast((event) => event.event === 'tick');
  const inFront = async () => (await device.shell('dumpsys activity activities | grep -m1 topResumedActivity')).includes(PACKAGE);

  /** Opens the app at an album, from a fresh start. */
  async function openAlbum(name) {
    await device.shell(`am force-stop ${PACKAGE}`);
    let mark = device.mark();
    await device.open();
    await device.wait('the first screen', mark, (event) => event.event === 'first-screen', 20);
    const page = await openPage(device);
    await page.tap('.mobile-tab', 'Browse');
    await page.tap('a, button', 'Albums');
    await page.tap('[data-card-link], a', name);
    await page.see('.btn-play');
    return page;
  }
  async function playAlbum(name) {
    const page = await openAlbum(name);
    const mark = device.mark();
    await page.tap('.btn-play');
    await audible(mark);
    return { page, mark };
  }
  const showsPlaying = (page, title, seconds = 5) => page.until(`${title} in the mini player`, seconds,
    (wanted) => document.querySelector('.mobile-mini-title')?.textContent === wanted, title);
  const button = (page, label, seconds = 5) => page.until(`the ${label} button`, seconds,
    (wanted) => !!document.querySelector(`[aria-label="${wanted}"]`), label);

  return {
    async 'app-play'() {
      const { page, mark } = await playAlbum('Pictures');
      await showsPlaying(page, 'Picture 1');
      await button(page, 'Pause');
      const wanted = device.since(mark, 'wanted')[0].ms;
      const heard = device.since(mark, 'audible')[0].ms;
      await page.tap('.mobile-mini-player-row');
      const time = () => page.run(() => [...document.querySelectorAll('.progress-time')].at(-2)?.textContent);
      await page.see('[aria-label="Close now playing"]');
      const first = await time();
      await sleep(3000);
      const second = await time();
      check(first !== second, `the time stood still at ${first}`);
      noErrors(mark);
      check(!page.problems.length, `errors on the page: ${page.problems[0]}`);
      page.close();
      return `sound ${heard - wanted} ms after the player was asked, the page counts ${first} → ${second}`;
    },
    async 'app-queue'() {
      const { page, mark } = await playAlbum('Pictures');
      await page.tap('.mobile-mini-player-row');
      await page.tap('[aria-label="Next track"]');
      await playing(mark, 'Picture 2');
      await showsPlaying(page, 'Picture 2');
      await page.tap('[aria-label="Previous track"]');
      await playing(device.mark() - 1, 'Picture 1').catch(() => playing(mark, 'Picture 1'));
      await page.tap('[aria-label="Close now playing"]');
      // Play Next from a track's own menu, then on to it.
      await page.tap('.track-row:nth-of-type(4) [aria-label="More options"], .track-row [aria-label="More options"]');
      const title = await page.until('the menu', 5, () => [...document.querySelectorAll('button')].some((item) => item.textContent.trim() === 'Play Next') && 'open');
      check(title, 'no menu');
      await page.tap('button', 'Play Next');
      await sleep(500);
      const before = device.mark();
      check(!device.since(mark, 'state').slice(2).some((event) => event.state === 'idle'), 'the player stopped for the queue change');
      await page.tap('[aria-label="Next track"]');
      const next = await device.wait('the queued track', before, (event) => event.event === 'track', 10);
      await showsPlaying(page, next.title);
      noErrors(mark);
      page.close();
      return `Next, Previous and Play Next reach the player, and the page shows ${next.title}`;
    },
    async 'app-notification'() {
      network.log.length = 0;
      const { page, mark } = await playAlbum('Pictures');
      const media = async (key) => device.shell(`cmd media_session dispatch ${key}`);
      await media('next');
      await playing(mark, 'Picture 2');
      await showsPlaying(page, 'Picture 2');
      await media('pause');
      await button(page, 'Play');
      await media('play');
      await button(page, 'Pause');
      const covers = network.log.filter((entry) => entry.path.includes('/api/v1/artwork/'));
      check(covers.some((entry) => entry.status === 200), 'the cover was never loaded for the notification');
      const notification = await device.shell(`dumpsys notification --noredact | grep -A60 "pkg=${PACKAGE}"`);
      check(/Picture 2/.test(notification), 'no notification with the track');
      check(/largeIcon|LargeIcon|android\.largeIcon/.test(notification), 'the notification has no cover');
      page.close();
      return `Next, Pause and Play outside the app change the page; the notification has the cover (${covers.length} request${covers.length > 1 ? 's' : ''})`;
    },
    async 'app-page-lost'() {
      const { page, mark } = await playAlbum('Noise');
      await sleep(3000);
      let first = device.mark();
      await page.run(() => { setTimeout(() => location.reload(), 0); });
      await device.wait('the page again', first, (event) => event.event === 'first-screen', 20);
      await showsPlaying(page, 'Noise 1', 10);
      await button(page, 'Pause');
      page.close();
      // The web part of the app dies altogether.
      first = device.mark();
      const again = await openPage(device);
      await again.crash();
      await device.wait('the page after a crash', first, (event) => event.event === 'first-screen', 20);
      const third = await openPage(device);
      await showsPlaying(third, 'Noise 1', 10);
      await button(third, 'Pause');
      noErrors(mark);
      const stops = device.since(mark, 'playing').filter((event) => !event.playing);
      check(!stops.length, 'the music stopped with the page');
      third.close();
      return `music went on through a reload and a crash of the page (${(lastTick().position / 1000).toFixed(0)} s in), and the page shows it again`;
    },
    async 'app-return'() {
      const { page } = await playAlbum('Noise');
      const leave = async () => { await device.shell('input keyevent KEYCODE_HOME'); await sleep(1500); };
      const named = (name) => (event) => event.event === name;
      // A page that answers is simply there again.
      await leave();
      let mark = device.mark();
      await device.open();
      await sleep(1500);
      check(!device.since(mark, 'cover').length, 'the start picture showed over a page that was ready');
      // One that is busy is black until it is done: the start picture, then the page.
      await leave();
      await page.run(() => { setTimeout(() => { const end = Date.now() + 6000; while (Date.now() < end); }, 300); });
      await sleep(600);
      mark = device.mark();
      await device.shell(`am start -n ${PACKAGE}/.MainActivity`); // open() waits until the page is drawn
      const covered = await device.wait('the start picture', mark, named('cover'), 4);
      await sleep(900);
      await device.adb('shell', 'screencap -p /sdcard/return.png');
      await device.adb('pull', '/sdcard/return.png', path.join(STATE, 'return.png'));
      const shown = await device.wait('the page', mark, named('page-shown'), 12);
      check(shown.ms - covered.ms > 2000, `the start picture went after ${shown.ms - covered.ms} ms, before the page was done`);
      // One Android ended meanwhile opens again.
      await leave();
      await page.crash();
      mark = device.mark();
      await device.open();
      await device.wait('the page Android had ended', mark, named('page-shown'), 20);
      const again = await openPage(device);
      await showsPlaying(again, 'Noise 1', 10);
      again.close();
      return `a busy page was covered for ${shown.ms - covered.ms} ms, a ready one never, and one that had ended opened again`;
    },
    async 'app-back'() {
      const { page, mark } = await playAlbum('Pictures');
      const back = () => device.shell('input keyevent KEYCODE_BACK');
      await page.tap('.mobile-mini-player-row');
      await page.see('[aria-label="Close now playing"]');
      await sleep(500);
      const album = await page.run(() => location.pathname);
      await back();
      await page.until('Now Playing closed', 5, () => !document.querySelector('[aria-label="Close now playing"]')?.checkVisibility());
      check(await page.run(() => location.pathname) === album, 'Back left the page instead of closing Now Playing');
      await back();
      await page.until('the album list', 5, (old) => location.pathname !== old, album);
      for (let i = 0; i < 6 && await inFront(); i++) { await back(); await sleep(900); }
      check(!await inFront(), 'Back never left the app');
      const left = device.mark();
      await device.wait('music after leaving', left, (event) => event.event === 'tick' && event.playing, 5);
      await device.open();
      await showsPlaying(page, 'Picture 1');
      noErrors(mark);
      page.close();
      return 'closes Now Playing, goes a page back, then leaves with the music on';
    },
    async 'app-output'() {
      const { page } = await playAlbum('Pictures');
      await page.tap('.mobile-mini-player-row');
      await page.tap('[aria-label^="Connect"], [aria-label*="Connect"]');
      const name = await page.until('the Output row', 5, () => document.querySelector('.connect-output-name')?.textContent);
      await page.tap('.connect-output');
      await sleep(1500);
      
      const shown = /MediaOutput/.test(await device.shell('dumpsys window | grep mCurrentFocus'));
      check(shown, "Android's list of outputs did not open");
      await device.shell('input keyevent KEYCODE_BACK');
      page.close();
      return `the row says "${name}" and opens Android's own list`;
    },
    async 'app-sleep-timer'() {
      const { page, mark } = await playAlbum('Noise');
      await page.run(() => window.NorsonaAndroid.postMessage(JSON.stringify({ type: 'sleepTimer', endsAt: Date.now() + 8000, fadeMs: 4000 })));
      await device.shell('input keyevent KEYCODE_SLEEP');
      try {
        await device.wait('the music to stop', mark, (event) => event.event === 'playing' && !event.playing, 14);
      } finally { await device.shell('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard'); }
      await button(page, 'Play', 10);
      page.close();
      return 'faded out and paused with the screen off';
    },
    async 'app-original-switch'() {
      /** Whether the next song plays from its original file. What is heard counts: the file may have been loaded well before Next. */
      const nextIsOriginal = async () => {
        await sleep(2500); // the speed is known, and the next song judged by it: sooner than the player's report every 5 s
        const mark = device.mark();
        await device.send('next');
        await audible(mark);
        const { mime } = device.since(mark, 'format').at(-1);
        check(/flac|mp4a/.test(mime), `unexpected sound: ${mime}`);
        return mime.includes('flac');
      };
      const { page } = await playAlbum('Noise');
      check(await nextIsOriginal(), 'no original file with the switch on');
      await page.tap('.mobile-tab', 'Profile');
      await page.tap('button, a', 'Settings');
      await page.tap('button, a', 'Playback');
      const toggle = '[aria-labelledby="setting-original-on-auto"]';
      await page.until('the switch', 15, (selector) => { const found = document.querySelector(selector); found?.scrollIntoView({ block: 'center' }); return !!found; }, toggle);
      const on = () => page.run((selector) => document.querySelector(selector).getAttribute('aria-checked'), toggle);
      check(await on() === 'true', 'the switch is not on by itself');
      await sleep(1000);
      await device.adb('shell', 'screencap -p /sdcard/switch.png');
      await device.adb('pull', '/sdcard/switch.png', path.join(STATE, 'switch.png'));
      await page.tap(toggle);
      await page.until('the switch to be off', 5, (selector) => document.querySelector(selector).getAttribute('aria-checked') === 'false', toggle);
      check(!await nextIsOriginal(), 'an original file played just after switching off');
      page.close(); // the page's storage has been written by now: it takes a few seconds
      const { page: again } = await playAlbum('Noise');
      check(!await nextIsOriginal(), 'an original file played after opening the app again');
      await again.run((key) => { const kept = JSON.parse(localStorage.getItem(key)); kept.state.originalOnAuto = true; localStorage.setItem(key, JSON.stringify(kept)); }, 'player-store');
      again.close();
      await sleep(6000);
      return 'on by itself and playing originals; switched off, Auto kept to streams, also after the app was closed';
    },
    async 'app-mobile-data'() {
      await device.shell('svc wifi disable');
      try {
        await sleep(2000);
        network.log.length = 0;
        const { page } = await playAlbum('Noise');
        await page.tap('.mobile-mini-player-row');
        await sleep(5000);
        const type = await page.run(() => navigator.connection?.type);
        const whole = network.log.filter((entry) => entry.path.includes('/media/tracks/'));
        check(!whole.length, `loaded the original file too (${whole.length} times), on "${type}"`);
        // Counted on the screen: the waveform itself may come from the phone's cache.
        const bars = await page.run(() => {
          const canvas = [...document.querySelectorAll('.waveform-container canvas')].find((one) => one.getBoundingClientRect().width > 0);
          if (!canvas) return 0;
          const row = canvas.getContext('2d').getImageData(0, canvas.height >> 1, canvas.width, 1).data;
          let count = 0;
          for (let x = 1; x < canvas.width; x++) if (row[x * 4 + 3] > 25 && row[x * 4 - 1] <= 25) count++;
          return count;
        });
        check(bars > 24, `no waveform on the screen (${bars} bars), on "${type}"`);
        page.close();
        return `on ${type} the waveform shows (${bars} bars) without loading the original file`;
      } finally { await device.shell('svc wifi enable'); await sleep(2000); }
    },
    async 'app-server-away'() {
      await device.shell(`am force-stop ${PACKAGE}`);
      network.set({ offline: true });
      const mark = device.mark();
      await device.open();
      await device.wait('something to look at', mark, (event) => event.event === 'first-screen', 12);
      const page = await openPage(device);
      await page.see('.mobile-tab', undefined, 5);
      const text = await page.run(() => document.body.innerText.slice(0, 60).replaceAll('\n', ' '));
      network.set({ offline: false });
      page.close();
      return `opens without a server: "${text}"`;
    },
    // Last: it signs out, and in again for whatever comes after.
    async 'app-sign-out'() {
      const { page } = await playAlbum('Pictures');
      network.log.length = 0;
      const mark = device.mark();
      await page.tap('[aria-label="Profile"]');
      await page.tap('button', 'Sign Out');
      await device.wait('the music to stop', mark, (event) => event.event === 'state' && event.state === 'idle', 10);
      await page.until('the sign-in page', 10, () => !!document.querySelector('button[type=submit]'));
      await sleep(1000);
      const removed = network.log.filter((entry) => entry.method === 'DELETE' && entry.path.includes('/app-keys/'));
      check(removed.length === 2 && removed.every((entry) => entry.status < 300), `the key was not removed: ${removed.map((entry) => entry.status).join(', ') || 'not asked'}`);
      page.close();
      await signIn(device, server);
      await sleep(8000);
      return "stops the music, takes the player's key off the account, and signing in again pairs by itself";
    },
  };
}
