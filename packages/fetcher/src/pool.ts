export interface PoolLimits {
  concurrency: number;
  perSecond?: number;
}

export interface PoolContext {
  /** Which worker took the item: a pool whose workers hold state (a tab) keys it by this. */
  workerId: number;
  /** Items nobody has taken yet. */
  left: number;
  /** Lets the workers finish their item and take no more. */
  stop: () => void;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * At most `concurrency` in flight, and no more often than `perSecond`. Starts
 * are spaced rather than batched, so the rate cap holds across the whole pool.
 */
export async function runPool<T, R>(
  items: T[],
  limits: PoolLimits,
  task: (item: T, ctx: PoolContext) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  const minGapMs = limits.perSecond ? 1000 / limits.perSecond : 0;
  let next = 0;
  let nextStartAt = 0;
  let isStopped = false;
  const stop = (): void => {
    isStopped = true;
  };

  const pace = async (): Promise<void> => {
    if (minGapMs <= 0) return;
    const wait = Math.max(0, nextStartAt - Date.now());
    nextStartAt = Math.max(Date.now(), nextStartAt) + minGapMs;
    if (wait > 0) await sleep(wait);
  };

  const worker = async (workerId: number): Promise<void> => {
    while (next < items.length && !isStopped) {
      const i = next++;
      await pace();
      results[i] = await task(items[i], { workerId, left: items.length - next, stop });
    }
  };

  // Promise.all abandons the other workers mid-navigation on tabs nothing
  // awaits — the run then hangs on a stuck tab. Stop the pool and wait for it.
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(limits.concurrency, items.length) }, (_, workerId) =>
      worker(workerId).catch((err: unknown) => {
        stop();
        throw err;
      }),
    ),
  );
  const failed = settled.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  return results;
}
