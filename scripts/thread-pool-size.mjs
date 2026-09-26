// 6 on machines with >=8 logical CPUs, else libuv's default 4. Used as
//   UV_THREADPOOL_SIZE=$(node ../../scripts/thread-pool-size.mjs) tsx src/index.ts
// and it must be its own process: libuv reads the variable once, at first
// threadpool use, which tsx's loader triggers before app code runs.
import { availableParallelism } from 'node:os';

process.stdout.write(availableParallelism() >= 8 ? '6' : '4');
