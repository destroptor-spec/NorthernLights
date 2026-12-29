import { spawn } from 'child_process';
import fs from 'fs';
import { getStoredWaveform, getTracksWithoutWaveform, saveWaveform } from '../database/waveforms';
import { isShuttingDown, trackChild } from '../shutdown';
import { isPathAllowed, scanStatus } from '../state';

// The player bar's waveform: made once from the file, stored, and sent as a
// short list of heights. The player used to download and decode the whole
// original file for it, on every play.

/** Raise it when the numbers change meaning: every track is then made again. */
export const WAVEFORM_VERSION = 1;
/** Enough for a bar 3,600 px wide at 3 px each. Clients take what fits their width. */
export const WAVEFORM_POINTS = 1200;

/** Plenty for the outline of a song, and quick: 0.2 s for five minutes of FLAC. */
export const WAVEFORM_SAMPLE_RATE = 8000;
const BLOCK = 64; // samples, 8 ms
const TIMEOUT_MS = 120_000;
/** Songs asked for by players at one time; the background work is one more. */
const MAX_AT_ONCE = 2;

export interface Waveform {
  /** The highest sample in each part of the song, 0–255. */
  peaks: Buffer;
  /** The average level (RMS) in each part, 0–255. Stored for a later look, not sent yet. */
  levels: Buffer;
}

/** Collects 16-bit mono sound as it streams past, whatever its length. */
export class WaveformBuilder {
  private highs: number[] = [];
  private squares: number[] = [];
  private high = 0;
  private square = 0;
  private filled = 0;
  private odd: number | null = null;

  add(chunk: Buffer): void {
    let at = 0;
    if (this.odd !== null && chunk.length > 0) {
      this.sample(((chunk[0] << 8 | this.odd) << 16) >> 16);
      this.odd = null;
      at = 1;
    }
    for (; at + 1 < chunk.length; at += 2) this.sample(chunk.readInt16LE(at));
    if (at < chunk.length) this.odd = chunk[at];
  }

  private sample(value: number): void {
    const size = value < 0 ? -value : value;
    if (size > this.high) this.high = size;
    this.square += value * value;
    if (++this.filled === BLOCK) this.endBlock();
  }

  private endBlock(): void {
    this.highs.push(this.high);
    this.squares.push(this.square / this.filled);
    this.high = this.square = this.filled = 0;
  }

  /** Null when there was no sound to read. */
  finish(points = WAVEFORM_POINTS): Waveform | null {
    if (this.filled > 0) this.endBlock();
    const blocks = this.highs.length;
    if (blocks === 0) return null;
    const peaks = Buffer.alloc(points);
    const levels = Buffer.alloc(points);
    for (let point = 0; point < points; point++) {
      const from = Math.floor(point * blocks / points);
      const to = Math.max(from + 1, Math.floor((point + 1) * blocks / points));
      let high = 0;
      let square = 0;
      for (let block = from; block < to; block++) {
        if (this.highs[block] > high) high = this.highs[block];
        square += this.squares[block];
      }
      peaks[point] = Math.min(255, Math.round(high / 32768 * 255));
      levels[point] = Math.min(255, Math.round(Math.sqrt(square / (to - from)) / 32768 * 255));
    }
    return { peaks, levels };
  }
}

/** Reads the file's sound. Null when it can't be decoded; rejects when ffmpeg itself doesn't start. */
export function readWaveform(filePath: string): Promise<Waveform | null> {
  return new Promise((resolve, reject) => {
    const builder = new WaveformBuilder();
    let problem = '';
    const child = trackChild(spawn('ffmpeg', [
      '-hide_banner', '-nostats', '-nostdin', '-v', 'error', '-threads', '1', '-i', filePath,
      '-map', '0:a:0', '-ac', '1', '-ar', String(WAVEFORM_SAMPLE_RATE), '-f', 's16le', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] }));
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => builder.add(chunk));
    child.stderr.on('data', (chunk: Buffer) => { problem = (problem + chunk).slice(-1000); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const waveform = code === 0 ? builder.finish() : null;
      if (!waveform && !isShuttingDown()) console.warn('[Waveform] Could not read', filePath, problem.trim() || `(exit ${code})`);
      resolve(waveform);
    });
  });
}

let working = 0;
const queue: Array<() => void> = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (working >= MAX_AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve));
  else working++;
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next(); // takes over this place
    else working--;
  }
}

/** Not there now (a disk that isn't mounted), so no answer is kept. */
export class WaveformUnavailableError extends Error {}

const making = new Map<string, Promise<Buffer | null>>();

/**
 * The track's peaks: stored, or made now (well under a second for a song).
 * Null when its file has no readable sound; undefined for no such track.
 */
export async function getWaveformPeaks(trackId: string, background = false): Promise<Buffer | null | undefined> {
  const stored = await getStoredWaveform(trackId, WAVEFORM_VERSION);
  if (!stored) return undefined;
  if (stored.current) return stored.peaks;

  const already = making.get(trackId);
  if (already) return already;
  const make = async () => {
    if (!fs.existsSync(stored.filePath) || !(await isPathAllowed(stored.filePath))) throw new WaveformUnavailableError();
    const waveform = await readWaveform(stored.filePath.toString('utf8'));
    // A read the shutdown cut short says nothing about the file.
    if (!waveform && isShuttingDown()) throw new WaveformUnavailableError();
    await saveWaveform(trackId, WAVEFORM_VERSION, stored.fileMtime, waveform);
    return waveform?.peaks ?? null;
  };
  const made = (background ? make() : inTurn(make)).finally(() => making.delete(trackId));
  making.set(trackId, made);
  return made;
}

/** The waveform a loudness measurement read along the way (a scan's new songs). */
export async function keepWaveform(trackId: string, waveform: Waveform | null): Promise<void> {
  const stored = waveform && await getStoredWaveform(trackId, WAVEFORM_VERSION);
  if (stored && !stored.current) await saveWaveform(trackId, WAVEFORM_VERSION, stored.fileMtime, waveform);
}

// ─── The rest of the library, in the background ───────────────────────

/** After each song it rests as long as the song took, so it uses half of one CPU core at most. */
const SHORTEST_REST_MS = 20;
const SCAN_CHECK_MS = 10_000;
const rest = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

/** One pass over the tracks without a current waveform; resolves with the number made. */
export async function backfillWaveforms(pause: (ms: number) => Promise<void> = rest): Promise<number> {
  const ids = await getTracksWithoutWaveform(WAVEFORM_VERSION);
  if (ids.length === 0) return 0;
  const started = Date.now();
  let done = 0;
  console.log(`[Waveform] Making ${ids.length} waveforms in the background`);
  for (const id of ids) {
    while (scanStatus.isScanning && !isShuttingDown()) await pause(SCAN_CHECK_MS);
    if (isShuttingDown()) return done;
    const began = Date.now();
    try {
      await getWaveformPeaks(id, true);
      done++;
    } catch (error) {
      // Anything else (no database, no ffmpeg) would fail for every track: the next start or scan goes on.
      if (!(error instanceof WaveformUnavailableError)) throw error;
    }
    await pause(Math.max(SHORTEST_REST_MS, Date.now() - began));
  }
  console.log(`[Waveform] Made ${done} of ${ids.length} in ${Math.round((Date.now() - started) / 60_000)} min`);
  return done;
}

let running = false;
let again = false;

/** After start and after a scan with new files. A restart goes on where it was: what is stored is done. */
export function scheduleWaveformBackfill(): void {
  if (running) { again = true; return; }
  running = true;
  void (async () => {
    do {
      again = false;
      await backfillWaveforms();
    } while (again && !isShuttingDown());
  })().catch((error) => console.error('[Waveform] Background work stopped (non-fatal):', error?.message || error))
    .finally(() => { running = false; });
}
