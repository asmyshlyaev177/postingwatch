import { setMuted } from './mute.js';

// For the fetcher's Runtime.evaluate, which runs in the page's global scope.
globalThis.setMuted = setMuted;
