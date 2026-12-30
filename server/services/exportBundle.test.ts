/**
 * @jest-environment node
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { pipeline } from 'stream/promises';
import { BundleError, bundleNameFor, openBundle, readSize, tarHeader, unpackBundle } from './exportBundle';

const NAME = 'norsona-20261210T135618Z-abc1234.dump';
const MANIFEST = NAME.replace('.dump', '.json');
const made: string[] = [];
const tmp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function writeExport(dump: Buffer = Buffer.from('PGDMP' + 'x'.repeat(1000))) {
  const dir = tmp('norsona-bundle-src-');
  fs.writeFileSync(path.join(dir, NAME), dump);
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ name: NAME }));
  return dir;
}

async function download(dir: string) {
  const bundle = openBundle(NAME, dir);
  const file = path.join(tmp('norsona-bundle-dl-'), bundle.name);
  await pipeline(bundle.stream(), fs.createWriteStream(file));
  return { bundle, file };
}

/** A hand-made archive, for the ones Norsona never writes. */
function archive(entries: { name: string; data?: string; type?: string; size?: number }[], end = true) {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? '');
    const header = tarHeader(entry.name, entry.size ?? data.length, new Date(0));
    if (entry.type) {
      header.write(entry.type, 156, 'ascii');
      header.fill(' ', 148, 156);
      let sum = 0;
      for (const byte of header) sum += byte;
      header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
    }
    parts.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  if (end) parts.push(Buffer.alloc(1024));
  const file = path.join(tmp('norsona-bundle-bad-'), 'x.tar');
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}

const refusal = (file: string) => unpackBundle(file, tmp('norsona-bundle-out-')).then(() => null, (e: Error) => e);

describe('export bundle', () => {
  it('downloads the manifest and the dump as one .tar that unpacks to the same bytes', async () => {
    const dump = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
    const src = writeExport(dump);
    const { bundle, file } = await download(src);
    expect(bundle.name).toBe(bundleNameFor(NAME));
    expect(bundle.name.endsWith('.tar')).toBe(true);
    expect(fs.statSync(file).size).toBe(bundle.bytes);
    const out = tmp('norsona-bundle-out-');
    const dumpPath = await unpackBundle(file, out);
    expect(dumpPath).toBe(path.join(out, NAME));
    expect(fs.readFileSync(dumpPath).equals(dump)).toBe(true);
    expect(fs.readFileSync(path.join(out, MANIFEST), 'utf8')).toBe(fs.readFileSync(path.join(src, MANIFEST), 'utf8'));
    expect(fs.statSync(dumpPath).mode & 0o777).toBe(0o600);
  });

  it('is an ordinary tar: the system tar lists the manifest, then the dump', async () => {
    const probe = spawnSync('tar', ['--version']);
    if (probe.status !== 0) return; // no tar on this machine
    const { file } = await download(writeExport());
    const listed = spawnSync('tar', ['-tf', file], { encoding: 'utf8' });
    expect(listed.status).toBe(0);
    expect(listed.stdout.trim().split('\n')).toEqual([MANIFEST, NAME]);
  });

  it('cannot be downloaded without its manifest', () => {
    const dir = writeExport();
    fs.rmSync(path.join(dir, MANIFEST));
    expect(() => openBundle(NAME, dir)).toThrow();
    expect(() => openBundle('../etc/passwd', dir)).toThrow();
  });

  it('writes and reads sizes past 8 GiB', () => {
    expect(readSize(tarHeader(NAME, 9_000_000_123, new Date(0)))).toBe(9_000_000_123);
    expect(readSize(tarHeader(NAME, 8_589_934_591, new Date(0)))).toBe(8_589_934_591);
  });

  it.each([
    ['a third file', [{ name: MANIFEST, data: '{}' }, { name: NAME, data: 'PGDMP' }, { name: 'notes.txt', data: 'hi' }]],
    ['a path outside the folder', [{ name: MANIFEST, data: '{}' }, { name: `../${NAME}`, data: 'PGDMP' }]],
    ['a link', [{ name: MANIFEST, data: '{}' }, { name: NAME, type: '2' }]],
    ['a folder', [{ name: 'norsona-20261210T135618Z-abc1234.dump/', type: '5' }]],
    ['no manifest', [{ name: NAME, data: 'PGDMP' }]],
    ['the manifest of another export', [{ name: 'norsona-20261209T000000Z-abc1234.json', data: '{}' }, { name: NAME, data: 'PGDMP' }]],
    ['the dump twice', [{ name: MANIFEST, data: '{}' }, { name: NAME, data: 'A' }, { name: NAME, data: 'B' }]],
  ])('refuses an archive with %s', async (_what, entries) => {
    expect(await refusal(archive(entries))).toBeInstanceOf(BundleError);
  });

  it('refuses a cut-off or damaged archive', async () => {
    const { file } = await download(writeExport());
    const whole = fs.readFileSync(file);
    fs.writeFileSync(file, whole.subarray(0, whole.length - 2048));
    expect((await refusal(file))?.message).toMatch(/incomplete/);
    const damaged = Buffer.from(whole);
    damaged[0] ^= 1;
    fs.writeFileSync(file, damaged);
    expect((await refusal(file))?.message).toMatch(/damaged/);
  });
});
