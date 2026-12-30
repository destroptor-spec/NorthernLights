/**
 * Who runs the database (PKG-04, docs/archive/server-platform-m0.md M1-2):
 *
 *   NORSONA_DB_MANAGED=container  (default) Norsona finds Podman or Docker on the
 *                                host and starts, stops, creates and restarts
 *                                its Postgres container (containerControl).
 *   NORSONA_DB_MANAGED=external   Something else does (Compose, a database
 *                                server): Norsona only connects, retries and
 *                                reports. No container CLI is looked for or
 *                                run, the container routes refuse, the
 *                                recovery token isn't accepted, and exports use
 *                                pg_dump/pg_restore over the network.
 */
export type DatabaseManagement = 'container' | 'external';

export interface DatabaseManagementSetting {
  mode: DatabaseManagement;
  /** Set when NORSONA_DB_MANAGED holds something else; the server stops at start. */
  error?: string;
}

export function databaseManagementFromEnv(env: NodeJS.ProcessEnv = process.env): DatabaseManagementSetting {
  const value = (env.NORSONA_DB_MANAGED ?? '').trim().toLowerCase();
  if (value === '' || value === 'container') return { mode: 'container' };
  if (value === 'external') return { mode: 'external' };
  // Never touch containers on a typo.
  return { mode: 'external', error: `NORSONA_DB_MANAGED is "${env.NORSONA_DB_MANAGED}"; use "container" or "external".` };
}

export const databaseManagement: DatabaseManagementSetting = databaseManagementFromEnv();

export const isDatabaseExternal = (): boolean => databaseManagement.mode === 'external';

/** The answer the container routes give in external mode. */
export const EXTERNAL_DATABASE_ERROR = {
  code: 'DB_EXTERNALLY_MANAGED',
  error: 'The database is managed outside Norsona (NORSONA_DB_MANAGED=external). Start or stop it where it runs.',
} as const;
