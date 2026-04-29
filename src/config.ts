import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const config = {
  chromeCdpUrl: process.env.CHROME_CDP_URL ?? 'http://localhost:9222',

  ollama: {
    url: process.env.OLLAMA_URL ?? 'http://localhost:11434',
    model: process.env.OLLAMA_MODEL ?? 'jayeshpandit2480/gemma3-UNCENSORED:4b',
  },

  smtp: {
    host: process.env.SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER ?? '',
    pass: process.env.SMTP_PASS ?? '',
  },

  notify: {
    to: process.env.NOTIFY_TO ?? '',
    from: process.env.NOTIFY_FROM ?? 'JobBot <noreply@localhost>',
  },

  cronSchedule: process.env.CRON_SCHEDULE ?? '*/15 * * * *',

  dataDir: path.resolve(root, process.env.DATA_DIR ?? 'data'),
  sitesDir: path.resolve(root, process.env.SITES_DIR ?? 'sites'),

  /** Comma-separated list of page URLs to monitor. */
  siteUrls: (process.env.SITE_URLS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  /**
   * Keywords used to filter entries — injected into every Ollama prompt.
   * An entry must match at least one keyword to be included.
   */
  keywords: (process.env.KEYWORDS ?? 'react.js,react,next.js,frontend,typescript')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
} as const;
