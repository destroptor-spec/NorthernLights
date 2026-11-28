import * as mm from 'music-metadata';

/**
 * `.aiff` and `.aifc`: music-metadata 11 lists its AIFF extensions as
 * ['.aif', 'aiff', 'aifc'] (a dot on the first only), so it doesn't know
 * these by name and guesses from the content. That guess is right
 * ('audio/aiff'), but under tsx its `content-type` import has no default
 * export (a CommonJS module marked __esModule), so the guessed type is
 * thrown away and the file fails: "Guessed MIME-type not supported".
 */
const UNMATCHED_AIFF_EXTENSION = /\.(aiff|aifc)$/i;

type Tokenizer = Parameters<typeof mm.parseFromTokenizer>[0];
interface StrtokNode { fromFile(path: string): Promise<Tokenizer> }

/**
 * `mm.parseFile`, also for `.aiff` / `.aifc` files. Those are read through
 * the same random-access file reader, named `.aif` (the AIFF extension
 * music-metadata does match), so tags in a chunk after the audio are
 * reached without reading the audio. Use this instead of `mm.parseFile`.
 */
export async function parseAudioFile(filePath: string, options?: mm.IOptions): Promise<mm.IAudioMetadata> {
  if (!UNMATCHED_AIFF_EXTENSION.test(filePath)) return mm.parseFile(filePath, options);
  // strtok3 (music-metadata's own file reader) is ESM-only: loaded when needed.
  // Typed by hand: with "bundler" resolution TypeScript sees its browser build,
  // which has no fromFile; Node loads the full one.
  const { fromFile } = await import('strtok3') as unknown as StrtokNode;
  const tokenizer = await fromFile(filePath);
  try {
    // Only used to pick the parser by extension.
    tokenizer.fileInfo.path = filePath.replace(UNMATCHED_AIFF_EXTENSION, '.aif');
    return await mm.parseFromTokenizer(tokenizer, options);
  } finally {
    await tokenizer.close();
  }
}
