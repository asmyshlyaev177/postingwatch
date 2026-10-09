import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/** A URL, because `--import` would read a Windows path's drive letter as a scheme. */
export const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
