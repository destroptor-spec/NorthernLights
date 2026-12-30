/**
 * @jest-environment node
 *
 * Runs deploy/norsona-update against a stand-in `docker` (compose and engine)
 * that keeps the stack's state in a file: which image runs, the database's
 * schema ledger, the backups. Each failure the upgrade gate names ends in the
 * previous state or in an explicit maintenance state.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT = path.join(__dirname, 'norsona-update');
const OLD = 'ghcr.io/example/norsona:1.0.0';
const NEW = 'ghcr.io/example/norsona:1.1.0';

interface FakeImage {
  known: number;
  version: string;
  /** What /api/ready says once it runs: ready, schema-failed, or down (never answers). */
  ready?: 'ready' | 'schema-failed' | 'down';
  /** The ledger after its migrations ran. */
  migrate?: { version: number; floor: number };
  /** Built before norsona-update: no norsona-info.js. */
  noInfo?: boolean;
}

interface FakeState {
  images: Record<string, FakeImage>;
  app: 'running' | 'stopped';
  appImage: string;
  schema: { version: number; floor: number };
  dataFreeKb: number;
  dbBytes: number;
  failing: string;
  pullFails?: boolean;
  exportFails?: boolean;
  verifyFails?: boolean;
  /** The engine refuses this user (Docker as root, user not in the docker group). */
  denied?: boolean;
  backups: string[];
}

// The stand-in: `docker compose …` and `docker …`, logging every call.
const FAKE = `#!/usr/bin/env node
const fs = require('fs');
const dir = process.env.FAKE_DIR;
const statePath = dir + '/state.json';
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(dir + '/calls.log', args.join(' ') + '\\n');
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const envImage = () => (fs.readFileSync(process.env.NORSONA_BUNDLE + '/.env', 'utf8').match(/^NORSONA_IMAGE=(.*)$/m) || [])[1];
const out = (s) => process.stdout.write(s + '\\n');
const running = () => state.app === 'running';
const img = () => state.images[state.appImage] || {};

if (state.denied && args[0] !== 'compose') {
  console.error('permission denied while trying to connect to the docker API at unix:///var/run/docker.sock');
  process.exit(1);
}
if (args[0] !== 'compose') {
  const [cmd, ...rest] = args;
  if (cmd === 'info') return out(dir);
  if (cmd === 'ps') return out('c0ffee');
  if (cmd === 'pull') { if (state.pullFails) { console.error('manifest unknown'); process.exit(1); } return; }
  if (cmd === 'image' && rest[0] === 'inspect') process.exit(state.images[rest[1]] ? 0 : 1);
  if (cmd === 'run') {
    const image = state.images[rest[rest.length - 2]];
    if (!image || image.noInfo) { console.error('Cannot find module norsona-info.js'); process.exit(1); }
    return out(JSON.stringify({ name: 'Norsona', version: image.version, commit: 'abc1234', schemaKnown: image.known }));
  }
  console.error('fake engine: unexpected ' + args.join(' ')); process.exit(9);
}

const c = args.slice(1);
const sub = c[0];
if (sub === 'version') return out('Docker Compose version v5.8.1');
if (sub === 'exec' && c.includes('db')) {
  if (c.includes('pg_isready')) return;
  const q = c[c.length - 1];
  if (/schema_migrations/.test(q)) return out(state.schema.version + ' ' + state.schema.floor);
  if (/dbExportStatus/.test(q)) return state.failing ? out(state.failing) : undefined;
  if (/pg_database_size/.test(q)) return out(String(state.dbBytes));
  console.error('fake psql: ' + q); process.exit(9);
}
if ((sub === 'exec' || sub === 'run') && c.includes('df')) {
  if (sub === 'exec' && !running()) process.exit(1);
  out('Filesystem 1024-blocks Used Available Capacity Mounted on');
  return out('overlay 100000000 1 ' + state.dataFreeKb + ' 1% /data');
}
if (sub === 'exec' && c.includes('norsona')) {
  if (!running()) { console.error('container is not running'); process.exit(1); }
  const js = c[c.length - 1];
  const ready = img().ready || 'ready';
  if (/api\\/version/.test(js)) return out(String(img().known));
  if (ready === 'down') return out('down');
  return out(ready === 'ready' ? 'ready schema=ok database=ok' : 'not-ready schema=failed database=ok');
}
if (sub === 'stop') { state.app = 'stopped'; return save(); }
if (sub === 'start') { state.app = 'running'; return save(); }
if (sub === 'up') {
  state.app = 'running'; state.appImage = envImage();
  if (img().migrate) state.schema = img().migrate;
  return save();
}
if (sub === 'run' && c.some(a => a.endsWith('db-export.js'))) {
  const verify = c.indexOf('--verify');
  if (verify >= 0) { if (state.verifyFails) { console.error('sha256 mismatch'); process.exit(1); } return out('Verified ' + c[verify + 1]); }
  if (state.exportFails) { console.error('Database export failed: No space left on device'); process.exit(1); }
  const name = 'norsona-20261210T120000Z-abc1234-pre-update.dump';
  state.backups.push(name); save();
  return out('Exported ' + name + ' (12.0 MB, 3.1 s, via host)');
}
if (sub === 'logs') return out('norsona log line');
console.error('fake compose: unexpected ' + c.join(' ')); process.exit(9);
`;

function setup(
  overrides: Partial<FakeState> = {},
  images: Record<string, Partial<FakeImage>> = {},
  extraEnv: Record<string, string | undefined> = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-update-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), FAKE, { mode: 0o755 });
  // The host's own Podman and Compose tools stay out of the guess.
  for (const tool of ['podman', 'podman-compose', 'docker-compose']) {
    fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
  }
  fs.copyFileSync(path.join(__dirname, 'compose.yaml'), path.join(dir, 'compose.yaml'));
  fs.writeFileSync(path.join(dir, '.env'), `NORSONA_URL=http://norsona.test:3001\nMUSIC_DIR=/srv/music\nNORSONA_IMAGE=${OLD}\n`);
  const state: FakeState = {
    images: {
      [OLD]: { known: 1, version: '1.0.0', ready: 'ready', ...images[OLD] },
      [NEW]: { known: 2, version: '1.1.0', ready: 'ready', migrate: { version: 2, floor: 0 }, ...images[NEW] },
    },
    app: 'running', appImage: OLD, schema: { version: 1, floor: 0 },
    dataFreeKb: 50_000_000, dbBytes: 1_500_000_000, failing: '', backups: [],
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));

  const run = (...args: string[]) => {
    const result = spawnSync('sh', [SCRIPT, ...args], {
      encoding: 'utf8',
      input: '',
      env: {
        PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: dir, NORSONA_BUNDLE: dir,
        NORSONA_COMPOSE: 'docker compose', NORSONA_ENGINE: 'docker', NORSONA_UPDATE_POLL: '0',
        ...extraEnv,
      },
    });
    return { status: result.status, out: result.stdout + result.stderr };
  };
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) as FakeState;
  const env = () => fs.readFileSync(path.join(dir, '.env'), 'utf8');
  const calls = () => fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n');
  const log = () => fs.readFileSync(path.join(dir, 'norsona-update.log'), 'utf8');
  return { dir, run, read, env, calls, log };
}

const temps: string[] = [];
function stack(...args: Parameters<typeof setup>) {
  const s = setup(...args);
  temps.push(s.dir);
  return s;
}
afterAll(() => temps.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

const lastResult = (log: string) => log.trim().split('\n').filter(l => / result=/.test(l)).pop() ?? '';

describe('norsona-update', () => {
  it('stops Norsona, backs up and verifies, then switches; the version alone names the image', () => {
    const s = stack();
    const { status, out } = s.run('--yes', 'v1.1.0');
    expect(out).toContain('Updated: Norsona 1.1.0 on ghcr.io/example/norsona:1.1.0 is ready (schema 2)');
    expect(status).toBe(0);
    expect(s.env()).toContain(`NORSONA_IMAGE=${NEW}\n`);
    expect(s.env()).not.toContain(OLD);
    expect(fs.readFileSync(path.join(s.dir, '.env.before-update'), 'utf8')).toContain(`NORSONA_IMAGE=${OLD}`);
    expect(s.read()).toMatchObject({ app: 'running', appImage: NEW, backups: ['norsona-20261210T120000Z-abc1234-pre-update.dump'] });
    const order = s.calls().map(c => c.replace(/ -e .*/, ''));
    const at = (re: RegExp) => order.findIndex(c => re.test(c));
    expect(at(/^pull /)).toBeLessThan(at(/^compose stop norsona/));
    expect(at(/^compose stop norsona/)).toBeLessThan(at(/--label pre-update/));
    expect(at(/--label pre-update/)).toBeLessThan(at(/--verify/));
    expect(at(/--verify/)).toBeLessThan(at(/^compose up -d --no-deps norsona/));
    expect(lastResult(s.log())).toMatch(/result=updated from=\S+1\.0\.0 to=\S+1\.1\.0 backup=norsona-\S+-pre-update\.dump step=done/);
    expect(fs.existsSync(path.join(s.dir, '.norsona-update.lock'))).toBe(false);
  });

  it('--check runs the preflight and changes nothing', () => {
    const s = stack();
    const { status, out } = s.run('--check', '1.1.0');
    expect(status).toBe(0);
    expect(out).toContain('Preflight passed: Norsona 1.1.0 (schema 2; the database is at 1).');
    expect(s.calls().some(c => /^compose stop/.test(c))).toBe(false);
    expect(s.env()).toContain(`NORSONA_IMAGE=${OLD}`);
  });

  it('finds Docker Compose by the stack it runs when NORSONA_COMPOSE is not set', () => {
    const s = stack({}, {}, { NORSONA_COMPOSE: undefined, NORSONA_ENGINE: undefined });
    const { status, out } = s.run('--check', '1.1.0');
    expect(out).toContain('Preflight passed');
    expect(status).toBe(0);
  });

  it('says to use sudo when the engine refuses this user', () => {
    const s = stack({ denied: true }, {}, { NORSONA_COMPOSE: undefined, NORSONA_ENGINE: undefined });
    const { status, out } = s.run('--check', '1.1.0');
    expect(status).toBe(64);
    expect(out).toContain('This user may not use docker (permission denied). Run norsona-update with sudo:');
    expect(out).toContain(`sudo ${SCRIPT} --check 1.1.0`);
    expect(out).not.toContain('No Docker Compose');
  });

  it('a pull failure changes nothing', () => {
    const s = stack({ pullFails: true });
    const { status, out } = s.run('--yes', '1.1.0');
    expect(status).toBe(1);
    expect(out).toContain('Pulling ghcr.io/example/norsona:1.1.0 failed');
    expect(s.read()).toMatchObject({ app: 'running', appImage: OLD });
    expect(s.calls().some(c => /^compose stop/.test(c))).toBe(false);
  });

  it('refuses before stopping anything when the backup would not fit', () => {
    const s = stack({ dataFreeKb: 100_000, dbBytes: 2_000_000_000 });
    const { status, out } = s.run('--yes', '1.1.0');
    expect(status).toBe(1);
    expect(out).toContain('Not enough room for the backup in /data: 97 MB free, 2163 MB needed');
    expect(s.read().app).toBe('running');
    expect(lastResult(s.log())).toContain('result=refused');
  });

  it('refuses while automatic exports fail, unless --force', () => {
    const failing = '2026-12-10T02:00:05.000Z pg_dump exited with code 1';
    expect(stack({ failing }).run('--yes', '1.1.0')).toMatchObject({ status: 1, out: expect.stringContaining(`The last automatic export failed (${failing})`) });
    expect(stack({ failing }).run('--yes', '--force', '1.1.0').status).toBe(0);
  });

  it('a failed backup starts Norsona again as it was', () => {
    const s = stack({ exportFails: true });
    const { status, out } = s.run('--yes', '1.1.0');
    expect(status).toBe(1);
    expect(out).toContain('The backup failed');
    expect(out).toContain(`Norsona is running on ${OLD} again.`);
    expect(s.read()).toMatchObject({ app: 'running', appImage: OLD });
    expect(s.env()).toContain(`NORSONA_IMAGE=${OLD}`);
    expect(s.calls().some(c => /^compose up/.test(c))).toBe(false);
  });

  it('a backup that does not verify counts as failed', () => {
    const s = stack({ verifyFails: true });
    expect(s.run('--yes', '1.1.0').status).toBe(1);
    expect(s.read()).toMatchObject({ app: 'running', appImage: OLD });
  });

  it('a failed migration (the ledger unchanged) goes back to the old image', () => {
    const s = stack({}, { [NEW]: { ready: 'schema-failed', migrate: undefined } });
    const { status, out } = s.run('--yes', '1.1.0');
    expect(out).toContain('The database still works with ghcr.io/example/norsona:1.0.0 (schema floor 0, it knows 1): going back to it.');
    expect(status).toBe(2);
    expect(s.read()).toMatchObject({ app: 'running', appImage: OLD });
    expect(s.env()).toContain(`NORSONA_IMAGE=${OLD}`);
    expect(lastResult(s.log())).toMatch(/result=rolled-back .* step=rollback/);
  });

  it('a new image that never gets ready goes back when the schema allows it', () => {
    const s = stack({}, { [NEW]: { ready: 'down' } });
    const { status, out } = s.run('--yes', '--timeout', '0', '1.1.0');
    expect(out).toContain('not ready within 0 s (down)');
    expect(status).toBe(2);
    expect(s.read().appImage).toBe(OLD);
  });

  it('after a migration that breaks older versions, stops in maintenance with the restore steps', () => {
    const s = stack({}, { [NEW]: { known: 3, ready: 'schema-failed', migrate: { version: 2, floor: 2 } } });
    const { status, out } = s.run('--yes', '1.1.0');
    expect(status).toBe(3);
    expect(out).toContain("A migration of the new image changed the database so that ghcr.io/example/norsona:1.0.0 can't use it (schema floor 2; it knows 1).");
    expect(out).toContain('docker compose run --rm norsona node dist-server/scripts/db-import.js /data/backups/norsona-20261210T120000Z-abc1234-pre-update.dump --keep-secrets');
    expect(s.read().app).toBe('stopped');
    expect(s.env()).toContain(`NORSONA_IMAGE=${OLD}`);
    expect(lastResult(s.log())).toMatch(/result=maintenance .* step=maintenance/);
  });

  it('refuses an image that knows less of the schema than the database needs', () => {
    const s = stack({ schema: { version: 3, floor: 3 } }, { [OLD]: { known: 3 } });
    const { status, out } = s.run('--yes', '1.1.0');
    expect(status).toBe(1);
    expect(out).toContain('knows the schema up to migration 2, but this database needs 3 or later');
  });

  it('refuses without a terminal unless --yes', () => {
    const { status, out } = stack().run('1.1.0');
    expect(status).toBe(1);
    expect(out).toContain('Without a terminal, add --yes to update.');
  });

  it('refuses when the running image predates norsona-update', () => {
    const { status, out } = stack({}, { [OLD]: { noInfo: true } }).run('--yes', '1.1.0');
    expect(status).toBe(1);
    expect(out).toContain('is older than norsona-update');
  });

  it('does nothing for the image it already runs, and refuses while another run holds the lock', () => {
    expect(stack().run('--yes', '1.0.0')).toMatchObject({ status: 0, out: expect.stringContaining('Nothing to do.') });
    const s = stack();
    fs.mkdirSync(path.join(s.dir, '.norsona-update.lock'));
    fs.writeFileSync(path.join(s.dir, '.norsona-update.lock', 'pid'), String(process.pid));
    expect(s.run('--yes', '1.1.0')).toMatchObject({ status: 1, out: expect.stringContaining(`Another norsona-update is running (pid ${process.pid})`) });
  });

  it('ships in the release bundle as an executable', () => {
    expect(fs.statSync(SCRIPT).mode & 0o111).toBe(0o111);
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'image.yml'), 'utf8');
    expect(workflow).toMatch(/tar -czf "norsona-compose-\$VERSION\.tar\.gz" -C deploy [^\n]*\bnorsona-update\b/);
  });

  it('refuses when Norsona is not ready now, unless --force', () => {
    const s = stack({}, { [OLD]: { ready: 'down' } });
    expect(s.run('--yes', '1.1.0')).toMatchObject({ status: 1, out: expect.stringContaining("Norsona isn't ready now (down)") });
  });
});
