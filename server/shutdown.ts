/**
 * Graceful shutdown (UPD-04, docs/archive/server-platform-m0.md M1-4).
 *
 * On SIGTERM or SIGINT the server stops in this order, each step bounded, and
 * exits within SHUTDOWN_DEADLINE_MS, inside Compose's 10 s grace period:
 *
 *   intake     stop accepting connections; /api/ready answers 503
 *   streams    end SSE streams (clients reconnect to the next server)
 *   jobs       tell running jobs to stop (`shutdownSignal`, `isShuttingDown`)
 *   processes  terminate every worker pool and kill every tracked child
 *              process (ffmpeg, pg_dump, the mood worker)
 *   requests   give requests in flight a moment, then close what's left
 *   database   close the pool, with a deadline
 *
 * Work stopped this way must not be recorded as failed: a loop that checks
 * `isShuttingDown()` before saving a failure leaves the item for the next run.
 *
 * Modules register steps with `onShutdown`; index.ts installs the signal
 * handlers. Nothing here imports the rest of the server.
 */
import type { ChildProcess } from 'child_process';
import type { Server } from 'http';
import type { Response } from 'express';

export const SHUTDOWN_DEADLINE_MS = 7_500;
/** How long requests in flight get once nothing new is accepted. */
export const REQUEST_GRACE_MS = 1_500;
/** How long closing the database pool may take (it waits for checked-out clients). */
export const DATABASE_CLOSE_MS = 2_000;

export const SHUTDOWN_PHASES = ['intake', 'streams', 'jobs', 'processes', 'requests', 'database'] as const;
export type ShutdownPhase = typeof SHUTDOWN_PHASES[number];

type Step = { name: string; phase: ShutdownPhase; run: () => unknown | Promise<unknown>; timeoutMs: number };

const controller = new AbortController();
/** Aborted once shutdown starts. Long loops stop taking new work. */
export const shutdownSignal: AbortSignal = controller.signal;
export const isShuttingDown = (): boolean => controller.signal.aborted;

const steps: Step[] = [];

/** Runs `run` during `phase` of shutdown, for at most `timeoutMs`. Returns a function that removes the step. */
export function onShutdown(name: string, phase: ShutdownPhase, run: Step['run'], timeoutMs = 2_000): () => void {
  const step: Step = { name, phase, run, timeoutMs };
  steps.push(step);
  return () => {
    const at = steps.indexOf(step);
    if (at >= 0) steps.splice(at, 1);
  };
}

// ─── Child processes ────────────────────────────────────────────────

const children = new Set<ChildProcess>();

/**
 * Kills `child` (SIGKILL) at shutdown unless it has exited. A child started
 * after shutdown began is killed at once. Returns the child.
 */
export function trackChild<T extends ChildProcess>(child: T): T {
  if (isShuttingDown()) {
    killChild(child);
    return child;
  }
  children.add(child);
  const forget = () => children.delete(child);
  child.once('exit', forget);
  child.once('error', forget);
  return child;
}

function killChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

export function trackedChildCount(): number {
  return children.size;
}

onShutdown('child processes', 'processes', () => {
  for (const child of children) killChild(child);
  children.clear();
});

// ─── SSE streams ────────────────────────────────────────────────────

const streams = new Set<Response>();

/** Ends this event stream at shutdown, so its client reconnects to the next server. */
export function trackStream(res: Response): void {
  if (isShuttingDown()) {
    res.end();
    return;
  }
  streams.add(res);
  res.once('close', () => streams.delete(res));
}

onShutdown('event streams', 'streams', () => {
  for (const res of streams) {
    try { res.end(); } catch { /* the socket is gone */ }
  }
  streams.clear();
});

// ─── HTTP server ────────────────────────────────────────────────────

/** Stops `server` at shutdown: no new connections, a short grace for requests in flight, then the rest closed. */
export function shutdownHttpServer(server: Server, graceMs = REQUEST_GRACE_MS): void {
  let closed: Promise<void> | null = null;
  onShutdown('http: stop accepting', 'intake', () => {
    closed = new Promise(resolve => server.close(() => resolve()));
    server.closeIdleConnections?.();
  });
  onShutdown('http: requests in flight', 'requests', async () => {
    await Promise.race([closed ?? Promise.resolve(), new Promise(resolve => setTimeout(resolve, graceMs).unref())]);
    server.closeAllConnections?.();
  }, graceMs + 500);
}

// ─── Running it ─────────────────────────────────────────────────────

export interface ShutdownOptions {
  exitCode?: number;
  deadlineMs?: number;
  exit?: (code: number) => void;
  log?: (message: string) => void;
}

let running: Promise<void> | null = null;

function withTimeout(step: Step, log: (message: string) => void): Promise<void> {
  return new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      log(`[Shutdown] "${step.name}" took longer than ${step.timeoutMs} ms; going on`);
      resolve();
    }, step.timeoutMs);
    timer.unref();
    Promise.resolve()
      .then(step.run)
      .catch(error => log(`[Shutdown] "${step.name}" failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => { clearTimeout(timer); resolve(); });
  });
}

/** Runs every step, phase by phase (steps of one phase together), then exits. Runs once. */
export function shutdown(reason: string, {
  exitCode = 0,
  deadlineMs = SHUTDOWN_DEADLINE_MS,
  exit = (code) => process.exit(code),
  log = (message) => console.log(message),
}: ShutdownOptions = {}): Promise<void> {
  if (running) return running;
  const startedAt = Date.now();
  controller.abort();
  log(`[Shutdown] ${reason}: stopping`);
  // Whatever happens, exit before the container runtime's SIGKILL.
  const deadline = setTimeout(() => {
    log(`[Shutdown] Not done after ${deadlineMs} ms; exiting now`);
    exit(exitCode || 1);
  }, deadlineMs);
  deadline.unref();
  running = (async () => {
    for (const phase of SHUTDOWN_PHASES) {
      await Promise.all(steps.filter(step => step.phase === phase).map(step => withTimeout(step, log)));
    }
    clearTimeout(deadline);
    log(`[Shutdown] Done in ${Date.now() - startedAt} ms`);
    exit(exitCode);
  })();
  return running;
}

/**
 * SIGTERM/SIGINT shut down; a second one exits at once. SIGUSR2 (nodemon's
 * restart) shuts down, then passes the signal on. A stray promise rejection is
 * logged instead of killing the server; an uncaught exception shuts down with
 * exit code 1.
 */
export function installShutdownHandlers(proc: NodeJS.Process = process, log: (message: string) => void = console.error): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    proc.on(signal, () => {
      if (running) {
        log(`[Shutdown] ${signal} again: exiting now`);
        proc.exit(1);
      }
      void shutdown(signal, { exit: (code) => proc.exit(code) });
    });
  }
  proc.once('SIGUSR2', () => {
    void shutdown('SIGUSR2', { exit: () => proc.kill(proc.pid, 'SIGUSR2') });
  });
  proc.on('unhandledRejection', (reason) => {
    log(`[Process] Unhandled promise rejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
  });
  proc.on('uncaughtException', (error) => {
    log(`[Process] Uncaught exception: ${error.stack || error.message}`);
    void shutdown('uncaught exception', { exitCode: 1, exit: (code) => proc.exit(code) });
  });
}
