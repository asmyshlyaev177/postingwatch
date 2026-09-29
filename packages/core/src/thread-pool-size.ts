import { availableParallelism } from 'node:os';

// Plain enough for Node to run without tsx: scripts/thread-pool-size.mjs imports it as it is.

/** UV_THREADPOOL_SIZE for a fetch run: 6 on machines with >=8 logical CPUs, else libuv's default 4. */
export const getThreadPoolSize = (): string => (availableParallelism() >= 8 ? '6' : '4');
