import { config } from './config.js';
import { log } from './debug.js';
import type { WorkType } from './types.js';
import { isWorkTypeMismatch } from './utils.js';

/**
 * True when none of `detected` is in config.workTypes. `skipUnknown` extends that to
 * none detected, for sites always displaying it, where a missing badge is suspicious.
 */
export function workTypeMismatch(detected: readonly WorkType[], skipUnknown = false): boolean {
  const mismatch = isWorkTypeMismatch(detected, config.workTypes, skipUnknown);
  if (config.workTypes.length === 0) return mismatch;

  const shown = detected.join(' or ');
  if (detected.length === 0) {
    log(
      `[work-type]   workplace not detected — ${skipUnknown ? 'skipping (skipUnknown)' : 'keeping'}`,
      'debug',
    );
  } else if (mismatch) {
    log(`[work-type]   skipping (workplace="${shown}")`);
  } else {
    log(`[work-type]   keeping (workplace="${shown}")`, 'debug');
  }
  return mismatch;
}
