/** @jest-environment node */
import { warmSoundIndex } from './soundIndexWarmup.service';

const MB = 1024 * 1024;
const GB = 1024 * MB;

function database(index: { file: string | null; bytes: number; allowed: boolean } | undefined) {
  const reads: Array<[string, number]> = [];
  const query = jest.fn(async (text: string, params: any[]) => {
    if (text.includes('pg_class')) return { rows: index ? [index] : [] };
    reads.push([params[0], params[1]]);
    return { rows: [{ bytes: Math.max(0, Math.min(params[2], index!.bytes - reads.length * params[2] + params[2])) }] };
  });
  return { db: { query } as any, reads };
}

describe('warmSoundIndex', () => {
  it('reads the whole index, also its last short part', async () => {
    const { db, reads } = database({ file: 'base/1/2', bytes: 20 * MB, allowed: true });
    expect(await warmSoundIndex(db, () => 8 * GB, () => false)).toEqual({ outcome: 'read', bytes: 20 * MB });
    expect(reads).toEqual([['base/1/2', 0], ['base/1/2', 8 * MB], ['base/1/2', 16 * MB]]);
  });

  it('goes on in the next file after each gigabyte', async () => {
    const { db, reads } = database({ file: 'base/1/2', bytes: GB + MB, allowed: true });
    await warmSoundIndex(db, () => 8 * GB, () => false);
    expect(reads.at(-2)).toEqual(['base/1/2', GB - 8 * MB]);
    expect(reads.at(-1)).toEqual(['base/1/2.1', 0]);
  });

  it('leaves it when there is no index, no permission or too little memory', async () => {
    const outcome = async (index: Parameters<typeof database>[0], free = 8 * GB) => {
      const { db, reads } = database(index);
      const result = await warmSoundIndex(db, () => free, () => false);
      expect(reads).toEqual([]);
      return result.outcome;
    };
    expect(await outcome(undefined)).toBe('no-index');
    expect(await outcome({ file: 'base/1/2', bytes: 0, allowed: true })).toBe('no-index');
    expect(await outcome({ file: 'base/1/2', bytes: 300 * MB, allowed: false })).toBe('not-allowed');
    expect(await outcome({ file: 'base/1/2', bytes: 300 * MB, allowed: true }, 500 * MB)).toBe('low-memory');
  });

  it('stops between two parts when the server shuts down', async () => {
    const { db, reads } = database({ file: 'base/1/2', bytes: 80 * MB, allowed: true });
    expect(await warmSoundIndex(db, () => 8 * GB, () => reads.length === 2)).toEqual({ outcome: 'stopped' });
    expect(reads).toHaveLength(2);
  });
});
