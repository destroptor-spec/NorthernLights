import { allLimited } from './allLimited';

test('runs every task, at most `limit` at once, results in order', async () => {
  let running = 0;
  let most = 0;
  const task = (value: number, ms: number) => async () => {
    running++;
    most = Math.max(most, running);
    await new Promise(resolve => setTimeout(resolve, ms));
    running--;
    return value;
  };
  const results = await allLimited([task(1, 20), task(2, 5), task(3, 10), task(4, 1), task(5, 5)], 2);
  expect(results).toEqual([1, 2, 3, 4, 5]);
  expect(most).toBe(2);
});

test('keeps each result\'s type, and a failure rejects', async () => {
  const [n, s] = await allLimited([async () => 1, async () => 'two'] as const, 3);
  const sum: number = n + 1;
  const text: string = s.toUpperCase();
  expect([sum, text]).toEqual([2, 'TWO']);
  await expect(allLimited([async () => { throw new Error('no'); }], 1)).rejects.toThrow('no');
  expect(await allLimited([], 3)).toEqual([]);
});
