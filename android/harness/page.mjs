// The web screens inside the app: read through the WebView's own developer
// tools (debug builds only), touched as a finger would, through Android.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openPage(device) {
  const pid = (await device.shell('pidof app.aurora.player')).trim();
  const port = (await device.adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`)).trim();
  let target;
  for (let attempt = 0; attempt < 40 && !target; attempt++) {
    const targets = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json()).catch(() => []);
    target = targets.find(({ type, url }) => type === 'page' && url.startsWith('http'));
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('no web screen in the app');

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('the web screen refused the connection')); });
  const waiting = new Map();
  const problems = [];
  let last = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const answer = waiting.get(message.id);
    waiting.delete(message.id);
    if (typeof answer === 'function') answer(message);
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the web screen did not answer ${method}`)), 15_000);
    waiting.set(++last, (message) => { clearTimeout(timer); if (message.error) reject(new Error(message.error.message)); else resolve(message.result); });
    socket.send(JSON.stringify({ id: last, method, params }));
  });
  await call('Runtime.enable');

  /** Runs `work` in the page with `args` and returns its answer. */
  async function run(work, ...args) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', {
      expression: `(${work})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async function until(what, seconds, work, ...args) {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
      const value = await run(work, ...args);
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`${what}: not on screen within ${seconds} s (at ${await run(() => location.pathname)})`);
      await sleep(50);
    }
  }

  /** Where the topmost visible match is, in the phone's pixels. `text` narrows it down. */
  const place = (selector, text) => {
    for (const element of document.querySelectorAll(selector)) {
      if (text && !element.textContent.includes(text) && !element.getAttribute('aria-label')?.includes(text)) continue;
      const box = element.getBoundingClientRect();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const hit = document.elementFromPoint(x, y);
      if (box.width && hit && (element.contains(hit) || hit.contains(element))) return [x * devicePixelRatio, y * devicePixelRatio];
    }
    return null;
  };

  return {
    run, until, problems,
    async tap(selector, text) {
      await until(text ?? selector, 15, place, selector, text);
      await sleep(350); // what slides in has stopped moving
      const [x, y] = await until(text ?? selector, 5, place, selector, text);
      await device.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
    },
    see: (selector, text, seconds = 15) => until(text ?? selector, seconds, place, selector, text),
    async type(selector, value) {
      await this.tap(selector);
      await until(`focus on ${selector}`, 5, (wanted) => document.activeElement?.matches(wanted), selector);
      await call('Input.insertText', { text: value });
    },
    /** Ends the web part of the app, as Android does when memory runs out. */
    crash: () => { socket.send(JSON.stringify({ id: ++last, method: 'Page.crash' })); return sleep(500).then(() => socket.close()); },
    close: () => socket.close(),
  };
}
