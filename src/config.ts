import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const _ollamaModel = process.env.OLLAMA_MODEL ?? 'gemma3-UNCENSORED:4b';

export const config = {
  chromeCdpUrl: process.env.CHROME_CDP_URL ?? 'http://localhost:9223',
  chromeLaunchPort: Number(process.env.CHROME_LAUNCH_PORT ?? 9223),
  /** Chrome user-data-dir used when launching. Uses a dedicated profile so
   *  jobbot can always bind --remote-debugging-port without conflicting with
   *  any running Chrome instance. Override with CHROME_USER_DATA_DIR if you
   *  want to share the real profile (close Chrome first). */
  chromeUserDataDir:
    process.env.CHROME_USER_DATA_DIR ?? path.resolve(root, 'data', 'chrome-profile'),

  ollama: {
    url: process.env.OLLAMA_URL ?? 'http://localhost:11434',
    model: _ollamaModel,
    /** Context window size passed to the model (tokens). */
    numCtx: Number(process.env.OLLAMA_NUM_CTX ?? 6000),
    /** Max characters extracted from a page in the browser — wider than maxPageChars so keyword checks cover more of the page. */
    maxExtractChars: Number(process.env.MAX_EXTRACT_CHARS ?? 60_000),
    /** Max characters of page text sent to the LLM per request (~4 chars/token, leaving room for prompt+output). */
    maxPageChars: Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 20_000),
    /** Abort LLM call if no response within this many ms. */
    timeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS ?? 120_000),
  },

  /** Ignore entries posted more than this many days ago (0 = no limit). */
  maxAgeDays: Number(process.env.MAX_AGE_DAYS ?? 7),

  /** Max detail pages to fetch per site per run. */
  maxDetailFetches: Number(process.env.MAX_DETAIL_FETCHES ?? 30),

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

  dataDir: path.resolve(root, 'data'),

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

  /** Skip the LLM if this many keywords are found in the page text (0 = always use LLM). */
  minKeywordsForAutoJob: Number(process.env.MIN_KEYWORDS_FOR_AUTO_JOB ?? 2),

  /**
   * System prompt for the relevance check. The model must reply with
   * {"isRelevant": true} or {"isRelevant": false}. Override via RELEVANCE_PROMPT.
   */
  relevancePrompt:
    process.env.RELEVANCE_PROMPT ??
    `You are screening a job posting for a frontend developer.

Decide isRelevant=true ONLY if the PRIMARY role is hands-on frontend / UI / fullstack-with-frontend-emphasis using React, Next.js, TypeScript, JavaScript, HTML/CSS, or Vue.

Decide isRelevant=false for ANY of these, even if the description mentions React/JS in passing:
- Job title contains: backend, back-end, server, infra, infrastructure, devops, sre, data, ml, machine learning, ai, qa, test, security, mobile, ios, android, manager, lead, head, director, vp, principal, staff, architect, embedded, firmware, hardware, blockchain, smart contract, solidity, golang/go, rust, java, kotlin, scala, c++, c#, .net, php, ruby, python (unless explicitly fullstack with React/TS)
- Role is primarily about: APIs, databases, microservices, system design, cloud infra, kubernetes, pipelines, ETL, model training, native mobile apps, people management, hiring, strategy
- Listing is for a different role family (designer, product manager, recruiter, sales, marketing, support)

Return ONLY: {"isRelevant": true} or {"isRelevant": false}`,

  /** Number of sites to scrape in parallel. */
  scrapeWorkers: Number(process.env.SCRAPE_WORKERS ?? 3),

  /** Number of browser tabs used in parallel when fetching detail pages per site. */
  fetchWorkers: Number(process.env.FETCH_WORKERS ?? 3),
} as const;
