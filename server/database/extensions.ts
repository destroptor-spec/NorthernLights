/**
 * The PostgreSQL extensions Norsona needs, checked before the schema is set up
 * (PKG-02, docs/archive/server-platform-m0.md M2-2). A database without them used to
 * fail in the middle of the boot schema block with a bare SQL error that the
 * start-up loop logged as a failed connection attempt; now it names what is
 * missing and how to get it.
 */

export interface RequiredExtension {
  name: string;
  /** The lowest version that has what Norsona uses. */
  minVersion?: string;
  /** Where to get it, for the message. */
  hint: string;
}

export const REQUIRED_EXTENSIONS: RequiredExtension[] = [
  // HNSW indexes arrived in pgvector 0.5.0.
  { name: 'vector', minVersion: '0.5.0', hint: 'install pgvector, or run the database from the pgvector/pgvector image' },
  { name: 'pg_trgm', hint: 'part of PostgreSQL contrib' },
  { name: 'pgcrypto', hint: 'part of PostgreSQL contrib' },
];

/** One line per extension that is missing, too old or can't be created. */
export class DatabaseExtensionError extends Error {
  /** problems: for the log. extensions: just the names, for /api/ready. */
  constructor(readonly problems: string[], readonly extensions: string[]) {
    super(`The database lacks what Norsona needs: ${problems.join('; ')}`);
    this.name = 'DatabaseExtensionError';
  }
}

interface Queryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>;
}

/** -1, 0 or 1. Compares dotted numbers ("0.8.1" vs "0.10.0"); anything after them is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (v.match(/^\d+(\.\d+)*/)?.[0] ?? '0').split('.').map(Number);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Creates the extensions that are available but not yet created in this
 * database, then checks names and versions. Throws DatabaseExtensionError
 * listing every problem at once.
 */
export async function ensureExtensions(db: Queryable, required: RequiredExtension[] = REQUIRED_EXTENSIONS): Promise<void> {
  const names = required.map(e => e.name);
  const read = async () => {
    const { rows } = await db.query(
      'SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name = ANY($1)',
      [names],
    );
    return new Map(rows.map(r => [r.name as string, r as { default_version: string | null; installed_version: string | null }]));
  };

  let found = await read();
  const problems: string[] = [];
  const failed = new Set<string>();
  const fail = (name: string, problem: string) => { problems.push(problem); failed.add(name); };
  let created = false;
  for (const ext of required) {
    const row = found.get(ext.name);
    if (!row) {
      fail(ext.name, `extension "${ext.name}" is not available on this PostgreSQL server (${ext.hint})`);
      continue;
    }
    if (row.installed_version) continue;
    try {
      await db.query(`CREATE EXTENSION IF NOT EXISTS ${ext.name}`);
      created = true;
    } catch (e: any) {
      fail(ext.name, e?.code === '42501'
        ? `extension "${ext.name}" is available but this database user may not create it (a superuser can: CREATE EXTENSION ${ext.name};)`
        : `extension "${ext.name}" could not be created: ${e?.message ?? e}`);
    }
  }
  if (created) found = await read();

  for (const ext of required) {
    const installed = found.get(ext.name)?.installed_version;
    if (installed && ext.minVersion && compareVersions(installed, ext.minVersion) < 0) {
      fail(ext.name, `extension "${ext.name}" is ${installed}, Norsona needs ${ext.minVersion} or later (ALTER EXTENSION ${ext.name} UPDATE; after upgrading it)`);
    }
  }
  if (problems.length > 0) throw new DatabaseExtensionError(problems, [...failed]);
}
