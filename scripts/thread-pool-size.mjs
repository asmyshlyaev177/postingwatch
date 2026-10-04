// Prints UV_THREADPOOL_SIZE for `pnpm fetcher` (`UV_THREADPOOL_SIZE=$(node …) tsx src/index.ts`).
// It has to be a process of its own: libuv reads the variable once, at first threadpool use,
// and tsx's loader triggers that before any app code runs.
import process from 'node:process';
import { getThreadPoolSize } from '../packages/core/src/thread-pool-size.ts';

process.stdout.write(getThreadPoolSize());
