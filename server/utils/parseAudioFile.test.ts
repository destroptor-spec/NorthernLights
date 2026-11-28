/** @jest-environment node */
const tokenizer = { fileInfo: { path: '', size: 10 }, close: jest.fn(async () => {}) };
jest.mock('music-metadata', () => ({
  parseFile: jest.fn(async () => ({ via: 'parseFile' })),
  parseFromTokenizer: jest.fn(async (t: { fileInfo: { path: string } }) => ({ via: 'tokenizer', path: t.fileInfo.path })),
}), { virtual: true });
jest.mock('strtok3', () => ({
  fromFile: jest.fn(async (p: string) => { tokenizer.fileInfo.path = p; return tokenizer; }),
}), { virtual: true });

import * as mm from 'music-metadata';
import { parseAudioFile } from './parseAudioFile';

const { fromFile } = jest.requireMock('strtok3') as { fromFile: jest.Mock };

beforeEach(() => jest.clearAllMocks());

it('reads .aiff and .aifc files as .aif, the AIFF extension music-metadata matches', async () => {
  await expect(parseAudioFile('/music/Comp/01 – Ø.AIFF', { duration: true })).resolves.toEqual({ via: 'tokenizer', path: '/music/Comp/01 – Ø.aif' });
  expect(fromFile).toHaveBeenCalledWith('/music/Comp/01 – Ø.AIFF');
  expect(mm.parseFromTokenizer).toHaveBeenCalledWith(tokenizer, { duration: true });
  await expect(parseAudioFile('/music/b.aifc')).resolves.toEqual({ via: 'tokenizer', path: '/music/b.aif' });
  expect(tokenizer.close).toHaveBeenCalledTimes(2);
});

it('closes the file when parsing fails', async () => {
  jest.mocked(mm.parseFromTokenizer).mockRejectedValueOnce(new Error('bad chunk'));
  await expect(parseAudioFile('/music/c.aiff')).rejects.toThrow('bad chunk');
  expect(tokenizer.close).toHaveBeenCalledTimes(1);
});

it('leaves every other format to parseFile', async () => {
  for (const file of ['/music/a.flac', '/music/a.aif', '/music/a.opus', '/music/aiff.mp3']) {
    await expect(parseAudioFile(file, { skipCovers: true })).resolves.toEqual({ via: 'parseFile' });
    expect(mm.parseFile).toHaveBeenLastCalledWith(file, { skipCovers: true });
  }
  expect(fromFile).not.toHaveBeenCalled();
});
