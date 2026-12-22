/**
 * Like Promise.all over tasks, but at most `limit` run at once; results keep the tasks' order and
 * types. For a page that asks the database many things together: each big query may run as a
 * parallel plan with its own shared memory, and many at once can run Postgres out of /dev/shm
 * (64 MB in a container by default).
 */
export async function allLimited<T extends readonly (() => Promise<unknown>)[]>(
  tasks: T,
  limit: number,
): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const results: unknown[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const at = next++;
      results[at] = await tasks[at]();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker));
  return results as { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };
}
