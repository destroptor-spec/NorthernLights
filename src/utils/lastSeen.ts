import { clear, createStore, delMany, get, setMany } from 'idb-keyval';

/**
 * What pages showed last: raw server answers without any token, kept so a page
 * seen before opens complete and the server's answer settles in behind it. In
 * memory for this session, on the device for the next. Bounded (the oldest go
 * first), one user at a time, removed on sign-out, and emptied by a new build,
 * whose pages may expect answers of another shape.
 */
const IN_MEMORY = 300;
const ON_DEVICE = 400;
/** A longer track list stays in memory only. */
const LONGEST_TRACK_LIST = 1000;
const INDEX = '#index';

interface Index { userId: string; build: string; at: Record<string, number> }

const memory = new Map<string, unknown>();
let owner: string | null = null;
let index: Promise<Index> | null = null;
let generation = 0;

let store: ReturnType<typeof createStore> | null = null;
const device = () => (typeof indexedDB === 'undefined' ? null : (store ??= createStore('aurora-last-seen', 'answers')));
/** The page's own script has the build's hash in its name. */
const build = () => document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';

function belongsTo(userId: string): void {
  if (owner === userId) return;
  memory.clear();
  index = null;
  generation += 1;
  owner = userId;
}

function keep(key: string, value: unknown): void {
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > IN_MEMORY) memory.delete(memory.keys().next().value!);
}

/** The device's list of answers; another user's or build's are thrown away first. */
function openIndex(userId: string, db: NonNullable<ReturnType<typeof device>>): Promise<Index> {
  index ??= (async () => {
    const found = await get<Index>(INDEX, db);
    if (found?.userId === userId && found.build === build()) return found;
    await clear(db);
    return { userId, build: build(), at: {} };
  })();
  return index;
}

/** The answer as last seen, when it is in memory. */
export function peekSeen<T>(userId: string | undefined, key: string): T | undefined {
  return userId && owner === userId ? memory.get(key) as T | undefined : undefined;
}

/** The same, looking on the device too. Never rejects. */
export async function readSeen<T>(userId: string | undefined, key: string): Promise<T | undefined> {
  if (!userId) return undefined;
  belongsTo(userId);
  const db = device();
  if (memory.has(key) || !db) return memory.get(key) as T | undefined;
  const startedAt = generation;
  try {
    if (!((await openIndex(userId, db)).at[key])) return undefined;
    const value = await get<T>(key, db);
    if (generation !== startedAt) return undefined;
    if (value !== undefined && !memory.has(key)) keep(key, value);
    return memory.get(key) as T | undefined;
  } catch { return undefined; }
}

export function rememberSeen(userId: string | undefined, key: string, value: unknown): void {
  if (!userId || value === undefined) return;
  belongsTo(userId);
  keep(key, value);
  const db = device();
  const tracks = (value as { tracks?: unknown[] } | null)?.tracks;
  if (!db || (Array.isArray(tracks) && tracks.length > LONGEST_TRACK_LIST)) return;
  const startedAt = generation;
  void (async () => {
    const list = await openIndex(userId, db);
    if (generation !== startedAt) return;
    list.at[key] = Date.now();
    const keys = Object.keys(list.at);
    const old = keys.length > ON_DEVICE ? keys.sort((a, b) => list.at[a] - list.at[b]).slice(0, keys.length - ON_DEVICE + 40) : [];
    for (const gone of old) delete list.at[gone];
    await setMany([[key, value], [INDEX, list]], db);
    if (old.length) await delMany(old, db);
  })().catch(() => undefined);
}

/** The server says it is gone. */
export function forgetSeen(userId: string | undefined, key: string): void {
  if (!userId || owner !== userId) return;
  memory.delete(key);
  const db = device();
  if (!db) return;
  void openIndex(userId, db).then(async (list) => {
    delete list.at[key];
    await delMany([key], db);
  }).catch(() => undefined);
}

export function clearSeen(): void {
  memory.clear();
  early.clear();
  owner = null;
  index = null;
  generation += 1;
  const db = device();
  if (db) void clear(db).catch(() => undefined);
}

// ── Asked early ─────────────────────────────────────────────────────────────
// A page's answer asked for as its card is pressed; the page then joins it.
const EARLY_MS = 5000;
const early = new Map<string, Promise<unknown>>();

export function askEarly(key: string, load: () => Promise<unknown>): void {
  if (early.has(key)) return;
  const asked = load();
  asked.catch(() => undefined);
  early.set(key, asked);
  setTimeout(() => { if (early.get(key) === asked) early.delete(key); }, EARLY_MS);
}

export function takeEarly<T>(key: string): Promise<T> | undefined {
  const asked = early.get(key) as Promise<T> | undefined;
  early.delete(key);
  return asked;
}
