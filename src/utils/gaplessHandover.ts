/**
 * When to start the next song so an album plays without a gap in the browser.
 *
 * Waiting for the `ended` event left 28 to 30 ms of silence on streams and 11
 * to 13 ms on original files. Norsona's streams are AAC, which puts one empty
 * frame before the music and fills the last frame up with silence. Neither can
 * be said in MPEG-TS, but the track's real length tells where the music stops.
 */

/** The empty AAC frame before the music: 1,024 samples, at 44.1 or 48 kHz. */
export const STREAM_LEAD_SECONDS = 0.0225;
/** What Chrome needs from play() to the first sound of a loaded song, give or take 10 ms. */
export const START_TAKES_SECONDS = 0.002;
/** The ending song's last moment, faded in case the next one is early. */
export const ENDING_FADE_SECONDS = 0.008;
/** More than this between the track's length and the element's: one of them is wrong. */
const LONGEST_FILLER_SECONDS = 0.15;

/**
 * Where on the playing element's clock the music ends, or null when that can't
 * be known and `ended` has to do.
 */
export function musicEndsAt(elementSeconds: number, trackSeconds: number | null | undefined, stream: boolean): number | null {
  if (!Number.isFinite(elementSeconds) || elementSeconds <= 0) return null;
  if (!stream) return elementSeconds; // the browser knows the length of a file
  if (!trackSeconds || !Number.isFinite(trackSeconds)) return null;
  if (Math.abs(elementSeconds - trackSeconds) > LONGEST_FILLER_SECONDS) return null;
  // An MP3's length counts its own padding, which the stream no longer has.
  return Math.min(trackSeconds + STREAM_LEAD_SECONDS, elementSeconds);
}
