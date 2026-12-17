import type { TrackInfo } from './fileSystem';

/**
 * Shuffle (Andreas, 2026-12-17). The queue is the play order: with shuffle on,
 * the upcoming tracks are mixed in the queue itself, so Next, Previous,
 * prebuffering, the Cast queue and the playback session all follow it as they
 * follow any order. Only the queue's display keeps the order tracks were
 * added in (`addedSeq`), so whatever plays seems to be picked at random from
 * the list and moves up to Now Playing.
 *
 * - Play next tracks (`playNext`) are never mixed: they play right after the
 *   current track, in order.
 * - Add to queue tracks are: they land at a random place among the mixed ones.
 * - Infinity's picks stay at the end, as they come.
 * - Shuffle off puts the upcoming tracks back in the order shown.
 */

type ShuffleEntry = Pick<TrackInfo, 'addedSeq' | 'playNext' | 'queued' | 'isInfinity'>;

let lastAddedSeq = 0;

/**
 * When an entry joined the queue, for the display order while shuffled: a
 * number that only grows, across reloads too (time-based).
 */
export function nextAddedSeq(): number {
  lastAddedSeq = Math.max(Date.now() * 1000, lastAddedSeq + 1);
  return lastAddedSeq;
}

/** Where the upcoming tracks start: after the current one (the top when nothing plays). */
function upcomingStart(currentIndex: number | null): number {
  return currentIndex === null ? 0 : currentIndex + 1;
}

/** An entry without `addedSeq` (from another device) sorts by its place in the queue. */
function displayKey(playlist: readonly ShuffleEntry[], index: number): number {
  return playlist[index]?.addedSeq ?? index;
}

function byAdded(playlist: readonly ShuffleEntry[]) {
  return (a: number, b: number) => displayKey(playlist, a) - displayKey(playlist, b) || a - b;
}

export interface UpcomingDisplay {
  /** Play next tracks, in play order: they still play next ("Playing next"). */
  playNext: number[];
  /** Add to queue tracks, as added: they play somewhere in the mix ("Added to queue"). */
  queued: number[];
  /** The rest of what was started, as added. */
  context: number[];
  /** Infinity's picks, as added. */
  infinity: number[];
}

/**
 * The upcoming tracks (queue indexes) as the display shows them while
 * shuffled: by kind, and within each kind in the order they were added.
 */
export function shuffledDisplay(playlist: readonly ShuffleEntry[], currentIndex: number | null): UpcomingDisplay {
  const playNext: number[] = [];
  const queued: number[] = [];
  const context: number[] = [];
  const infinity: number[] = [];
  for (let index = upcomingStart(currentIndex); index < playlist.length; index += 1) {
    const entry = playlist[index];
    if (entry.isInfinity) infinity.push(index);
    else if (entry.queued && entry.playNext) playNext.push(index);
    else if (entry.queued) queued.push(index);
    else context.push(index);
  }
  const sort = byAdded(playlist);
  return { playNext, queued: queued.sort(sort), context: context.sort(sort), infinity: infinity.sort(sort) };
}

/** The upcoming tracks in the order the shuffled display shows them. */
export function shuffledDisplayOrder(playlist: readonly ShuffleEntry[], currentIndex: number | null): number[] {
  const display = shuffledDisplay(playlist, currentIndex);
  return [...display.playNext, ...display.queued, ...display.context, ...display.infinity];
}

/** Fisher–Yates on a copy. */
function mixed<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Every entry gets an `addedSeq`; entries without one keep their queue order. */
export function withAddedSeq<T extends ShuffleEntry>(playlist: readonly T[]): T[] {
  if (playlist.every((entry) => entry.addedSeq !== undefined)) return [...playlist];
  return playlist.map((entry) => (entry.addedSeq !== undefined ? entry : { ...entry, addedSeq: nextAddedSeq() }));
}

/**
 * Shuffle on: the played tracks and the current one stay; Play next tracks
 * stay right after the current one, in order; the rest of the upcoming tracks
 * are mixed; Infinity's picks stay at the end.
 */
export function shuffleUpcoming<T extends ShuffleEntry>(
  playlist: readonly T[], currentIndex: number | null, random: () => number = Math.random,
): T[] {
  const all = withAddedSeq(playlist);
  const start = upcomingStart(currentIndex);
  const upcoming = all.slice(start);
  const pinned = upcoming.filter((entry) => entry.queued && entry.playNext && !entry.isInfinity);
  const pool = upcoming.filter((entry) => !(entry.queued && entry.playNext) && !entry.isInfinity);
  const infinity = upcoming.filter((entry) => entry.isInfinity);
  return [...all.slice(0, start), ...pinned, ...mixed(pool, random), ...infinity];
}

/** Shuffle off: the upcoming tracks go back in the order the display showed. */
export function unshuffleUpcoming<T extends ShuffleEntry>(playlist: readonly T[], currentIndex: number | null): T[] {
  const start = upcomingStart(currentIndex);
  return [...playlist.slice(0, start), ...shuffledDisplayOrder(playlist, currentIndex).map((index) => playlist[index])];
}

/**
 * Where tracks added with Add to queue go while shuffled: each at a random
 * place among the mixed tracks (after the Play next run, before Infinity).
 * Returns the new queue.
 */
export function insertShuffled<T extends ShuffleEntry>(
  playlist: readonly T[], currentIndex: number | null, tracks: readonly T[], random: () => number = Math.random,
): T[] {
  const out = [...playlist];
  for (const track of tracks) {
    let from = upcomingStart(currentIndex);
    while (from < out.length && out[from].queued && out[from].playNext) from += 1;
    let to = out.length;
    while (to > from && out[to - 1].isInfinity) to -= 1;
    const at = from + Math.floor(random() * (to - from + 1));
    out.splice(at, 0, track);
  }
  return out;
}

/**
 * Starting something new while shuffled: the track asked for plays first, the
 * rest are mixed behind it.
 */
export function shuffleFromStart<T extends ShuffleEntry>(
  playlist: readonly T[], startIndex: number, random: () => number = Math.random,
): T[] {
  const start = playlist[startIndex];
  if (!start) return mixed(playlist, random);
  return [start, ...mixed(playlist.filter((_, index) => index !== startIndex), random)];
}

/**
 * Repeat all at the end of a shuffled queue: everything again, mixed anew,
 * with the track that just played not first (when there is another).
 */
export function reshuffleForRepeat<T extends ShuffleEntry>(
  playlist: readonly T[], lastIndex: number | null, random: () => number = Math.random,
): T[] {
  const order = mixed(playlist, random);
  const last = lastIndex !== null ? playlist[lastIndex] : undefined;
  if (last && order.length > 1 && order[0] === last) [order[0], order[1]] = [order[1], order[0]];
  return order;
}

/**
 * A tap on an upcoming track while shuffled: it moves up to play next, so the
 * tracks mixed in before it stay upcoming instead of counting as played.
 * Returns the new queue and the index to play.
 */
export function bringUpNext<T>(playlist: readonly T[], currentIndex: number | null, index: number): { playlist: T[]; index: number } {
  const target = upcomingStart(currentIndex);
  if (currentIndex === null || index <= target) return { playlist: [...playlist], index };
  const out = [...playlist];
  const [entry] = out.splice(index, 1);
  out.splice(target, 0, entry);
  return { playlist: out, index: target };
}
