import { musicEndsAt, STREAM_LEAD_SECONDS } from './gaplessHandover';

describe('musicEndsAt', () => {
  it('ends a stream after the empty first frame and the track itself, before the filler', () => {
    expect(musicEndsAt(12.028, 12, true)).toBeCloseTo(12 + STREAM_LEAD_SECONDS, 6);
  });

  it('never waits past the end of the stream, as with an MP3 whose length counts its padding', () => {
    expect(musicEndsAt(12.027912, 12.042449, true)).toBe(12.027912);
  });

  it('takes the length of an original file from the browser', () => {
    expect(musicEndsAt(200.5, 200, false)).toBe(200.5);
    expect(musicEndsAt(200.5, null, false)).toBe(200.5);
  });

  it('leaves it to `ended` when the lengths disagree or are unknown', () => {
    expect(musicEndsAt(12, 200, true)).toBeNull(); // only the first piece is there yet
    expect(musicEndsAt(200, null, true)).toBeNull();
    expect(musicEndsAt(Number.NaN, 200, true)).toBeNull();
    expect(musicEndsAt(Infinity, 200, false)).toBeNull();
  });
});
