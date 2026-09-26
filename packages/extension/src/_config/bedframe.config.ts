import { createBedframe } from '@bedframe/core';
import { chrome } from '../manifests/chrome';

export default createBedframe({
  browser: [chrome.browser],
  extension: {
    type: 'popup',
    manifest: [chrome],
    pages: { popup: 'src/pages/main.html' },
  },
  development: {
    template: {
      config: { framework: 'preact', language: 'typescript', packageManager: 'pnpm' },
    },
  },
});
