/**
 * Picking up library work after a restart (docs/archive/server-platform-m0.md M2-2:
 * "Reboot: everything comes back and the scan resumes").
 *
 * Analysis and loudness already know what is left: their work lists are the
 * tracks without features or loudness. A walk does not: files it found but
 * hadn't read yet aren't in the database. So a walk leaves its folder in the
 * system setting below while it runs and removes it only when it finishes,
 * and the next start walks the folders still listed.
 */

export const WALK_PENDING_SETTING = 'libraryWalkPending';

/** The stored list, whatever shape a bad or old value has. */
export function readPendingWalks(value: unknown): string[] {
  const list = typeof value === 'string' ? safeParse(value) : value;
  return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string' && d.length > 0) : [];
}

function safeParse(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

/** The list with `dir` added (a walk starts) or removed (it finished). */
export function withPendingWalk(value: unknown, dir: string, pending: boolean): string[] {
  const list = readPendingWalks(value).filter(d => d !== dir);
  return pending ? [...list, dir] : list;
}

/** The folders to walk again: listed and still mapped, in the order they're mapped. */
export function walksToResume(value: unknown, mappedDirs: string[]): string[] {
  const pending = new Set(readPendingWalks(value));
  return mappedDirs.filter(d => pending.has(d));
}
