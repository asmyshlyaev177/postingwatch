# JobBot

A job board monitor that scrapes configured URLs on a schedule, uses a local LLM to extract job details, and emails you new listings that match your keywords.

## How it works

```
Scheduler → Scraper → Browser (CDP) → LLM (Ollama) → Email (SMTP)
```

Each run:
1. Opens a visible Chrome/Brave window via the Chrome DevTools Protocol (CDP)
2. Navigates to each configured job board URL and extracts all links
3. Filters links to those that look like individual job postings (URL has a numeric ID and 2+ path segments)
4. Skips links already in `data/seen.json` (visited on previous runs)
5. For each unseen link: fetches the page, checks if the page text contains at least one keyword — if not, skips the LLM call entirely
6. Sends matching pages to a local Ollama model, which extracts title, company, location, posted date
7. Marks all fetched URLs as seen (whether or not they matched keywords) so they are never re-fetched
8. Sends a single email listing all new keyword-matching jobs found across all sites
9. Also emails a warning if any site redirected to a login page (auth wall)

Tabs are closed before the run starts, after it ends, and after any error, to keep the browser clean.

## Prerequisites

- **Node.js** 20+
- **Chrome or Brave** (visible, not headless) — jobbot opens it automatically if not running
- **Ollama** running locally with a model pulled (default: `gemma3-UNCENSORED:4b`)
- An **SMTP account** for outgoing email (Gmail App Password works)

## Setup

```bash
npm install
cp .env.example .env
# Edit .env — see configuration reference below
```

## Running

```bash
# Start the scheduler (runs immediately, then on CRON_SCHEDULE)
npm start

# Run once and exit — useful for testing or systemd timers
npm run run-once

# Watch mode for development
npm run dev

# Type-check only
npm run build
```

## Configuring sites

Edit `sites.json` in the project root — it's a plain JSON array of URLs:

```json
[
  "https://wellfound.com/jobs",
  "https://startup.jobs/react-jobs?remote=true&since=7d"
]
```

Add, remove, or reorder entries freely. If `sites.json` is absent, jobbot falls back to the `SITE_URLS` environment variable (comma-separated).

## Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `SITE_URLS` | — | Fallback comma-separated URLs, used only when `sites.json` is absent |
| `KEYWORDS` | `react.js,react,next.js,frontend,typescript` | Comma-separated keywords; a page must contain at least one to be sent to the LLM, and the extracted job title must also match for the job to be emailed |
| `CRON_SCHEDULE` | `*/15 * * * *` | How often to run (standard cron syntax) |
| `MAX_DETAIL_FETCHES` | `20` | Max individual job pages to visit per site per run |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server address |
| `OLLAMA_MODEL` | `gemma3-UNCENSORED:4b` | Model name (must be pulled in Ollama) |
| `OLLAMA_MAX_PAGE_CHARS` | `20000` | Page text truncation before sending to LLM |
| `OLLAMA_NUM_CTX` | `6000` | LLM context window size in tokens |
| `OLLAMA_TIMEOUT_MS` | `70000` | Abort LLM call after this many ms |
| `CHROME_CDP_URL` | `http://localhost:9222` | CDP endpoint to connect to if Chrome is already running |
| `CHROME_LAUNCH_PORT` | `9223` | Port used when jobbot launches its own Chrome |
| `CHROME_USER_DATA_DIR` | `data/chrome-profile` | Chrome profile directory used when jobbot launches Chrome |
| `SMTP_HOST` | `smtp.gmail.com` | SMTP server |
| `SMTP_PORT` | `587` | SMTP port |
| `SMTP_USER` | — | SMTP username |
| `SMTP_PASS` | — | SMTP password (for Gmail: an App Password) |
| `NOTIFY_TO` | — | Email address to send notifications to |
| `NOTIFY_FROM` | `JobBot <noreply@localhost>` | From address in sent emails |
| `DATA_DIR` | `data` | Directory for `seen.json` and debug logs |

## Source layout

```
src/
  index.ts      Entry point — parses --once flag, starts scheduler
  scheduler.ts  Cron loop; calls scraper then notifier each tick
  scraper.ts    Per-site scrape logic, auth-wall detection, keyword filtering
  browser.ts    Chrome CDP wrapper — tab management, page extraction, forEachPage
  ollama.ts     LLM client — sends page text, parses JSON response
  notifier.ts   Builds and sends the HTML/text email via SMTP
  sites.ts      Loads site URLs from sites.json (falls back to SITE_URLS env var)
  storage.ts    Reads/writes seen.json to track visited URLs
  config.ts     Typed config object derived from environment variables
  types.ts      Shared TypeScript interfaces
```

## Data files

- `data/seen.json` — flat list of all URLs visited across runs; prevents re-fetching and re-notifying
- `data/debug.log` — overwritten each run; contains full LLM inputs and outputs for inspection

## Auth walls

If a site redirects to a login page, jobbot detects it (by URL pattern and page text heuristics), skips scraping that site, and includes a warning in the next email with a link to log in manually. After you log in with the same Chrome profile, the next run will succeed.

## Adding a new site

Add its URL to `sites.json`. That's it. All sites use the same defaults (`selector: body`, `waitMs: 2000`).
