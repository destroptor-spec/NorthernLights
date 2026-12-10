import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { isExportName, resolveExportFile } from './databaseExport.service';

/**
 * A downloaded export is one file (M3-4): an uncompressed ustar archive with
 * the manifest (`<name>.json`) first and then the dump (`<name>.dump`). The
 * import needs both, and the restore drill found that a download of the
 * `.dump` alone could not be restored. No gzip: the dump is compressed
 * already. Any `tar` lists or unpacks it; the import unpacks only those two
 * files and then checks the dump against the manifest as before.
 */

const BLOCK = 512;
const padding = (bytes: number) => (BLOCK - (bytes % BLOCK)) % BLOCK;
/** The largest size 11 octal digits hold (8 GiB); larger files use GNU's base-256 size. */
const MAX_OCTAL_SIZE = 0o77777777777;

export class BundleError extends Error {}

export const bundleNameFor = (dumpName: string) => dumpName.replace(/\.dump$/, '.tar');
export const isBundlePath = (file: string) => file.endsWith('.tar');
const manifestNameFor = (dumpName: string) => dumpName.replace(/\.dump$/, '.json');

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

function writeSize(header: Buffer, size: number): void {
  if (size <= MAX_OCTAL_SIZE) {
    header.write(octal(size, 12), 124, 'ascii');
    return;
  }
  let rest = size;
  for (let i = 135; i > 124; i--) {
    header[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  header[124] = 0x80;
}

export function readSize(header: Buffer): number {
  if (header[124] & 0x80) {
    let size = header[124] & 0x7f;
    for (let i = 125; i < 136; i++) size = size * 256 + header[i];
    return size;
  }
  const text = header.toString('ascii', 124, 136).replace(/\0[\s\S]*$/, '').trim();
  if (!/^[0-7]+$/.test(text)) throw new BundleError('The archive is damaged (a file size is unreadable).');
  return Number.parseInt(text, 8);
}

const checksumOf = (header: Buffer) => {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum;
};

export function tarHeader(name: string, size: number, mtime: Date): Buffer {
  const header = Buffer.alloc(BLOCK, 0);
  header.write(name, 0, 100, 'utf8');
  header.write(octal(0o600, 8), 100, 'ascii');
  header.write(octal(0, 8), 108, 'ascii');
  header.write(octal(0, 8), 116, 'ascii');
  writeSize(header, size);
  header.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 'ascii');
  header.write('0', 156, 'ascii');
  header.write('ustar\0' + '00', 257, 'ascii');
  header.write(checksumOf(header).toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return header;
}

export interface Bundle {
  /** The file name the download gets. */
  name: string;
  bytes: number;
  stream(): Readable;
}

/** The archive for export `dumpName` in `dir`; throws when the dump or its manifest is missing. */
export function openBundle(dumpName: string, dir?: string): Bundle {
  const dumpPath = resolveExportFile(dumpName, dir);
  const manifestPath = dumpPath.replace(/\.dump$/, '.json');
  const manifest = fs.readFileSync(manifestPath);
  const dump = fs.statSync(dumpPath);
  const manifestName = manifestNameFor(dumpName);
  const bytes = BLOCK + manifest.length + padding(manifest.length) + BLOCK + dump.size + padding(dump.size) + 2 * BLOCK;
  return {
    name: bundleNameFor(dumpName),
    bytes,
    stream: () => Readable.from((async function* () {
      yield tarHeader(manifestName, manifest.length, dump.mtime);
      yield manifest;
      yield Buffer.alloc(padding(manifest.length));
      yield tarHeader(dumpName, dump.size, dump.mtime);
      let sent = 0;
      if (dump.size > 0) {
        for await (const chunk of fs.createReadStream(dumpPath, { end: dump.size - 1 })) {
          sent += (chunk as Buffer).length;
          yield chunk as Buffer;
        }
      }
      if (sent !== dump.size) throw new Error(`The export changed while it was being sent (${sent} of ${dump.size} bytes).`);
      yield Buffer.alloc(padding(dump.size) + 2 * BLOCK);
    })()),
  };
}

/**
 * Unpack a downloaded export into `destDir` (a new, private folder) and return
 * the dump's path. Only the two files of one export are accepted: no folders,
 * links or other names, so nothing lands outside `destDir`.
 */
export async function unpackBundle(tarPath: string, destDir: string): Promise<string> {
  const handle = await fs.promises.open(tarPath, 'r');
  const found = new Map<string, string>();
  try {
    const { size: total } = await handle.stat();
    const header = Buffer.alloc(BLOCK);
    let offset = 0;
    while (true) {
      if (offset + BLOCK > total) throw new BundleError('The archive is incomplete (it ends before its last file).');
      await handle.read(header, 0, BLOCK, offset);
      if (header.every(byte => byte === 0)) break;
      const stored = Number.parseInt(header.toString('ascii', 148, 156).replace(/[\0 ]/g, ''), 8);
      if (stored !== checksumOf(header)) throw new BundleError('The archive is damaged (a header checksum is wrong).');
      const name = header.toString('utf8', 0, 100).replace(/\0[\s\S]*$/, '');
      const prefix = header.toString('ascii', 257, 262) === 'ustar' ? header.toString('utf8', 345, 500).replace(/\0[\s\S]*$/, '') : '';
      const type = String.fromCharCode(header[156]);
      const size = readSize(header);
      const dumpName = name.endsWith('.json') ? name.replace(/\.json$/, '.dump') : name;
      if (prefix || (type !== '0' && type !== '\0') || !isExportName(dumpName) || path.basename(name) !== name) {
        throw new BundleError(`The archive holds "${prefix ? `${prefix}/` : ''}${name}"; an Aurora export holds only <name>.json and <name>.dump.`);
      }
      if (found.has(name)) throw new BundleError(`The archive holds "${name}" twice.`);
      const start = offset + BLOCK;
      if (start + size > total) throw new BundleError(`The archive is incomplete ("${name}" is cut off).`);
      const target = path.join(destDir, name);
      if (size > 0) {
        await pipeline(fs.createReadStream(tarPath, { start, end: start + size - 1 }), fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }));
      } else {
        fs.writeFileSync(target, '', { flag: 'wx', mode: 0o600 });
      }
      found.set(name, target);
      offset = start + size + padding(size);
    }
  } finally {
    await handle.close();
  }
  const dumps = [...found.keys()].filter(name => name.endsWith('.dump'));
  if (dumps.length !== 1 || !found.has(manifestNameFor(dumps[0])) || found.size !== 2) {
    throw new BundleError('The archive must hold one export: its .dump and the .json of the same name.');
  }
  return found.get(dumps[0])!;
}
