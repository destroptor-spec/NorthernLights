// The test library, made with ffmpeg. "Continuous" is one unbroken tone cut
// into tracks at exact samples: any gap, overlap or lost sample at a track
// change shows as a break in the wave. "Noise" fills its bitrate, so network
// tests move realistic amounts of data.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const CONTINUOUS = { hz: 441, rate: 44100, seconds: 12, tracks: 3 };

const tone = (seconds, start = 0) =>
  `aevalsrc='0.5*sin(2*PI*${CONTINUOUS.hz}*(n/${CONTINUOUS.rate}+${start}))':s=${CONTINUOUS.rate}:d=${seconds}`;
const noise = (seconds, gain = 0.3, rate = 44100) => `anoisesrc=d=${seconds}:c=pink:a=${gain}:r=${rate}:seed=7`;

function files() {
  const list = [];
  const add = (album, number, title, input, codec, extension) => list.push({ album, number, title, input, codec, extension });
  for (let i = 0; i < CONTINUOUS.tracks; i++) {
    const input = tone(CONTINUOUS.seconds, i * CONTINUOUS.seconds);
    add('Continuous FLAC', i + 1, `Continuous FLAC ${i + 1}`, input, ['-c:a', 'flac', '-sample_fmt', 's16'], 'flac');
    add('Continuous MP3', i + 1, `Continuous MP3 ${i + 1}`, input, ['-c:a', 'libmp3lame', '-b:a', '320k'], 'mp3');
  }
  for (let i = 1; i <= 3; i++) add('Noise', i, `Noise ${i}`, noise(300), ['-c:a', 'flac', '-ac', '2'], 'flac');
  add('Formats', 1, 'Hi-res', noise(40, 0.3, 96000), ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-ac', '2'], 'flac');
  add('Formats', 2, 'AAC file', noise(40), ['-c:a', 'aac', '-b:a', '256k', '-ac', '2'], 'm4a');
  add('Formats', 3, 'Opus file', noise(40, 0.3, 48000), ['-c:a', 'libopus', '-b:a', '128k', '-ac', '2'], 'opus');
  add('Formats', 4, 'Apple Lossless file', noise(40), ['-c:a', 'alac', '-ac', '2'], 'm4a');
  add('Formats', 5, 'AIFF file', noise(40), ['-c:a', 'pcm_s16be', '-write_id3v2', '1', '-ac', '2'], 'aiff');
  // A quarter of 16-bit's smallest step: rounded to 16 bits, nothing at all is left of it.
  add('Depth', 1, 'Quieter than 16 bits', `aevalsrc='${2 ** -17}*sin(2*PI*441*t)|${2 ** -17}*sin(2*PI*441*t)':s=96000:d=12`, ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'], 'flac');
  add('Loudness', 1, 'Loud', noise(8, 0.9), ['-c:a', 'flac', '-ac', '2'], 'flac');
  add('Loudness', 2, 'Quiet', noise(8, 0.2), ['-c:a', 'flac', '-ac', '2'], 'flac');
  for (let i = 1; i <= 4; i++) add('Pictures', i, `Picture ${i}`, tone(40, i), ['-c:a', 'flac', '-ac', '2'], 'flac');
  add('Long', 1, 'Long', noise(1500), ['-c:a', 'libmp3lame', '-b:a', '192k', '-ac', '2'], 'mp3');
  return list;
}

function picture(folder) {
  const file = path.join(folder, '..', 'cover.png');
  if (!fs.existsSync(file)) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=600x600:d=1', '-frames:v', '1', file]);
  return file;
}

export function makeMusic(folder) {
  for (const { album, number, title, input, codec, extension } of files()) {
    const file = path.join(folder, 'Norsona Harness', album, `${String(number).padStart(2, '0')} ${title}.${extension}`);
    if (fs.existsSync(file)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const partial = `${file}.part.${extension}`;
    // One album has a cover, for the notification.
    const cover = album === 'Pictures' ? ['-i', picture(folder), '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic'] : [];
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', input, ...cover, ...codec,
      '-metadata', `title=${title}`, '-metadata', 'artist=Norsona Harness', '-metadata', `album=${album}`,
      '-metadata', `track=${number}`, partial]);
    fs.renameSync(partial, file);
  }
}
