// A throwaway Norsona server for the Android tests: its own database container,
// its own account and generated music. It never touches the development
// database, its library or anyone's login.
//
//   node android/harness/server.mjs up      start (kept data is reused)
//   node android/harness/server.mjs down    stop, keep the data
//   node android/harness/server.mjs reset   stop and delete the data
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeMusic } from './music.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
export const STATE = path.resolve(process.env.NORSONA_ANDROID_STATE || path.join(HERE, '.state'));
export const PORT = Number(process.env.NORSONA_ANDROID_PORT || 3191);
const DB_PORT = Number(process.env.NORSONA_ANDROID_DB_PORT || 5544);
const DB_NAME = 'norsona_android_test';
const CONTAINER = 'norsona-android-test-db';
const DB_IMAGE = 'docker.io/pgvector/pgvector:pg16';
const URL_ = `http://127.0.0.1:${PORT}`;
const PID = path.join(STATE, 'server.pid');
const SECRETS = path.join(STATE, 'secrets.json');

const podman = (...args) => execFileSync('podman', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, seconds, check) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch (error) { last = error; }
    await sleep(300);
  }
  throw new Error(`${what}: no answer within ${seconds} s${last ? ` (${last.message})` : ''}`);
}

function secrets() {
  if (!fs.existsSync(SECRETS)) {
    const random = () => crypto.randomBytes(18).toString('base64url');
    fs.writeFileSync(SECRETS, JSON.stringify({ db: random(), username: 'harness', password: random() }), { mode: 0o600 });
  }
  return JSON.parse(fs.readFileSync(SECRETS, 'utf8'));
}

async function request(method, route, body, token) {
  const response = await fetch(`${URL_}${route}`, {
    method,
    headers: { 'content-type': 'application/json', origin: URL_, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${route.split('?')[0]} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return response.json();
}

async function listTracks(token) {
  const albums = (await request('GET', '/api/v1/albums?limit=100', null, token)).data;
  const details = await Promise.all(albums.map((album) => request('GET', `/api/v1/albums/${encodeURIComponent(album.id)}`, null, token)));
  return details.flatMap(({ data }) => data.tracks);
}

/** The server this harness started, or null. Checks the command line, so a reused pid is never taken for it. */
function runningPid() {
  try {
    const pid = Number(fs.readFileSync(PID, 'utf8'));
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('server/index.ts') ? pid : null;
  } catch { return null; }
}

/** `fresh` restarts a running server, so no stream is ready beforehand. */
export async function up({ fresh = false } = {}) {
  if (fresh) await stopServer();
  fs.mkdirSync(STATE, { recursive: true });
  const secret = secrets();
  const music = path.join(STATE, 'music');
  makeMusic(music);

  const exists = podman('ps', '-a', '--filter', `name=^${CONTAINER}$`, '--format', '{{.State}}');
  if (!exists) {
    podman('run', '-d', '--name', CONTAINER, '-p', `127.0.0.1:${DB_PORT}:5432`,
      '-e', 'POSTGRES_USER=norsona', '-e', `POSTGRES_PASSWORD=${secret.db}`, '-e', `POSTGRES_DB=${DB_NAME}`, DB_IMAGE);
  } else if (exists !== 'running') podman('start', CONTAINER);
  await until('test database', 40, () => podman('exec', CONTAINER, 'pg_isready', '-U', 'norsona', '-d', DB_NAME).includes('accepting'));

  if (!runningPid()) {
    const log = fs.openSync(path.join(STATE, 'server.log'), 'a');
    const inState = (name) => { const dir = path.join(STATE, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: REPO, detached: true, stdio: ['ignore', log, log],
      env: {
        ...process.env,
        // An empty file, so nothing from the checkout's own .env gets in.
        DOTENV_CONFIG_PATH: '/dev/null',
        PORT: String(PORT), SERVER_URL: URL_, 
        // The app reaches the server through the harness's proxies.
        ALLOWED_ORIGINS: [URL_, ...[3192, 3193, 3194, 3195].map((port) => `http://127.0.0.1:${port}`)].join(','),
        NORSONA_DB_MANAGED: 'external', DB_HOST: '127.0.0.1', DB_PORT: String(DB_PORT),
        DB_USER: 'norsona', DB_PASSWORD: secret.db, DB_NAME,
        NORSONA_DATA_DIR: inState('data'), NORSONA_CACHE_DIR: inState('cache'), LOG_DIR: inState('logs'),
        NORSONA_UPDATE_CHECK: 'off',
      },
    });
    child.unref();
    fs.writeFileSync(PID, String(child.pid));
  }
  await until('test server', 60, async () => (await fetch(`${URL_}/api/ready`)).ok);

  const status = await request('GET', '/api/setup/status');
  const token = !status.adminCreated
    ? (await request('POST', '/api/setup/complete', { username: secret.username, password: secret.password })).token
    : (await request('POST', '/api/auth/login', { username: secret.username, password: secret.password })).token;

  // By title, so a renamed file counts too. Each file is named after its number and title.
  const expected = fs.readdirSync(music, { recursive: true }).flatMap((name) => /\d\d (.+)\.(flac|mp3|m4a|opus|aiff)$/.exec(name)?.[1] ?? []).sort().join();
  const found = async () => (await listTracks(token)).map((track) => track.title).sort().join();
  if (await found() !== expected) {
    await request('POST', '/api/library/add', { path: music }, token);
    await request('POST', '/api/library/scan', { path: music }, token);
    await until('library scan', 60, async () => (await found()) === expected);
  }
  if (!(await request('GET', '/api/setup/status')).onboardingCompleted) await request('POST', '/api/setup/finalize', {}, token);
  return { url: URL_, token, login: { username: secret.username, password: secret.password }, request: (method, route, body) => request(method, route, body, token), tracks: await listTracks(token) };
}

async function stopServer() {
  const pid = runningPid();
  if (pid) {
    process.kill(pid, 'SIGTERM');
    await until('server stop', 15, () => !runningPid());
  }
  fs.rmSync(PID, { force: true });
}

export async function down() {
  await stopServer();
  if (podman('ps', '--filter', `name=^${CONTAINER}$`, '--format', '{{.Names}}')) podman('stop', '-t', '5', CONTAINER);
}

async function reset() {
  await down();
  if (podman('ps', '-a', '--filter', `name=^${CONTAINER}$`, '--format', '{{.Names}}')) podman('rm', '-v', CONTAINER);
  for (const name of ['data', 'cache', 'logs', 'music', 'secrets.json', 'server.log', 'server.pid']) {
    fs.rmSync(path.join(STATE, name), { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (command === 'up') {
    const { url, tracks } = await up();
    console.log(`Test server ready on ${url} with ${tracks.length} tracks`);
  } else if (command === 'down') await down();
  else if (command === 'reset') await reset();
  else { console.error('usage: server.mjs up|down|reset'); process.exit(2); }
}
