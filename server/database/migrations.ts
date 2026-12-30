/**
 * The schema migration ledger (UPD-03, docs/archive/server-platform-m0.md M3-1).
 *
 * Every change to the database's shape is a numbered migration, run once and
 * recorded in `schema_migrations`. 0001 is the baseline: the schema block that
 * used to run on every boot (database/index.ts). It only uses IF NOT EXISTS
 * and similar, so it also brings a database from before the ledger up to date,
 * and it runs again whenever its text changes (its checksum), which keeps
 * databases right while the block still changes on its way to being frozen.
 * Every later migration runs exactly once.
 *
 * - One Norsona migrates at a time: a Postgres advisory lock, held for the
 *   whole run; a second Norsona on the same database waits for it.
 * - Each migration runs in its own transaction with its ledger row, without
 *   the pool's 30 s statement timeout. A failure rolls both back and is
 *   reported (SchemaMigrationError): the ledger shows what really ran.
 * - Bounds: a migration that older Norsona versions can't run against (a
 *   dropped or renamed column) says so with `breaksOlderApps`. The database
 *   then records that apps must know at least that migration. A Norsona that
 *   knows fewer refuses to use the database (SchemaTooNewError); one that knows
 *   fewer but is still compatible runs without touching the schema.
 */
import crypto from 'crypto';

export interface Migration {
  /** 1, 2, 3, … in order; never reused. */
  id: number;
  /** Short name for the ledger and the log. */
  name: string;
  /** The change, as SQL (one or more statements). */
  sql: string;
  /** Run again when the SQL changes (only the idempotent baseline). */
  rerunWhenChanged?: boolean;
  /** Norsona versions that don't know this migration can't use the database after it. */
  breaksOlderApps?: boolean;
}

export interface SchemaState {
  /** The highest migration recorded in the database. */
  version: number;
  /** The highest migration this Norsona knows. */
  known: number;
  /** The lowest migration a Norsona must know to use the database. */
  floor: number;
  /** Migrations this start ran (including a changed baseline run again). */
  ran: number[];
}

export class SchemaMigrationError extends Error {
  constructor(readonly migration: { id: number; name: string }, readonly cause: unknown) {
    super(`Schema migration ${label(migration)} failed: ${(cause as Error)?.message ?? String(cause)}`);
    this.name = 'SchemaMigrationError';
  }
}

export class SchemaTooNewError extends Error {
  constructor(readonly version: number, readonly floor: number, readonly known: number) {
    super(`The database's schema (migration ${version}) needs a Norsona that knows migration ${floor} or later; this one knows up to ${known}. Update Norsona, or restore a backup made for this version.`);
    this.name = 'SchemaTooNewError';
  }
}

interface Queryable {
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }>;
}

/** The advisory lock key: any constant, the same in every Norsona (a safe integer, so it reaches Postgres exactly). */
export const MIGRATION_LOCK_KEY = 4_242_017_001;

const LEDGER_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    min_app_schema INTEGER NOT NULL DEFAULT 0,
    app_version TEXT,
    duration_ms INTEGER,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;

export const label = (m: { id: number; name: string }) => `${String(m.id).padStart(4, '0')} ${m.name}`;

export const checksum = (sql: string) => crypto.createHash('sha256').update(sql).digest('hex');

/** Checks the list: ids 1, 2, 3, … with nothing missing or repeated. */
export function validateMigrations(migrations: Migration[]): Migration[] {
  const sorted = [...migrations].sort((a, b) => a.id - b.id);
  sorted.forEach((m, i) => {
    if (m.id !== i + 1) throw new Error(`Schema migrations must be numbered 1, 2, 3, … without gaps; found ${m.id} at position ${i + 1}`);
  });
  return sorted;
}

export interface MigrateOptions {
  appVersion?: string;
  log?: (line: string) => void;
  now?: () => number;
}

/**
 * Brings the database to the newest migration this Norsona knows, or checks a
 * newer database is still compatible. `client` is one connection, used for
 * the lock and every migration; it's back to its session defaults afterwards.
 */
export async function migrateSchema(client: Queryable, list: Migration[], { appVersion, log = console.log, now = Date.now }: MigrateOptions = {}): Promise<SchemaState> {
  const migrations = validateMigrations(list);
  const known = migrations.length;
  // The lock and a long migration may take longer than the pool's statement
  // timeout; RESET puts back the connection's own value.
  await client.query('SET statement_timeout = 0');
  try {
    const got = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_KEY]);
    if (!got.rows[0]?.ok) {
      log('[DB] Another Norsona is migrating this database; waiting for it to finish…');
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    }
    try {
      await client.query(LEDGER_SQL);
      const { rows } = await client.query('SELECT id, checksum, min_app_schema FROM schema_migrations ORDER BY id');
      const applied = new Map<number, { checksum: string; floor: number }>(
        rows.map((r: any) => [Number(r.id), { checksum: String(r.checksum), floor: Number(r.min_app_schema) }]),
      );
      const version = () => Math.max(0, ...applied.keys());
      const floorOf = () => Math.max(0, ...[...applied.values()].map(a => a.floor));

      if (floorOf() > known) throw new SchemaTooNewError(version(), floorOf(), known);
      if (version() > known) {
        // Newer, but its migrations left older versions able to run: use it as it is.
        log(`[DB] The database's schema is at migration ${version()}, newer than this Norsona's ${known}; it's compatible, so Norsona uses it unchanged.`);
        return { version: version(), known, floor: floorOf(), ran: [] };
      }

      const ran: number[] = [];
      for (const m of migrations) {
        const sum = checksum(m.sql);
        const before = applied.get(m.id);
        if (before && !(m.rerunWhenChanged && before.checksum !== sum)) continue;
        const floor = Math.max(floorOf(), m.breaksOlderApps ? m.id : 0);
        const started = now();
        log(before ? `[DB] Schema migration ${label(m)} changed; running it again…` : `[DB] Schema migration ${label(m)}…`);
        try {
          await client.query('BEGIN');
          await client.query(m.sql);
          await client.query(
            `INSERT INTO schema_migrations (id, name, checksum, min_app_schema, app_version, duration_ms)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, checksum = EXCLUDED.checksum,
               min_app_schema = EXCLUDED.min_app_schema, app_version = EXCLUDED.app_version,
               duration_ms = EXCLUDED.duration_ms, applied_at = NOW()`,
            [m.id, m.name, sum, floor, appVersion ?? null, Math.round(now() - started)],
          );
          await client.query('COMMIT');
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          throw new SchemaMigrationError(m, e);
        }
        applied.set(m.id, { checksum: sum, floor });
        ran.push(m.id);
        log(`[DB] Schema migration ${label(m)} done in ${Math.round(now() - started)} ms`);
      }
      return { version: version(), known, floor: floorOf(), ran };
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    }
  } finally {
    await client.query('RESET statement_timeout').catch(() => {});
  }
}
