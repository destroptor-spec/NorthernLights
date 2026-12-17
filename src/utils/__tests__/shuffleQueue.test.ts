import {
  bringUpNext, insertShuffled, nextAddedSeq, reshuffleForRepeat, shuffleFromStart, shuffledDisplay,
  shuffledDisplayOrder, shuffleUpcoming, unshuffleUpcoming,
} from '../shuffleQueue';

type Entry = { id: string; addedSeq?: number; queued?: boolean; playNext?: boolean; isInfinity?: boolean };

/** A queue as added: seq follows the order given. */
const queue = (...ids: string[]): Entry[] => ids.map((id, index) => ({ id, addedSeq: 100 + index }));
const ids = (entries: readonly Entry[]) => entries.map((entry) => entry.id);
/** A fixed "random" that reverses Fisher–Yates' picks: deterministic, and visibly mixed. */
const zero = () => 0;

describe('shuffle mixes the queue; the display keeps the order tracks were added in', () => {
  it('shuffle on keeps the played tracks and the current one, and mixes only what comes after', () => {
    const playlist = queue('a', 'b', 'c', 'd', 'e', 'f');
    const mixed = shuffleUpcoming(playlist, 1, zero);
    expect(ids(mixed.slice(0, 2))).toEqual(['a', 'b']);
    expect(ids(mixed.slice(2)).sort()).toEqual(['c', 'd', 'e', 'f']);
    expect(ids(mixed.slice(2))).not.toEqual(['c', 'd', 'e', 'f']);
  });

  it('Play next tracks are never mixed: they stay right after the current one, in order', () => {
    const playlist: Entry[] = [
      ...queue('a'),
      { id: 'n1', addedSeq: 300, queued: true, playNext: true },
      { id: 'n2', addedSeq: 200, queued: true, playNext: true },
      ...queue('b', 'c', 'd'),
    ];
    const mixed = shuffleUpcoming(playlist, 0, zero);
    expect(ids(mixed.slice(0, 3))).toEqual(['a', 'n1', 'n2']);
  });

  it("Infinity's picks stay at the end", () => {
    const playlist: Entry[] = [...queue('a', 'b', 'c', 'd'), { id: 'i1', addedSeq: 900, isInfinity: true }];
    expect(ids(shuffleUpcoming(playlist, 0, zero)).pop()).toBe('i1');
  });

  it('the display shows the upcoming tracks: Play next, then the rest as added (queued, started, Infinity)', () => {
    const playlist: Entry[] = [
      { id: 'cur', addedSeq: 1 },
      { id: 'c3', addedSeq: 13 },
      { id: 'q2', addedSeq: 52, queued: true },
      { id: 'n', addedSeq: 60, queued: true, playNext: true },
      { id: 'c1', addedSeq: 11 },
      { id: 'i1', addedSeq: 70, isInfinity: true },
      { id: 'q1', addedSeq: 51, queued: true },
      { id: 'c2', addedSeq: 12 },
    ];
    const display = shuffledDisplay(playlist, 0);
    expect(display.playNext.map((index) => playlist[index].id)).toEqual(['n']);
    expect(display.queued.map((index) => playlist[index].id)).toEqual(['q1', 'q2']);
    expect(display.context.map((index) => playlist[index].id)).toEqual(['c1', 'c2', 'c3']);
    expect(display.infinity.map((index) => playlist[index].id)).toEqual(['i1']);
    expect(shuffledDisplayOrder(playlist, 0).map((index) => playlist[index].id)).toEqual(['n', 'q1', 'q2', 'c1', 'c2', 'c3', 'i1']);
  });

  it('shuffle off puts the upcoming tracks back in the order the display showed', () => {
    const playlist = queue('a', 'b', 'c', 'd', 'e', 'f');
    const mixed = shuffleUpcoming(playlist, 1, zero);
    expect(ids(unshuffleUpcoming(mixed, 1))).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('entries without an added number (from another device) are given one in queue order', () => {
    const playlist: Entry[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const mixed = shuffleUpcoming(playlist, null, zero);
    expect(mixed.every((entry) => typeof entry.addedSeq === 'number')).toBe(true);
    expect(ids(unshuffleUpcoming(mixed, null))).toEqual(['a', 'b', 'c']);
  });

  it('Add to queue while shuffled lands among the mixed tracks, after Play next and before Infinity', () => {
    const playlist: Entry[] = [
      ...queue('cur'),
      { id: 'n', addedSeq: 300, queued: true, playNext: true },
      ...queue('b', 'c'),
      { id: 'i1', addedSeq: 900, isInfinity: true },
    ];
    const first = insertShuffled(playlist, 0, [{ id: 'x', addedSeq: 400, queued: true }], zero);
    expect(ids(first)).toEqual(['cur', 'n', 'x', 'b', 'c', 'i1']);
    const last = insertShuffled(playlist, 0, [{ id: 'x', addedSeq: 400, queued: true }], () => 0.999);
    expect(ids(last)).toEqual(['cur', 'n', 'b', 'c', 'x', 'i1']);
  });

  it('starting something new while shuffled plays the chosen track first and mixes the rest', () => {
    const playlist = queue('a', 'b', 'c', 'd');
    const started = shuffleFromStart(playlist, 2, zero);
    expect(started[0].id).toBe('c');
    expect(ids(started.slice(1)).sort()).toEqual(['a', 'b', 'd']);
  });

  it('repeat all mixes everything anew, never starting with the track that just played', () => {
    const playlist = queue('a', 'b', 'c');
    for (const random of [zero, () => 0.5, () => 0.999]) {
      const again = reshuffleForRepeat(playlist, 2, random);
      expect(ids(again).sort()).toEqual(['a', 'b', 'c']);
      expect(again[0].id).not.toBe('c');
    }
  });

  it('a tap on an upcoming track moves it up to play next; the tracks before it stay upcoming', () => {
    const playlist = queue('a', 'b', 'c', 'd', 'e');
    const moved = bringUpNext(playlist, 1, 4);
    expect(ids(moved.playlist)).toEqual(['a', 'b', 'e', 'c', 'd']);
    expect(moved.index).toBe(2);
    expect(bringUpNext(playlist, 1, 2)).toEqual({ playlist, index: 2 });
  });

  it('added numbers only grow', () => {
    const a = nextAddedSeq();
    const b = nextAddedSeq();
    expect(b).toBeGreaterThan(a);
  });
});
