// Judges recorded sound. For one unbroken sine wave, every sample follows from
// the two before it: s[n] = 2·cos(w)·s[n-1] − s[n-2]. Where that fails, the
// wave is broken: a gap, an overlap, a lost sample or a click.

/** Places where the tone breaks: [{ at (s), length (ms), silent }]. `tolerance` allows for lossy coding. */
export function breaks(samples, { rate, channels, hz, tolerance }) {
  const k = 2 * Math.cos((2 * Math.PI * hz) / rate);
  const frames = Math.floor(samples.length / channels);
  const at = (frame) => samples[frame * channels] / 32768;
  const found = [];
  let current = null;
  for (let n = 2; n < frames; n++) {
    if (Math.abs(at(n) - (k * at(n - 1) - at(n - 2))) <= tolerance && !(at(n) === 0 && at(n - 1) === 0)) continue;
    if (current && n - current.last < rate / 50) { current.last = n; current.zeros += at(n) === 0 ? 1 : 0; continue; }
    current = { first: n, last: n, zeros: at(n) === 0 ? 1 : 0 };
    found.push(current);
  }
  return found.map(({ first, last, zeros }) => ({
    at: +(first / rate).toFixed(3), length: +(((last - first + 1) / rate) * 1000).toFixed(2), silent: zeros > (last - first) / 2,
  }));
}

/** Loudness of a stretch as plain RMS, in dB. */
export function level(samples, { rate, channels }, fromSeconds, seconds) {
  const start = Math.floor(fromSeconds * rate) * channels;
  const end = Math.min(samples.length, start + Math.floor(seconds * rate) * channels);
  let sum = 0;
  for (let i = start; i < end; i++) sum += (samples[i] / 32768) ** 2;
  return 10 * Math.log10(sum / Math.max(1, end - start));
}
