import fs from 'node:fs';
import { parse as parseJsonc } from 'jsonc-parser';
import type { ParseError } from 'jsonc-parser';

// No relative import: vite.config.ts loads this through Node, which resolves `./x.js` literally.

export interface SettingsFileRead {
  values: Record<string, unknown>;
  parses: boolean;
}

/** settings.jsonc as it stands; `parses` is false on a syntax error, when the values
 *  are jsonc-parser's best reading of it. */
export function readSettingsFile(file: string): SettingsFileRead {
  if (!fs.existsSync(file)) return { values: {}, parses: true };
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(fs.readFileSync(file, 'utf8'), errors, {
    allowTrailingComma: true,
  });
  const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  return {
    values: isObject ? (parsed as Record<string, unknown>) : {},
    parses: errors.length === 0,
  };
}
