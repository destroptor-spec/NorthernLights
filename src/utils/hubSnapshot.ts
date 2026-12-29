import { del, get, set } from 'idb-keyval';

/**
 * The Hub as this user last saw it, kept on the device so it opens complete
 * and the server's answer settles in behind it. Raw API answers, without any
 * token (URLs get the current one when they are drawn). One user at a time:
 * another account never sees it, and signing out removes it.
 */
export interface HubSnapshot {
  collections?: unknown[];
  smart?: Record<string, unknown>;
  concerts?: unknown;
}
interface Stored extends HubSnapshot { userId: string }

const KEY = 'aurora-hub-v1';
/** A slow or blocked database must not hold the page back. */
const READ_LIMIT_MS = 300;

let current: Stored | null = null;
let reading: Promise<void> | null = null;
let generation = 0;

/** Reads the saved Hub into memory, once. Resolves when it is ready, or was not to be had. */
export function primeHubSnapshot(): Promise<void> {
  if (!reading) {
    const startedAt = generation;
    const read = Promise.resolve().then(() => get<Stored>(KEY)).then((stored) => {
      if (generation !== startedAt || !stored?.userId) return;
      // Anything already read from the server is newer.
      if (!current) current = stored;
      else if (current.userId === stored.userId) current = { ...stored, ...current };
    }).catch(() => undefined);
    reading = Promise.race([read, new Promise<void>((resolve) => { setTimeout(resolve, READ_LIMIT_MS); })]);
  }
  return reading;
}

export function readHubSnapshot(userId: string | undefined): HubSnapshot | null {
  return userId && current?.userId === userId ? current : null;
}

export function saveHubSnapshot(userId: string | undefined, part: HubSnapshot): void {
  if (!userId) return;
  current = { ...(current?.userId === userId ? current : {}), ...part, userId };
  void Promise.resolve().then(() => (current ? set(KEY, current) : undefined)).catch(() => undefined);
}

export function clearHubSnapshot(): void {
  current = null;
  generation += 1;
  void Promise.resolve().then(() => del(KEY)).catch(() => undefined);
}
