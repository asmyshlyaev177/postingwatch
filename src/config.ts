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
  /**
   * System prompt for the "is this a job posting page?" check. The model must
   * reply with {"isJob": true} or {"isJob": false}. Override via JOB_PROMPT.
   */
  jobPrompt:
    process.env.JOB_PROMPT ??
    `You are given a URL and page text.
Is this page a single specific job posting? (not a job list, not a homepage, not a login page)
Return ONLY: {"isJob": true} or {"isJob": false}`,

  /**
   * System prompt for the US-eligibility check. The model must reply with
   * {"requiresUsEligibility": true|false}. Override via ELIGIBILITY_PROMPT.
   */
  eligibilityPrompt:
    process.env.ELIGIBILITY_PROMPT ??
    `You are given a URL and the full text of a job posting.
Determine if the posting REQUIRES any of the following (which would exclude non-US-citizen applicants without specific status):
- US Citizenship
- US Permanent Residency / Green Card
- US Residency for a minimum period (e.g. "must have resided in the US for the past 3 years")
- Ability to obtain or hold a US Government security clearance (e.g. Public Trust, Secret, Top Secret, TS/SCI)
- Ability to pass a US Government background investigation
- "US Persons only" / ITAR / EAR / export-control restrictions
- Authorization to work in the US without sponsorship now AND in the future (i.e. no visa sponsorship ever — this is a hard exclusion of visa holders)
- Federal contractor eligibility requirements
- Must be located in the US (only if explicitly required as eligibility, not just "remote US preferred")

Do NOT flag generic statements like "must be authorized to work in the US" alone if sponsorship is also offered, or "equal opportunity employer" boilerplate.

Return ONLY: {"requiresUsEligibility": true} if ANY of the above hard requirements are present, otherwise {"requiresUsEligibility": false}.`,

  relevancePrompt:
    process.env.RELEVANCE_PROMPT ??
    `You screen jobs for a Frontend Engineer who builds web UIs with React, Next.js, TypeScript, JavaScript, HTML, CSS, or Vue.

PROCEDURE:
1. Find the JOB TITLE (URL slug or first heading on the page).
2. If the title matches the FALSE list, answer false. Stop. Do not be lenient.
3. Only if the title clearly matches the TRUE list, answer true.
4. When uncertain, answer false.

FALSE titles (answer false even if the description mentions React, JS, or TypeScript in passing):
  Backend Engineer, Back-end Engineer, Server Engineer, API Engineer
  Software Engineer (Backend), Platform Engineer, Infrastructure Engineer
  DevOps, SRE, Site Reliability, Cloud Engineer, Systems Engineer
  Data Engineer, Data Scientist, ML Engineer, AI Engineer, Machine Learning
  QA Engineer, Test Engineer, Automation Engineer, SDET
  Security Engineer, Penetration Tester
  iOS Engineer, Android Engineer, Native Mobile Engineer, Flutter Engineer
  Embedded, Firmware, Hardware, Robotics
  Blockchain, Smart Contract, Solidity, Web3
  Engineering Manager, Tech Lead, Team Lead, Head of, Director, VP, CTO
  Architect (unless "Frontend Architect")
  UX Designer, UI Designer, Product Designer, Visual Designer, Graphic Designer (pure design, NOT coding)
  Product Manager, Recruiter, Sales, Marketing, Support
  Go / Golang / Rust / Java / Kotlin / Scala / C++ / C# / .NET / PHP / Ruby / Python Engineer
    (UNLESS the title also says "Fullstack" or "Frontend")

TRUE titles:
  Frontend Engineer, Front-end Engineer, Front End Developer, UI Engineer, Web Developer
  React Engineer, React Developer, Next.js Engineer, TypeScript Engineer, JavaScript Engineer
  Fullstack Engineer / Full-stack Developer (only if React/TS/Next.js appears anywhere)
  Frontend Architect, Frontend Lead (IC, not management)
  Combo titles where "Developer" / "Engineer" appears alongside another word:
    "Web Designer / Web Developer", "Designer-Developer", "Frontend Developer / Designer"
    → treat as Web Developer (TRUE) when the description mentions HTML/CSS/JS coding work

EXAMPLES:
  "Backend Engineer at Acme" → {"isRelevant": false}
  "Lead Mobile Engineer" → {"isRelevant": false}
  "Senior Go Engineer" → {"isRelevant": false}
  "Engineering Manager, Web Platform" → {"isRelevant": false}
  "Engineering Manager, Infrastructure" → {"isRelevant": false}
  "Data Scientist (uses TypeScript dashboards)" → {"isRelevant": false}
  "iOS Engineer (React Native experience)" → {"isRelevant": false}
  "VoIP Engineer" → {"isRelevant": false}
  "UX Designer" → {"isRelevant": false}
  "Product Designer" → {"isRelevant": false}
  "Frontend Engineer" → {"isRelevant": true}
  "Senior React Developer" → {"isRelevant": true}
  "Fullstack Engineer (React + Node)" → {"isRelevant": true}
  "Web Designer / Web Developer" → {"isRelevant": true}

Return ONLY one of: {"isRelevant": true} or {"isRelevant": false}. No prose.`,

  /** Number of sites to scrape in parallel. */
  scrapeWorkers: Number(process.env.SCRAPE_WORKERS ?? 3),

  /** Number of browser tabs used in parallel when fetching detail pages per site. */
  fetchWorkers: Number(process.env.FETCH_WORKERS ?? 3),
} as const;
