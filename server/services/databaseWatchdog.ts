/**
 * Notices an externally managed database going away while Norsona runs
 * (NORSONA_DB_MANAGED=external, PKG-04). With a managed container the health
 * monitor restarts the container and reconnects; with an external database
 * nothing did, so the server kept saying "connected" through an outage.
 *
 * Every intervalMs it probes the database (SELECT 1 with the health check's
 * deadline). After `failuresBeforeDown` failed probes in a row it marks the
 * database down (clients show the database screen) and starts reconnecting;
 * the reconnect loop marks it up again. A single slow answer doesn't count:
 * prod has seen two in a row while Postgres was fine (healthCheck.service).
 */
import { probeDatabase } from './healthCheck.service';

export interface WatchdogDeps {
  isConnected: () => boolean;
  isReconnecting: () => boolean;
  probe: () => Promise<{ ok: boolean }>;
  markDown: () => void;
  reconnect: () => void;
}

export const WATCHDOG_INTERVAL_MS = 10_000;
export const FAILURES_BEFORE_DOWN = 3;

/** One check; returns the new count of failures in a row. */
export async function watchdogTick(deps: WatchdogDeps, failures: number, failuresBeforeDown = FAILURES_BEFORE_DOWN): Promise<number> {
  // Not connected, or already reconnecting: the reconnect loop is in charge.
  if (!deps.isConnected() || deps.isReconnecting()) return 0;
  const { ok } = await deps.probe();
  if (ok) return 0;
  const count = failures + 1;
  if (count < failuresBeforeDown) return count;
  console.warn(`[DB] The database stopped answering (${count} probes in a row). Reconnecting…`);
  deps.markDown();
  deps.reconnect();
  return 0;
}

export function startDatabaseWatchdog(deps: WatchdogDeps, intervalMs = WATCHDOG_INTERVAL_MS): () => void {
  let failures = 0;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    watchdogTick(deps, failures)
      .then(count => { failures = count; })
      .catch(() => { /* a probe never throws; keep going */ })
      .finally(() => { running = false; });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** The watchdog wired to the server's own state and pool. */
export async function startServerDatabaseWatchdog(): Promise<() => void> {
  const state = await import('../state');
  const { initDB } = await import('../database');
  return startDatabaseWatchdog({
    isConnected: () => state.dbConnected,
    isReconnecting: state.isDatabaseConnecting,
    probe: () => probeDatabase(async () => (await initDB()).query('SELECT 1')),
    markDown: () => state.setDbConnected(false),
    reconnect: () => { void state.initDatabaseConnection(); },
  });
}
