/**
 * The schema migrations after the baseline (database/migrations.ts explains
 * the ledger). Add a schema change here as the next number, with plain SQL;
 * never edit or renumber one that has shipped. Set `breaksOlderApps` when an
 * older Aurora can no longer run against the result (a dropped or renamed
 * column, a changed meaning); adding tables, columns or indexes doesn't.
 */
import type { Migration } from './migrations';

export const NUMBERED_MIGRATIONS: Migration[] = [];

/** The baseline's number (database/index.ts runs it as migration 1). */
export const BASELINE_MIGRATION_ID = 1;

/** The newest schema migration this build knows: what an import compares an export's schema with. */
export const KNOWN_SCHEMA_VERSION = BASELINE_MIGRATION_ID + NUMBERED_MIGRATIONS.length;
