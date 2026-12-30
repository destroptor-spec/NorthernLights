// The network between the app and the test server. Speed, delay and outages are
// set while it runs, so the same test works in Waydroid, in the emulator and on
// a phone, without root. Every request is logged, without its token.
import http from 'node:http';

const TICK_MS = 20;

export function startProxy({ port, target }) {
  const network = { kbps: Infinity, delayMs: 0, offline: false };
  const log = [];
  const overrides = [];
  const sockets = new Set();
  const waiting = [];

  // One shared link: whatever is downloading at once shares the speed.
  let credit = 0;
  const timer = setInterval(() => {
    if (network.offline) return;
    if (network.kbps === Infinity) { while (waiting.length) waiting.shift()(Infinity); return; }
    credit = Math.min(credit + network.kbps * TICK_MS / 8, Math.max(network.kbps * 125 / 5, 2000));
    while (credit >= 1 && waiting.length) {
      const share = Math.max(1, Math.floor(credit / waiting.length));
      credit -= waiting.shift()(share);
    }
  }, TICK_MS);

  async function send(chunk, response) {
    let offset = 0;
    while (offset < chunk.length && !response.destroyed) {
      const free = network.kbps === Infinity && !network.offline;
      const size = free ? chunk.length - offset : await new Promise((resolve) => waiting.push((share) => {
        const taken = Math.min(share, chunk.length - offset);
        resolve(taken);
        return taken;
      }));
      if (!response.write(chunk.subarray(offset, offset + size))) {
        await new Promise((resolve) => {
          const go = () => { response.off('drain', go); response.off('close', go); resolve(); };
          response.on('drain', go);
          response.on('close', go);
        });
      }
      offset += size;
    }
  }

  const { hostname, port: targetPort, host } = new URL(target);
  const server = http.createServer(async (request, response) => {
    // Only what is asked for comes from the request, never where: this reaches the test server and nothing else.
    const url = new URL(request.url, target);
    const entry = {
      at: Date.now(), method: request.method, path: url.pathname, range: request.headers.range ?? null,
      quality: url.searchParams.get('rendition') ?? url.searchParams.get('quality'), status: 0, bytes: 0, done: false,
    };
    log.push(entry);
    if (network.offline) return request.socket.destroy();
    if (network.delayMs) await new Promise((resolve) => setTimeout(resolve, network.delayMs));

    const override = overrides.findIndex((rule) => rule.left > 0 && rule.match.test(url.pathname));
    if (override >= 0) {
      overrides[override].left--;
      entry.status = overrides[override].status;
      entry.done = true;
      response.writeHead(entry.status).end();
      return;
    }
    const upstream = http.request({ hostname, port: targetPort, path: `${url.pathname}${url.search}`, method: request.method, headers: { ...request.headers, host } }, async (answer) => {
      entry.status = answer.statusCode;
      entry.firstByteMs = Date.now() - entry.at;
      response.writeHead(answer.statusCode, answer.headers);
      try {
        for await (const chunk of answer) { await send(chunk, response); entry.bytes += chunk.length; }
        entry.done = !response.destroyed;
      } catch { /* the app hung up, or the server did */ }
      entry.ms = Date.now() - entry.at;
      response.end();
    });
    upstream.on('error', () => { entry.status = 502; if (!response.headersSent) response.writeHead(502); response.end(); });
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // This machine only: the phone comes in over adb.
    server.listen(port, '127.0.0.1', () => resolve({
      log,
      /** { kbps, delayMs, offline }: only what is given changes. */
      set(change) {
        Object.assign(network, change);
        if (change.offline) for (const socket of sockets) socket.destroy();
      },
      /** The next `times` requests whose path matches get this status instead of the server's answer. */
      answer(match, status, times = 1) { overrides.push({ match, status, left: times }); },
      reset() { Object.assign(network, { kbps: Infinity, delayMs: 0, offline: false }); overrides.length = 0; log.length = 0; },
      close() { clearInterval(timer); for (const socket of sockets) socket.destroy(); server.close(); },
    }));
  });
}
