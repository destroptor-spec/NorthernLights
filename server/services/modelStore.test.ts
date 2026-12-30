/**
 * @jest-environment node
 */
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import { createModelStore, loadManifest, ModelDownloadError, type ManifestFile } from './modelStore';

const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const A = crypto.randomBytes(40_000);
const B = crypto.randomBytes(25_000);

type Route = (req: http.IncomingMessage, res: http.ServerResponse) => void;

let server: http.Server;
let base: string;
let routes: Record<string, Route>;
let requests: string[];
let dir: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(req.url!);
    const route = Object.hasOwn(routes, req.url!) ? routes[req.url!] : undefined;
    if (route) route(req, res);
    else { res.statusCode = 404; res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
  requests = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-models-'));
  routes = {
    '/a.pb': (_req, res) => res.end(A),
    '/b.pb': (_req, res) => res.end(B),
  };
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function files(): ManifestFile[] {
  return [
    { name: 'A', filename: 'a.pb', url: `${base}/a.pb`, size: A.length, sha256: sha(A) },
    { name: 'B', filename: 'b.pb', url: `${base}/b.pb`, size: B.length, sha256: sha(B) },
  ];
}

function store(extra: Partial<Parameters<typeof createModelStore>[0]> = {}) {
  return createModelStore({ dir, files: files(), log: () => {}, ...extra });
}

const states = async (s: ReturnType<typeof store>) =>
  Object.fromEntries((await s.status()).map(f => [f.filename, f.state]));

describe('model store', () => {
  it('downloads missing files, checks them, and marks them ready', async () => {
    const s = store();
    expect(await states(s)).toEqual({ 'a.pb': 'missing', 'b.pb': 'missing' });
    expect(await s.ready()).toBe(false);

    await s.download();

    expect(fs.readFileSync(path.join(dir, 'a.pb')).equals(A)).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'b.pb')).equals(B)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'a.pb.part'))).toBe(false);
    expect(await states(s)).toEqual({ 'a.pb': 'ready', 'b.pb': 'ready' });
    expect(await s.ready()).toBe(true);
    const status = await s.status();
    expect(status[0]).toMatchObject({ size: A.length, expectedSize: A.length, cached: true, downloading: false });
  });

  it('makes no network call on the next start once the files are verified', async () => {
    await store().download();
    const offline = jest.fn(async () => { throw new Error('no network'); }) as unknown as typeof fetch;
    const restarted = store({ fetch: offline });

    await restarted.download();
    expect(await restarted.ready()).toBe(true);
    expect(offline).not.toHaveBeenCalled();
  });

  it('replaces a corrupt file', async () => {
    fs.writeFileSync(path.join(dir, 'a.pb'), crypto.randomBytes(A.length));
    fs.writeFileSync(path.join(dir, 'b.pb'), B);
    const s = store();
    const before = await s.status();
    expect(before[0]).toMatchObject({ state: 'failed', error: expect.stringMatching(/doesn't match/) });
    expect(before[1].state).toBe('ready');

    await s.download();

    expect(fs.readFileSync(path.join(dir, 'a.pb')).equals(A)).toBe(true);
    expect(requests).toEqual(['/a.pb']);
  });

  it('notices a file changed after it was verified', async () => {
    const s = store();
    await s.download();
    const file = path.join(dir, 'a.pb');
    fs.writeFileSync(file, crypto.randomBytes(A.length));
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);

    expect((await store().status())[0].state).toBe('failed');
  });

  it('rejects a truncated download and keeps nothing of it', async () => {
    routes['/a.pb'] = (_req, res) => res.end(A.subarray(0, 1000));
    const s = store();

    await expect(s.download()).rejects.toThrow(ModelDownloadError);

    expect(fs.existsSync(path.join(dir, 'a.pb'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'a.pb.part'))).toBe(false);
    const [a, b] = await s.status();
    expect(a).toMatchObject({ state: 'failed', error: 'The download ended early: 1000 of 40000 bytes' });
    expect(b.state).toBe('ready');
  });

  it('rejects a connection cut halfway', async () => {
    routes['/a.pb'] = (_req, res) => {
      res.writeHead(200, { 'Content-Length': A.length });
      res.write(A.subarray(0, 1000), () => res.destroy());
    };
    await expect(store().download()).rejects.toThrow(ModelDownloadError);
    expect(fs.existsSync(path.join(dir, 'a.pb'))).toBe(false);
  });

  it('keeps the file it has when the download does not match', async () => {
    const corrupt = crypto.randomBytes(A.length);
    fs.writeFileSync(path.join(dir, 'a.pb'), corrupt);
    routes['/a.pb'] = (_req, res) => res.end(crypto.randomBytes(A.length));
    const s = store();

    await expect(s.download()).rejects.toThrow("a.pb: The download doesn't match the expected sha256");

    expect(fs.readFileSync(path.join(dir, 'a.pb')).equals(corrupt)).toBe(true);
    expect((await s.status())[0].error).toBe("The download doesn't match the expected sha256");
  });

  it('stops a download larger than expected', async () => {
    routes['/a.pb'] = (_req, res) => res.end(Buffer.concat([A, A]));
    await expect(store().download()).rejects.toThrow(`Larger than the expected ${A.length} bytes`);
  });

  it('follows every kind of redirect', async () => {
    routes['/a.pb'] = (_req, res) => { res.writeHead(307, { Location: '/moved/a.pb' }); res.end(); };
    routes['/moved/a.pb'] = (_req, res) => { res.writeHead(308, { Location: `${base}/final/a.pb` }); res.end(); };
    routes['/final/a.pb'] = (_req, res) => { res.writeHead(303, { Location: '/a2.pb' }); res.end(); };
    routes['/a2.pb'] = (_req, res) => res.end(A);
    await store().download();
    expect(fs.readFileSync(path.join(dir, 'a.pb')).equals(A)).toBe(true);
  });

  it('gives up on a download that stalls', async () => {
    routes['/a.pb'] = (_req, res) => { res.writeHead(200); res.write(A.subarray(0, 10)); };
    const s = store({ idleTimeoutMs: 200 });
    await expect(s.download()).rejects.toThrow('a.pb: No data for 0.2 s');
    expect(fs.existsSync(path.join(dir, 'a.pb.part'))).toBe(false);
  });

  it('reports a failed download without network', async () => {
    const offline = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const s = store({ fetch: offline });
    await expect(s.download()).rejects.toThrow('a.pb: fetch failed; b.pb: fetch failed');
    expect(await states(s)).toEqual({ 'a.pb': 'failed', 'b.pb': 'failed' });
    expect(await s.ready()).toBe(false);
  });

  it('reports an HTTP error', async () => {
    routes['/b.pb'] = (_req, res) => { res.statusCode = 503; res.end(); };
    await expect(store().download()).rejects.toThrow('b.pb: HTTP 503');
  });

  it('shares one run between callers, and says it is downloading', async () => {
    let release!: () => void;
    routes['/a.pb'] = (_req, res) => { release = () => res.end(A); };
    const s = store();
    const first = s.download();
    const second = s.download();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(s.isDownloading()).toBe(true);
    expect((await s.status())[0].state).toBe('downloading');
    release();
    await Promise.all([first, second]);
    expect(requests.filter(r => r === '/a.pb')).toHaveLength(1);
    expect(s.isDownloading()).toBe(false);
  });

  it('ignores files the manifest does not name', async () => {
    fs.writeFileSync(path.join(dir, 'msd-musicnn-1.pb'), 'old');
    fs.mkdirSync(path.join(dir, 'effnet'));
    await store().download();
    expect((await store().status()).map(f => f.filename)).toEqual(['a.pb', 'b.pb']);
    expect(fs.existsSync(path.join(dir, 'msd-musicnn-1.pb'))).toBe(true);
  });

  it('rechecks every file when asked, ignoring what it remembered', async () => {
    await store().download();
    // Same size and mtime, other bytes: only a fresh hash can tell.
    const file = path.join(dir, 'b.pb');
    const { mtimeMs, atimeMs } = fs.statSync(file);
    fs.writeFileSync(file, crypto.randomBytes(B.length));
    fs.utimesSync(file, atimeMs / 1000, mtimeMs / 1000);
    const s = store();
    expect(await s.ready()).toBe(true);

    await s.download({ recheck: true });

    expect(fs.readFileSync(file).equals(B)).toBe(true);
    expect(requests.filter(r => r === '/b.pb')).toHaveLength(2);
  });

  it('works when the folder is read-only for its memory file', async () => {
    await store().download();
    fs.rmSync(path.join(dir, '.verified.json'));
    fs.mkdirSync(path.join(dir, '.verified.json'));
    const s = store();
    expect(await s.ready()).toBe(true);
  });
});

describe('the shipped manifest', () => {
  const manifestPath = path.resolve(__dirname, '..', 'data', 'models.manifest.json');
  const manifest = loadManifest(manifestPath);

  it('pins every model the extractor loads, by size and sha256', () => {
    const extractor = fs.readFileSync(path.resolve(__dirname, '..', 'workers', 'extractor.py'), 'utf8');
    const loaded = new Set([...extractor.matchAll(/"([\w-]+\.pb)"/g)].map(m => m[1]));
    expect(new Set(manifest.files.map(f => f.filename))).toEqual(loaded);
    expect(manifest.files).toHaveLength(11);
  });

  it('refuses a manifest without a hash or https', () => {
    const tmp = path.join(os.tmpdir(), `manifest-${process.pid}.json`);
    const file = { ...manifest.files[0] };
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, files: [{ ...file, sha256: '' }] }));
      expect(() => loadManifest(tmp)).toThrow('needs a sha256');
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, files: [{ ...file, url: 'http://example.org/x.pb' }] }));
      expect(() => loadManifest(tmp)).toThrow('needs an https URL');
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, files: [{ ...file, filename: '../x.pb' }] }));
      expect(() => loadManifest(tmp)).toThrow('bad filename');
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
});
