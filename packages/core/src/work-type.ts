import { config } from './config.js';
import { log } from './debug.js';
import type { WorkType } from './types.js';
import { isWorkTypeMismatch } from './utils.js';

/**
 * True when `detected` is not in config.workTypes. `skipUnknown` extends that to
 * null, for sites always displaying it, where a missing badge is suspicious.
 */
export function workTypeMismatch(detected: WorkType | null, skipUnknown = false): boolean {
  const mismatch = isWorkTypeMismatch(detected, config.workTypes, skipUnknown);
  if (config.workTypes.length === 0) return mismatch;

  if (detected === null) {
    log(
      `[work-type]   workplace not detected — ${skipUnknown ? 'skipping (skipUnknown)' : 'keeping'}`,
      'debug',
    );
  } else if (mismatch) {
    log(`[work-type]   skipping (workplace="${detected}")`);
  } else {
    log(`[work-type]   keeping (workplace="${detected}")`, 'debug');
  }
  return mismatch;
}
