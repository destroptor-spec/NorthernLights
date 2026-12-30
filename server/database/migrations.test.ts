import { migrateSchema, validateMigrations, checksum, MIGRATION_LOCK_KEY, SchemaMigrationError, SchemaTooNewError, type Migration } from './migrations';

/** A database with only a ledger, kept in memory; a transaction's ledger writes land on COMMIT only. */
function fakeDb({ lockFree = true, failOn = null as string | null, ledger = [] as Array<{ id: number; checksum: string; min_app_schema: number }> } = {}) {
  const rows = ledger.map(r => ({ ...r }));
  let pending: typeof rows | null = null;
  const statements: string[] = [];
  const ran: string[] = [];
  const client = {
    async query(text: string, values: unknown[] = []) {
      const sql = text.trim();
      statements.push(sql.split('\n')[0]);
      if (sql.startsWith('SELECT pg_try_advisory_lock')) return { rows: [{ ok: lockFree }] };
      if (sql.startsWith('SELECT pg_advisory_lock') || sql.startsWith('SELECT pg_advisory_unlock')) {
        expect(values[0]).toBe(MIGRATION_LOCK_KEY);
        return { rows: [] };
      }
      if (sql.startsWith('SET') || sql.startsWith('RESET') || sql.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) return { rows: [] };
      if (sql.startsWith('SELECT id, checksum')) return { rows: rows.map(r => ({ ...r })) };
      if (sql === 'BEGIN') { pending = rows.map(r => ({ ...r })); return { rows: [] }; }
      if (sql === 'COMMIT') { rows.splice(0, rows.length, ...pending!); pending = null; return { rows: [] }; }
      if (sql === 'ROLLBACK') { pending = null; return { rows: [] }; }
      if (sql.startsWith('INSERT INTO schema_migrations')) {
        const [id, , sum, floor] = values as [number, string, string, number];
        const at = pending!.findIndex(r => r.id === id);
        const row = { id, checksum: sum, min_app_schema: floor };
        if (at >= 0) pending![at] = row; else pending!.push(row);
        return { rows: [] };
      }
      if (failOn && sql.includes(failOn)) throw new Error('relation "nope" does not exist');
      ran.push(sql);
      return { rows: [] };
    },
  };
  return { client, rows, statements, ran };
}

const baseline: Migration = { id: 1, name: 'baseline', sql: 'CREATE TABLE IF NOT EXISTS tracks (id TEXT)', rerunWhenChanged: true };
const second: Migration = { id: 2, name: 'add mood column', sql: 'ALTER TABLE tracks ADD COLUMN mood TEXT' };
const quiet = { log: () => {} };

describe('migrateSchema', () => {
  it('runs every migration on an empty database and records each one', async () => {
    const db = fakeDb();
    const state = await migrateSchema(db.client, [baseline, second], quiet);
    expect(state).toEqual({ version: 2, known: 2, floor: 0, ran: [1, 2] });
    expect(db.ran).toEqual([baseline.sql, second.sql]);
    expect(db.rows.map(r => r.id)).toEqual([1, 2]);
    // Lock first, unlock and session defaults last.
    expect(db.statements[0]).toBe('SET statement_timeout = 0');
    expect(db.statements.slice(-2)).toEqual(['SELECT pg_advisory_unlock($1)', 'RESET statement_timeout']);
  });

  it('runs nothing the second time', async () => {
    const db = fakeDb();
    await migrateSchema(db.client, [baseline, second], quiet);
    db.ran.length = 0;
    const state = await migrateSchema(db.client, [baseline, second], quiet);
    expect(state.ran).toEqual([]);
    expect(db.ran).toEqual([]);
  });

  it('runs the baseline again when its text changed, but never a numbered migration', async () => {
    const db = fakeDb({ ledger: [{ id: 1, checksum: 'old', min_app_schema: 0 }, { id: 2, checksum: 'old', min_app_schema: 0 }] });
    const state = await migrateSchema(db.client, [baseline, second], quiet);
    expect(state.ran).toEqual([1]);
    expect(db.rows.find(r => r.id === 1)?.checksum).toBe(checksum(baseline.sql));
    expect(db.rows.find(r => r.id === 2)?.checksum).toBe('old');
  });

  it('brings a database from before the ledger up to date by running the baseline', async () => {
    const db = fakeDb();
    const state = await migrateSchema(db.client, [baseline], quiet);
    expect(state).toMatchObject({ version: 1, ran: [1] });
  });

  it('rolls a failed migration back: the ledger keeps what ran before it', async () => {
    const db = fakeDb({ failOn: 'BROKEN' });
    const broken: Migration = { id: 3, name: 'broken', sql: 'UPDATE nope SET x = 1 -- BROKEN' };
    const err = await migrateSchema(db.client, [baseline, second, broken], quiet).catch(e => e);
    expect(err).toBeInstanceOf(SchemaMigrationError);
    expect(err.message).toBe('Schema migration 0003 broken failed: relation "nope" does not exist');
    expect(db.rows.map(r => r.id)).toEqual([1, 2]);
    expect(db.statements).toContain('ROLLBACK');
    expect(db.statements.slice(-2)).toEqual(['SELECT pg_advisory_unlock($1)', 'RESET statement_timeout']);
  });

  it('refuses a database that needs a newer Norsona, changing nothing', async () => {
    const db = fakeDb({ ledger: [{ id: 1, checksum: checksum(baseline.sql), min_app_schema: 0 }, { id: 2, checksum: 'x', min_app_schema: 0 }, { id: 3, checksum: 'y', min_app_schema: 3 }] });
    const err = await migrateSchema(db.client, [baseline, second], quiet).catch(e => e);
    expect(err).toBeInstanceOf(SchemaTooNewError);
    expect(err).toMatchObject({ version: 3, floor: 3, known: 2 });
    expect(db.ran).toEqual([]);
  });

  it('uses a newer database unchanged when its migrations left older versions able to run', async () => {
    const db = fakeDb({ ledger: [{ id: 1, checksum: 'changed later', min_app_schema: 0 }, { id: 2, checksum: 'x', min_app_schema: 0 }, { id: 3, checksum: 'y', min_app_schema: 0 }] });
    const state = await migrateSchema(db.client, [baseline, second], quiet);
    expect(state).toEqual({ version: 3, known: 2, floor: 0, ran: [] });
    expect(db.ran).toEqual([]);
  });

  it('records the floor a breaking migration sets, and keeps it for later ones', async () => {
    const db = fakeDb();
    const breaking: Migration = { id: 2, name: 'drop old column', sql: 'ALTER TABLE tracks DROP COLUMN old', breaksOlderApps: true };
    const later: Migration = { id: 3, name: 'add index', sql: 'CREATE INDEX x ON tracks (id)' };
    const state = await migrateSchema(db.client, [baseline, breaking, later], quiet);
    expect(state.floor).toBe(2);
    expect(db.rows.map(r => r.min_app_schema)).toEqual([0, 2, 2]);
  });

  it('waits for another Norsona holding the lock, and says so', async () => {
    const db = fakeDb({ lockFree: false });
    const lines: string[] = [];
    await migrateSchema(db.client, [baseline], { log: l => lines.push(l) });
    expect(db.statements).toContain('SELECT pg_advisory_lock($1)');
    expect(lines[0]).toMatch(/Another Norsona is migrating this database/);
  });
});

describe('validateMigrations', () => {
  it('sorts by id', () => {
    expect(validateMigrations([second, baseline]).map(m => m.id)).toEqual([1, 2]);
  });
  it('refuses gaps and repeats', () => {
    expect(() => validateMigrations([baseline, { ...second, id: 3 }])).toThrow(/without gaps/);
    expect(() => validateMigrations([baseline, { ...baseline }])).toThrow(/without gaps/);
  });
});
