/** @jest-environment node */
jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('fs', () => ({ __esModule: true, default: { ...jest.requireActual('fs'), existsSync: jest.fn(() => true) } }));
jest.mock('../state', () => ({ isPathAllowed: jest.fn(async () => true), scanStatus: { isScanning: false } }));
jest.mock('../database/waveforms', () => ({ getStoredWaveform: jest.fn(), saveWaveform: jest.fn(async () => {}), getTracksWithoutWaveform: jest.fn() }));

import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import { getStoredWaveform, getTracksWithoutWaveform, saveWaveform } from '../database/waveforms';
import { backfillWaveforms, getWaveformPeaks, keepWaveform, WAVEFORM_POINTS, WAVEFORM_VERSION, WaveformBuilder, WaveformUnavailableError } from './waveform.service';

/** `level` (0–1) at each moment `at` (0–1) of a sound `samples` long. */
function sound(samples: number, level: (at: number) => number): Buffer {
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(level(i / samples) * 32767) * (i % 2 ? 1 : -1), i * 2);
  return buffer;
}
type Child = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: jest.Mock };
let children: Child[];
const settle = () => new Promise((resolve) => setImmediate(resolve));
const todo = { filePath: Buffer.from('/music/a.flac'), fileMtime: 5, current: false, peaks: null };

beforeEach(() => {
  jest.clearAllMocks();
  children = [];
  jest.mocked(fs.existsSync).mockReturnValue(true);
  jest.mocked(getStoredWaveform).mockResolvedValue(todo);
  jest.mocked(spawn).mockImplementation((() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: jest.fn() });
    children.push(child);
    return child;
  }) as never);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
const play = (child: Child) => { child.stdout.emit('data', sound(80_000, () => 0.5)); child.emit('close', 0); };

describe('WaveformBuilder', () => {
  const build = (chunks: Buffer[], points?: number) => { const b = new WaveformBuilder(); chunks.forEach((c) => b.add(c)); return b.finish(points); };

  it('puts the loud part where it is, with the highest sample and the average level', () => {
    const { peaks, levels } = build([sound(64_000, (at) => (at < 0.5 ? 0.25 : 1))], 10)!;
    expect([...peaks]).toEqual([64, 64, 64, 64, 64, 255, 255, 255, 255, 255]);
    expect([...levels]).toEqual([...peaks]); // a square wave is as loud as its peaks
  });
  it('reads the same however the stream is cut, inside a sample too', () => {
    const whole = sound(50_000, (at) => at);
    const cut = [whole.subarray(0, 1), whole.subarray(1, 4_002), whole.subarray(4_002, 4_003), whole.subarray(4_003)];
    expect(build(cut)).toEqual(build([whole]));
  });
  it('fills every point of a sound shorter than its points, and has nothing for no sound', () => {
    const { peaks } = build([sound(200, () => 1)])!;
    expect(peaks).toHaveLength(WAVEFORM_POINTS);
    expect(Math.min(...peaks)).toBe(255);
    expect(build([])).toBeNull();
  });
});

describe('getWaveformPeaks', () => {
  it('answers from the table without reading the file', async () => {
    jest.mocked(getStoredWaveform).mockResolvedValue({ ...todo, current: true, peaks: Buffer.from([1, 2]) });
    expect([...(await getWaveformPeaks('a'))!]).toEqual([1, 2]);
    expect(spawn).not.toHaveBeenCalled();
  });
  it('reads a file once for everyone asking, and stores it', async () => {
    const both = [getWaveformPeaks('a'), getWaveformPeaks('a')];
    await settle();
    expect(children).toHaveLength(1);
    play(children[0]);
    const [first, second] = await Promise.all(both);
    expect(first).toHaveLength(WAVEFORM_POINTS);
    expect(second).toBe(first);
    expect(saveWaveform).toHaveBeenCalledTimes(1);
    expect(saveWaveform).toHaveBeenCalledWith('a', WAVEFORM_VERSION, 5, expect.objectContaining({ peaks: first }));
  });
  it('reads two files at a time', async () => {
    const all = ['a', 'b', 'c'].map((id) => getWaveformPeaks(id));
    await settle();
    expect(children).toHaveLength(2);
    play(children[0]);
    await settle();
    expect(children).toHaveLength(3);
    children.slice(1).forEach(play);
    await Promise.all(all);
  });
  it('remembers a file it cannot decode', async () => {
    const answer = getWaveformPeaks('a');
    await settle();
    children[0].emit('close', 1);
    expect(await answer).toBeNull();
    expect(saveWaveform).toHaveBeenCalledWith('a', WAVEFORM_VERSION, 5, null);
  });
  it('says nothing about a file when it is away or ffmpeg does not start', async () => {
    jest.mocked(fs.existsSync).mockReturnValue(false);
    await expect(getWaveformPeaks('a')).rejects.toBeInstanceOf(WaveformUnavailableError);
    jest.mocked(fs.existsSync).mockReturnValue(true);
    const answer = getWaveformPeaks('a');
    const refused = expect(answer).rejects.toThrow('ENOENT');
    await settle();
    children[0].emit('error', new Error('spawn ffmpeg ENOENT'));
    await refused;
    expect(saveWaveform).not.toHaveBeenCalled();
  });
  it('has no answer for an unknown track', async () => {
    jest.mocked(getStoredWaveform).mockResolvedValue(null);
    expect(await getWaveformPeaks('x')).toBeUndefined();
  });
});

describe('the background work', () => {
  it('rests after each song and passes over a file that is away', async () => {
    jest.mocked(getTracksWithoutWaveform).mockResolvedValue(['a', 'b']);
    jest.mocked(fs.existsSync).mockReturnValueOnce(false);
    const pause = jest.fn(async () => {});
    const pass = backfillWaveforms(pause);
    await settle();
    play(children[0]);
    expect(await pass).toBe(1);
    expect(pause).toHaveBeenCalledTimes(2);
  });
  it('stops when ffmpeg is missing instead of failing for every track', async () => {
    jest.mocked(getTracksWithoutWaveform).mockResolvedValue(['a', 'b', 'c']);
    const pass = expect(backfillWaveforms(async () => {})).rejects.toThrow('ENOENT');
    await settle();
    children[0].emit('error', new Error('spawn ffmpeg ENOENT'));
    await pass;
    expect(children).toHaveLength(1);
  });
  it("keeps a scan's waveform only when there is none for the file yet", async () => {
    const waveform = { peaks: Buffer.alloc(1), levels: Buffer.alloc(1) };
    await keepWaveform('a', waveform);
    expect(saveWaveform).toHaveBeenCalledTimes(1);
    jest.mocked(getStoredWaveform).mockResolvedValue({ ...todo, current: true });
    await keepWaveform('a', waveform);
    await keepWaveform('a', null);
    expect(saveWaveform).toHaveBeenCalledTimes(1);
  });
});
