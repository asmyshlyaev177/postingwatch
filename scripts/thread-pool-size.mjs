// Preloaded by `pnpm fetcher`, ahead of tsx: libuv reads UV_THREADPOOL_SIZE once, at first threadpool
// use, and tsx's loader triggers that before any app code runs.
import process from 'node:process';
import { getThreadPoolSize } from '../packages/core/src/thread-pool-size.ts';

process.env.UV_THREADPOOL_SIZE = getThreadPoolSize();
