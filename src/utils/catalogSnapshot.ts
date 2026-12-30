import { get, set } from 'idb-keyval';
import { norsonaApiRequest } from '../api/norsonaApi';
import type { PlayerState } from '../store';

type Catalog = Pick<PlayerState, 'artists' | 'albums' | 'genres'>;
interface Snapshot extends Catalog { revision: string }

// v2: artist genres were "[object Object]" when they came from provider tags
// (2026-12-01); the fix left the revision unchanged, so the key moves on.
const keyOf = (userId: string) => `aurora-catalog-v2:${userId}`;

/** The library's lists as last kept, unchecked: to show until the server says whether they still hold. */
export function readStoredCatalog(userId: string): Promise<Catalog | undefined> {
  const read = get<Snapshot>(keyOf(userId)).catch(() => undefined);
  opening = { userId, read };
  return read;
}
// Read for the first page: the check that follows takes the same lists, so
// confirming them changes nothing on screen.
let opening: { userId: string; read: Promise<Snapshot | undefined> } | null = null;

export async function loadCatalogSnapshot(userId: string, headers: Record<string, string>, signal: AbortSignal, onStored?: (catalog: Catalog) => void) {
  const key = keyOf(userId);
  const revision = async () => (await norsonaApiRequest<{ revision: string }>('/catalog/revision', headers, {
    signal, cache: 'no-store',
  })).revision;
  const read = opening?.userId === userId ? opening.read : get<Snapshot>(key).catch(() => undefined);
  opening = null;
  const [stored, initial] = await Promise.all([
    read.then((found) => {
      if (found && !signal.aborted) onStored?.(found);
      return found;
    }),
    revision().catch(() => undefined),
  ]);
  signal.throwIfAborted();
  return {
    catalog: initial && stored?.revision === initial ? stored : undefined,
    async save(catalog: Catalog) {
      if (initial && !signal.aborted && await revision() === initial && !signal.aborted) {
        await set(key, { ...catalog, revision: initial });
      }
    },
  };
}
