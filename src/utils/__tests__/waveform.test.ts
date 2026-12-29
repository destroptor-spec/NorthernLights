import { barsFor } from '../waveform';

const points = Array.from({ length: 1200 }, (_, i) => i % 256);

describe('barsFor', () => {
  it.each([360, 601, 1280, 1900, 3600, 5120])('keeps a bar 3 px wide in %i px', (width) => {
    const count = barsFor(points, width).length;
    expect(width / count).toBeGreaterThanOrEqual(3);
    expect(width / count).toBeLessThan(3.03);
  });
  it('never loses the highest point, whatever the width', () => {
    const quiet = new Array(1200).fill(10);
    for (const at of [0, 599, 1199]) {
      const song = [...quiet]; song[at] = 255;
      for (const width of [100, 360, 1000, 2500, 5000]) expect(Math.max(...barsFor(song, width))).toBe(1);
    }
  });
  it('keeps a moment at its place', () => {
    const song = new Array(1200).fill(0); song[600] = 255;
    for (const width of [300, 900, 1500]) {
      const bars = barsFor(song, width);
      expect(bars.indexOf(1) / bars.length).toBeCloseTo(0.5, 1);
    }
  });
});
