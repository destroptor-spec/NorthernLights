/**
 * @jest-environment node
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { importDatabase, ImportRefusedError, missingLibraryRoots, readManifest, type ClosableClient, type RestorePlan, type RestoreProcess } from './databaseImport.service';
import type { ExportManifest } from './databaseExport.service';
import { openBundle } from './exportBundle';
import { pipeline } from 'stream/promises';

jest.mock('./containerControl.service', () => ({ getContainerRuntime: () => null, getContainerStatus: jest.fn() }));

const NAME = 'norsona-20261013T075850Z-11d14c3.dump';

function writeExport(overrides: Partial<ExportManifest> = {}, content = 'PGDMP-data') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-import-'));
  const dumpPath = path.join(dir, NAME);
  fs.writeFileSync(dumpPath, content);
  const manifest: ExportManifest = {
    formatVersion: 1, name: NAME, label: null, createdAt: '2026-10-13T07:58:50.000Z',
    app: { version: '1.0.0-rc.6', commit: '11d14c3' },
    database: { name: 'musicdb', serverVersion: '16.13 (Debian)', pgvector: '0.8.2' },
    schemaFingerprint: 'abc', rowCounts: { tracks: 2, users: 1 }, libraryRoots: ['/music'],
    dump: { bytes: Buffer.byteLength(content), sha256: crypto.createHash('sha256').update(content).digest('hex'), method: 'container' },
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, NAME.replace('.dump', '.json')), JSON.stringify(manifest));
  return dumpPath;
}

/** A fake Postgres: the admin connection, plus the restored database's tables and counts. */
function fakePostgres({ targetExists = true, connected = 0, serverVersionNum = '160013', restored = { tracks: 2, users: 1 } as Record<string, number>, fingerprint = 'abc' } = {}) {
  const adminSql: string[] = [];
  const copySql: string[] = [];
  const admin = {
    query: async (text: string) => {
      adminSql.push(text.trim());
      if (/server_version_num/.test(text)) return { rows: [{ server_version_num: serverVersionNum }] };
      if (/pg_available_extensions/.test(text)) return { rows: [{ '?column?': 1 }] };
      if (/FROM pg_database/.test(text)) return { rows: targetExists ? [{}] : [] };
      if (/pg_stat_activity/.test(text)) return { rows: [{ n: String(connected) }] };
      return { rows: [] };
    },
  } as unknown as ClosableClient;
  const copy = {
    query: async (text: string) => {
      copySql.push(text.trim());
      if (/information_schema.tables/.test(text)) return { rows: Object.keys(restored).map(table_name => ({ table_name })) };
      if (/information_schema.columns/.test(text)) return { rows: [{ fingerprint }] };
      const counted = text.match(/count\(\*\) AS n FROM public\."([^"]+)"/);
      if (counted) return { rows: [{ n: String(restored[counted[1]]) }] };
      if (/WITH gone AS/.test(text)) return { rows: [{ n: '1' }] };
      return { rows: [] };
    },
    end: jest.fn(async () => undefined),
  } as unknown as ClosableClient;
  return { admin, copy, adminSql, copySql, connectTo: jest.fn(async () => copy) };
}

function fakeRestore(code = 0, stderr = 'pg_restore: processing data for table "public.tracks"\n') {
  const plans: RestorePlan[] = [];
  const runner = (plan: RestorePlan): RestoreProcess => {
    plans.push(plan);
    const proc = new EventEmitter() as EventEmitter & RestoreProcess;
    const err = new PassThrough();
    Object.assign(proc, { stdin: new PassThrough(), stderr: err });
    setImmediate(() => { err.end(stderr); setImmediate(() => proc.emit('close', code)); });
    return proc;
  };
  return { runner, plans };
}

const plan = (database: string, dumpPath: string) => Promise.resolve({ plan: { method: 'container' as const, command: 'podman', args: ['exec', '-i', 'pg', 'pg_restore', '-d', database], stdinFile: dumpPath } });
const now = () => new Date('2026-10-13T08:04:51Z');
const base = (pg: ReturnType<typeof fakePostgres>, dumpPath: string, extra = {}) => ({
  dumpPath, admin: pg.admin, connectTo: pg.connectTo, rotate: false, confirmSwitch: async () => true,
  plan, runner: fakeRestore().runner, rootExists: () => true, now, ...extra,
});

describe('importDatabase', () => {
  it('restores into a new database, verifies it, then switches and keeps the previous one', async () => {
    const pg = fakePostgres();
    const { runner, plans } = fakeRestore();
    const result = await importDatabase({ ...base(pg, writeExport()), runner });
    expect(plans[0].args).toContain('musicdb_import_20261013080451');
    expect(pg.adminSql).toContain('CREATE DATABASE "musicdb_import_20261013080451"');
    expect(pg.adminSql).toContain('ALTER DATABASE "musicdb" RENAME TO "musicdb_prev_20261013080451"');
    expect(pg.adminSql).toContain('ALTER DATABASE "musicdb_import_20261013080451" RENAME TO "musicdb"');
    expect(result).toMatchObject({ switched: true, previous: 'musicdb_prev_20261013080451', rotated: [] });
  });

  it('imports a .tar downloaded from Settings, then removes what it unpacked', async () => {
    const dumpPath = writeExport();
    const bundle = openBundle(NAME, path.dirname(dumpPath));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-import-tar-'));
    const tar = path.join(dir, bundle.name);
    await pipeline(bundle.stream(), fs.createWriteStream(tar));
    const pg = fakePostgres();
    const { runner, plans } = fakeRestore();
    const lines: string[] = [];
    const result = await importDatabase({ ...base(pg, tar), runner, log: (line: string) => lines.push(line) });
    expect(result).toMatchObject({ switched: true, manifest: { name: NAME } });
    expect(lines[0]).toBe(`Unpacked ${bundle.name}`);
    expect(lines[1]).toMatch(/checksum OK/);
    const unpacked = plans[0].stdinFile!;
    expect(path.basename(unpacked)).toBe(NAME);
    expect(path.dirname(path.dirname(unpacked))).toBe(dir); // beside the archive
    expect(fs.existsSync(path.dirname(unpacked))).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([bundle.name]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a .tar that is not one export, and cleans up', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'norsona-import-tar-'));
    const tar = path.join(dir, 'norsona-20261210T135618Z-abc1234.tar');
    fs.writeFileSync(tar, Buffer.alloc(1024));
    await expect(importDatabase(base(fakePostgres(), tar))).rejects.toBeInstanceOf(ImportRefusedError);
    await expect(importDatabase(base(fakePostgres(), path.join(dir, 'missing.tar')))).rejects.toBeInstanceOf(ImportRefusedError);
    expect(fs.readdirSync(dir)).toEqual(['norsona-20261210T135618Z-abc1234.tar']);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('on a fresh host with no database, only renames the import into place', async () => {
    const pg = fakePostgres({ targetExists: false });
    const result = await importDatabase(base(pg, writeExport()));
    expect(pg.adminSql.some(sql => /RENAME TO "musicdb_prev/.test(sql))).toBe(false);
    expect(result).toMatchObject({ switched: true, previous: null });
  });

  it('leaves the verified copy beside the live database when the switch is declined', async () => {
    const pg = fakePostgres();
    const result = await importDatabase(base(pg, writeExport(), { confirmSwitch: async () => false }));
    expect(pg.adminSql.some(sql => /RENAME/.test(sql))).toBe(false);
    expect(pg.adminSql.some(sql => /DROP DATABASE/.test(sql))).toBe(false);
    expect(result).toMatchObject({ switched: false, imported: 'musicdb_import_20261013080451' });
  });

  it('gives a copy its own identity only when asked', async () => {
    const pg = fakePostgres();
    const result = await importDatabase(base(pg, writeExport(), { rotate: true }));
    expect(pg.copySql.some(sql => /'jwtSecret'/.test(sql))).toBe(true);
    expect(pg.copySql.some(sql => /DELETE FROM aurora_app_keys/.test(sql))).toBe(true);
    expect(pg.copySql.some(sql => /turnstileEnabled/.test(sql))).toBe(true);
    expect(result.rotated.length).toBeGreaterThan(3);
  });

  it.each([
    ['a missing library folder', { rootExists: () => false }, {}, /library folders do not exist/],
    ['Norsona still connected', {}, { connected: 1 }, /Stop Norsona first/],
    ['an older Postgres', {}, { serverVersionNum: '150004' }, /from Postgres 16; this server runs 15/],
  ])('refuses %s before creating anything', async (_label, extra, pgOptions, message) => {
    const pg = fakePostgres(pgOptions);
    await expect(importDatabase(base(pg, writeExport(), extra))).rejects.toThrow(message);
    expect(pg.adminSql.some(sql => /CREATE DATABASE/.test(sql))).toBe(false);
  });

  it('refuses a file that does not match its manifest', async () => {
    const dumpPath = writeExport({}, 'PGDMP-data');
    fs.appendFileSync(dumpPath, 'tampered');
    const pg = fakePostgres();
    await expect(importDatabase(base(pg, dumpPath))).rejects.toThrow(ImportRefusedError);
    expect(pg.adminSql).toEqual([]);
  });

  it.each([
    ['pg_restore fails', { runner: fakeRestore(1, 'pg_restore: error: could not execute query').runner }, {}, /could not execute query/],
    ['a row count differs', {}, { restored: { tracks: 1, users: 1 } }, /tracks: 1 rows, expected 2/],
    ['a table is missing', {}, { restored: { tracks: 2 } }, /users: missing/],
  ])('drops the new database and switches nothing when %s', async (_label, extra, pgOptions, message) => {
    const pg = fakePostgres(pgOptions);
    await expect(importDatabase(base(pg, writeExport(), extra))).rejects.toThrow(message);
    expect(pg.adminSql).toContain('DROP DATABASE IF EXISTS "musicdb_import_20261013080451"');
    expect(pg.adminSql.some(sql => /RENAME/.test(sql))).toBe(false);
  });
});

describe('importDatabase: schema', () => {
  it('fails, and drops the copy, when the restored columns differ from the exported database', async () => {
    const pg = fakePostgres({ fingerprint: 'different' });
    await expect(importDatabase(base(pg, writeExport()))).rejects.toThrow(/schema: its columns differ/);
    expect(pg.adminSql.some(q => q.startsWith('DROP DATABASE IF EXISTS'))).toBe(true);
    expect(pg.adminSql.some(q => q.includes('RENAME TO'))).toBe(false);
  });

  it('refuses an export whose schema needs a newer Norsona, before touching the database', async () => {
    const pg = fakePostgres();
    const dumpPath = writeExport({ schema: { version: 4, floor: 3 }, app: { version: '1.2.0', commit: 'f00ba12' } });
    await expect(importDatabase(base(pg, dumpPath, { knownSchema: 2 }))).rejects.toThrow(
      "The export's schema (migration 4) needs a Norsona that knows migration 3 or later; this one knows up to 2. Import it with Norsona 1.2.0 or newer.",
    );
    expect(pg.adminSql.some(q => q.startsWith('CREATE DATABASE'))).toBe(false);
  });

  it('takes a newer schema that left older versions able to run it, and says so', async () => {
    const pg = fakePostgres();
    const lines: string[] = [];
    const result = await importDatabase(base(pg, writeExport({ schema: { version: 4, floor: 1 } }), { knownSchema: 2, log: (l: string) => lines.push(l) }));
    expect(result.switched).toBe(true);
    expect(lines).toContain("The export's schema (migration 4) is newer than this Norsona's 2, and compatible with it.");
  });

  it('takes exports made before the ledger (no schema field)', async () => {
    const result = await importDatabase(base(fakePostgres(), writeExport()));
    expect(result.switched).toBe(true);
  });
});

describe('helpers', () => {
  it('reads only a matching manifest of a supported format', () => {
    expect(readManifest(writeExport()).name).toBe(NAME);
    expect(() => readManifest(writeExport({ formatVersion: 2 }))).toThrow('Unsupported export format 2');
    expect(() => readManifest(writeExport({ name: 'norsona-20261013T000000Z-other.dump' }))).toThrow('describes');
    expect(() => readManifest('/nowhere/norsona-20261013T075850Z-11d14c3.dump')).toThrow('manifest is missing');
  });

  it('reports library folders that are not on this host', () => {
    expect(missingLibraryRoots(['/a', '/b'], dir => dir === '/a')).toEqual(['/b']);
  });
});
