import type { Manifest } from '@bedframe/core';
import pkg from '../../package.json';

// Every LinkedIn page, not only /jobs/: the jobs list is reached by in-page
// navigation from the feed, which injects nothing.
const LINKEDIN = ['*://*.linkedin.com/*'];

export const baseManifest = {
  name: 'jobbot',
  version: pkg.version,
  manifest_version: 3,
  description: pkg.description,
  action: { default_title: 'jobbot', default_popup: 'pages/main.html' },
  background: { service_worker: 'scripts/service-worker.ts', type: 'module' },
  content_scripts: [{ js: ['scripts/content.ts'], matches: LINKEDIN, run_at: 'document_idle' }],
  // The API, wherever `pnpm start` (portless) or `pnpm api` (3001) put it: the
  // service worker reaches it by host permission rather than CORS.
  host_permissions: ['http://localhost/*', 'http://127.0.0.1/*', 'http://*.localhost/*'],
  permissions: ['storage', 'alarms'],
} satisfies Manifest;
