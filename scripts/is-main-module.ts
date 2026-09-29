import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** True when the module at `moduleUrl` is the script Node was asked to run. Node names a module by
 *  its real path, while argv[1] keeps any symlink or junction the script was run through. */
export function isMainModule(
  moduleUrl: string,
  entry: string | undefined = process.argv[1],
): boolean {
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fileURLToPath(moduleUrl);
  } catch {
    // No such file: the entry was something else, such as code passed with -e.
    return false;
  }
}
