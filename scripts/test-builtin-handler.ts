/**
 * One-off check: fetch two known builtin.com job pages over HTTP and confirm
 * `builtinHandler.shouldSkipDetail` correctly drops the "Not Eligible" job
 * and keeps the apply-eligible one. Run via `tsx scripts/test-builtin-handler.ts`.
 */
import { builtinHandler } from '../src/handlers/builtin.js';

const cases: Array<{ url: string; expected: boolean; label: string }> = [
  {
    label: 'Not Eligible',
    url: 'https://builtin.com/job/senior-software-engineer-frontend/9377518',
    expected: true,
  },
  {
    label: 'Apply',
    url: 'https://builtin.com/job/senior-frontend-developer/9377725',
    expected: false,
  },
];

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

let failed = 0;
for (const { url, expected, label } of cases) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  const html = await res.text();
  const got = builtinHandler.shouldSkipDetail?.(html) ?? false;
  const ok = got === expected;
  if (!ok) failed++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(13)}  shouldSkipDetail=${got}  expected=${expected}  (${url})`,
  );
}

process.exit(failed === 0 ? 0 : 1);
