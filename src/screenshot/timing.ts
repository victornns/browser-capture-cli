/**
 * Small timing helpers that honour an AbortSignal.
 */

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

/** Resolves/rejects with `task`, or rejects after `ms` (TimeoutError) or on abort. */
export async function withDeadline<T>(
  task: Promise<T>,
  ms: number,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
    onAbort = () => reject(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([task, guard]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    // Avoid unhandled rejections from the losing task.
    task.catch(() => undefined);
  }
}

/** Puppeteer treats a timeout of 0 as "no timeout"; always pass at least 1ms. */
export function puppeteerTimeout(ms: number): number {
  return Math.max(1, Math.floor(ms));
}
