/**
 * In-memory job queue with bounded concurrency.
 *
 * - results keep the input order, whatever the completion order;
 * - workers stop taking jobs when `signal` aborts or `canStart()` returns false
 *   (unstarted jobs are left `undefined`);
 * - an error thrown by a job (e.g. a user abort) stops dispatching; the queue waits for the
 *   jobs in flight to settle and then rethrows the first error.
 */
export async function runQueue<T, R>(
  items: readonly T[],
  options: { concurrency: number; signal?: AbortSignal; canStart?: () => boolean },
  worker: (item: T, index: number) => Promise<R>
): Promise<Array<R | undefined>> {
  const results = new Array<R | undefined>(items.length).fill(undefined);
  let next = 0;
  let failure: { error: unknown } | undefined;

  const loop = async () => {
    while (!failure) {
      if (options.signal?.aborted || (options.canStart && !options.canStart())) return;
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index]!, index);
      } catch (error) {
        failure ??= { error };
        return;
      }
    }
  };

  const workers = Math.max(1, Math.min(options.concurrency, items.length));
  await Promise.all(Array.from({ length: workers }, loop));
  if (failure) throw failure.error;
  return results;
}
