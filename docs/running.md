# Running PostingWatch

## Commands

```bash
pnpm start          # the API + classifier worker, serving the dashboard (http://127.0.0.1:1356)
pnpm start --open   # the same, then opens the dashboard in the default browser
pnpm fetcher        # one fetch: walk every board, submit to the API, exit
pnpm api            # the same API, without the setup steps `pnpm start` runs first
pnpm dashboard      # rebuild the dashboard bundle; the running API serves it on the next reload
pnpm start-browser [url…]  # the scraping browser, each URL in a tab, to log into a board by hand
pnpm extension      # build the LinkedIn extension into packages/extension/dist/chrome
pnpm backup         # a verified snapshot of the store into data/backups (--keep N, default 2)
pnpm restore <file> # put a snapshot back, with the API stopped
pnpm shortcut       # a PostingWatch shortcut that runs pnpm start --open: the desktop, or Linux's app menu

pnpm test           # unit + handler + API tests
pnpm test:install   # install.sh and install.ps1 on fresh Linux, macOS and Windows desktops in VMs; POSTINGWATCH_VM_GUI=1 shows them (tests/install/CLAUDE.md)
pnpm build          # type-check, build the dashboard, and bundle PostingWatch into dist/postingwatch.mjs
pnpm typecheck      # type-check every package
pnpm --filter @postingwatch/llm-bench eval:run   # the LLM prompt benches (needs a model)
```

`pnpm start` first does what a fresh clone lacks: uv and the sidecar's packages, and a PostingWatch or dashboard build older than its sources. It runs PostingWatch from that build, `dist/postingwatch.mjs`. Then it runs the API in the same terminal, which writes `settings.jsonc` when there is none. When an API already answers on its address, it says so and leaves that one running. Never run two: each API runs a classifier worker, so a second API on the same store refuses to start and names the first one's pid. With the portless switch on under Settings → Advanced, the dashboard is also at `http://postingwatch.localhost:1355`, through a [portless](https://portless.sh) proxy. The API must be up before a fetch: `pnpm fetcher` opens a run on it first and exits with an error when nothing answers.

`pnpm start` is an ordinary process that stays in the foreground, so systemd or another service manager can run it. Without `--open` it opens no page.

Plain Node runs the same commands from that build, with no tsx: `node dist/postingwatch.mjs start --open`, or `api`, `fetcher`, `browser [url…]`, `shortcut`. Unlike `pnpm start`, it does not rebuild first. It runs inside the checkout, which holds the settings, `data/`, the dashboard build and the browser sidecar, and loads `better-sqlite3` and `node-notifier` from `node_modules`.

With `BROWSER_CONTAINER` at `off` on Windows and macOS, the two browsers a fetch drives open side by side on the screen that shows PostingWatch's terminal. Move or resize them, and the next fetch opens them where you left them, unless that screen has been unplugged since.

## How a posting is judged

```
pnpm fetcher   →  browser (CDP) → handlers → facts  ──POST──▶  API queue
                                                                  │
                                              classifier worker: keyword, work
                                              type, location, dedup, LLM gates
                                                                  │
                                                     email / Telegram digest
                                                                  │
                                                     dashboard (same server)
```

The fetcher checks that the API is up, walks every job site in the settings (three at a time), asks the API which links are new, fetches the newest of those (`MAX_DETAIL_FETCHES`, 160 per site), and submits what the site's handler parsed out of each: title, company, date, description, location, work type. It decides nothing. The API's worker takes each posting through the gates in order: the URL and title checks, the work-type and location policy, a fingerprint match against every page seen before, then the LLM gates — is this a job page, is it remote, does it fall into one of the areas you want, does it require citizenship or a language you don't speak, is the stated pay below your floor. A posting whose text fingerprints like one already on record is not a new job: it becomes another address of that job. Once the queue has been quiet for a moment, everything that passed goes out in one message.

Two things are deliberately not drops. A job whose employer hires only in places out of reach is withheld from the email but shown in the dashboard as "Hires only in …", so you can still look at them. And a gate the model leaves unclear keeps the job. A posting the model never answers for is tried three times and then listed under Dropped with an error. With no model set, or none answering, postings wait in the queue instead.

Every posting also gets a "likely ghost" verdict, which guesses that no live vacancy stands behind it. The verdict is read off cheap signals:

- It closed within three days of going up. The fetcher looks at notified LinkedIn postings again after each run, and the extension reports a closed posting it opens.
- The poster hires for someone else: a board or an agency relaying the role.
- The posting says it was reposted.
- It was posted 30 or more days before PostingWatch saw it.
- It says it is not a live vacancy.
- LinkedIn's posting generator wrote it.
- The same company listed the same role on the same site days earlier. This signal never makes a likely ghost alone.
- The posting came back under a new address. Twice makes a likely ghost by itself.

A likely ghost carries a chip in the dashboard and shows under its own Ghost tab as well as its status tab. It is a warning rather than a filter, so the job keeps its status unless `GHOST_AS_DROPPED` is on.

Boards that need more than a link scrape have their own handler in `packages/fetcher/src/handlers/`, including a Google sweep that queries `site:lever.co "Frontend" after:<date>` across the ATS domains and feeds the results back through the same pipeline.

## Data files

- `data/postingwatch.db` — the SQLite store: every posting the classifier saw, with its facts and verdict (`jobs`), and every URL ever listed with its fingerprint and the job it belongs to (`urls`), so a job is never re-fetched or re-notified.
- `data/backups/postingwatch-<stamp>.db.gz` — the verified snapshots, two kept.
- `data/api-<timestamp>.log`, `data/fetch-<timestamp>.log` — one NDJSON record per event, for debugging. The dashboard reads the database, not these.
- `data/browser-profile/`, `data/google-profile-*/` — the profiles of the browser on your desktop. The Google ones are throwaway; the main one holds your logins. The container's browser keeps its own in `data/container-profiles/`, or in the Podman volume `postingwatch-profiles` on macOS and Windows.
- `data/site-health.json` — the fetcher's per-site link-parsing streaks. The ATS board registry is the database's `ats_boards` table; an `ats-boards.json` from before is read once on the first start and can then be deleted.
- `data/extensions/` — unpacked extensions, from `pnpm install-extensions`.

## Backups

The API takes a snapshot of `data/postingwatch.db` into `data/backups/` once a day: at start when the newest archive is a day old, then every 24 hours. It keeps the two newest. `pnpm backup` takes one now, and `--keep N` changes how many stay. An archive is a `VACUUM INTO` copy, one consistent read of the live file taken without stopping the API, that passed `integrity_check` and holds at least as many jobs and URLs as the source, then gzipped. The live file gets its own integrity check before anything older is pruned. A copy that fails is deleted and the run exits 1.

To restore, stop the API first, because the file it holds open would not be the one restored, then:

```bash
pnpm restore data/backups/postingwatch-20260919-120000.db.gz
```

The archive is unpacked and verified before anything is touched, and the previous database is kept beside it as `postingwatch.db.replaced-<stamp>`, WAL included.

The store also looks after itself. An API start rebuilds the file with `VACUUM` and empties its WAL when the last rebuild is 3 days old. On a large store that takes a while, and the dashboard shows "Starting PostingWatch…" until it is done. The daily pass forgets URLs not listed for `SEEN_TTL_DAYS` and the jobs that leaves without an address, then hands the freed pages back through SQLite's incremental auto-vacuum. The file still grows with the jobs on record, each keeping its page text, until `SEEN_TTL_DAYS` (90 by default, 0 for ten times `MAX_AGE_DAYS`) starts pruning them.

## Login walls and broken boards

A site that redirects to a login page is detected, skipped, and reported in the digest when the fetch ends, with a link to sign in. The dashboard's Site health dialog lists it under Walled listings until a fetch gets past the wall. Each line has a button that opens the board in the scraping browser; log in once, close the browser, and the next fetch works (`pnpm start-browser <url>` does the same from a terminal).

A board that changes its markup breaks more quietly: the page loads, the fetch succeeds, and the handler parses zero links every time. Two consecutive zero-link fetches flag the site in the dashboard — measured against the run logs, no healthy site ever went two runs without a job link.

## The AI model is not answering

A job the model gives no answer for (a timeout, an error) is tried three times, 30 s apart (`LLM_RETRY_MS`), then marked failed. When two jobs in a row get no answer, or OpenRouter refuses the model outright (a mistyped model name, a rejected key, no credit left), the model counts as down: the fetch run started from the dashboard stops, those jobs go back to the queue, and the dashboard shows an alert with the last error. Pick another model in Settings, check it with Test connection (one request of a few tokens, nothing saved), save it, and press Run; the new run resumes classification. A fetch started from a terminal is not stopped, and its postings wait in the queue.

## Optional browser extensions

For the browser PostingWatch searches with, on your desktop:

- [WebRTC Leak Prevent](https://chromewebstore.google.com/detail/webrtc-leak-prevent/eiadekoaikejlgdbkbdfeijglgfdalml)
- [Fingerprint Spoofer](https://chromewebstore.google.com/detail/fingerprint-spoofer/facgnnelgcipeopfbjcajpaibhhdjgcp)
