// Prints UV_THREADPOOL_SIZE for `pnpm fetcher`:
//   UV_THREADPOOL_SIZE=$(node ../../scripts/thread-pool-size.mjs) tsx src/index.ts
// and it must be its own process: libuv reads the variable once, at first
// threadpool use, which tsx's loader triggers before app code runs.
import { getThreadPoolSize } from '../packages/core/src/thread-pool-size.ts';

process.stdout.write(getThreadPoolSize());
