import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export const DEBUG_LOG = path.join(config.dataDir, 'debug.log');

export function debugLog(message: string): void {
  const line = `[${new Date().toLocaleString()}] ${message}\n`;
  fs.appendFileSync(DEBUG_LOG, line);
}
