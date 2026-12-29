/** Bar and gap together. The width decides how many bars there are, never how wide they are. */
const BAR_PX = 3;
const FEWEST_BARS = 24;

/** The bars that fit in `width`, 0–1: each the highest point of its part of the song. */
export function barsFor(points: number[], width: number): number[] {
  const count = Math.max(FEWEST_BARS, Math.floor(width / BAR_PX));
  return Array.from({ length: count }, (_, bar) => {
    const from = Math.floor(bar * points.length / count);
    const to = Math.max(from + 1, Math.ceil((bar + 1) * points.length / count));
    let high = 0;
    for (let point = from; point < to; point++) if (points[point] > high) high = points[point];
    return high / 255;
  });
}
