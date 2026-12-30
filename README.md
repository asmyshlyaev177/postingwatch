# PostingWatch

A job-board monitor in three parts. A **fetcher** walks a list of boards in a real browser and submits every posting it finds. A **classifier API** queues those postings, puts each through a chain of filters — keyword, work type, location, dedup, then an LLM for the judgement calls — and emails or Telegrams the handful that survive. A **dashboard**, served by the API, shows what was dropped and why, and the text saved for each posting. A browser extension sends the posting you open on LinkedIn to the same API.

`AGENTS.md` covers the internals: the package layout, the facts contract and the conventions, with a `CLAUDE.md` beside each module for the rest — LLM routes and storage under `packages/core/src/`, site handlers under `packages/fetcher/src/handlers/`.

## How it works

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

The fetcher checks that the API is up, walks every job site in the settings (three at a time), asks the API which links are new, fetches the newest of those (50 per site), and submits what the site's handler parsed out of each: title, company, date, description, location, work type. It decides nothing. The API's worker takes each posting through the gates in order: the URL and title checks, the work-type and location policy, a fingerprint match against every page seen before, then the LLM gates — is this a job page, is it remote, does it fall into one of the areas you want, does it require citizenship or a language you don't speak, is the stated pay below your floor. A posting whose text fingerprints like one already on record is not a new job: it becomes another address of that job. Once the queue has been quiet for a moment, everything that passed goes out in one email.

Two things are deliberately not drops. A job whose employer hires only in places out of reach is withheld from the email but shown in the dashboard under a "geo" badge, since those are the ones worth eyeballing. And every gate fails open: a model that times out or answers nothing keeps the job rather than losing it. With no model set, or none answering, postings wait in the queue instead.

Every posting also gets a "likely ghost" verdict, which guesses that no live vacancy stands behind it. The verdict is read off cheap signals:

- It closed within three days of going up. The fetcher looks at notified LinkedIn postings again after each run, and the extension reports a closed posting it opens.
- The poster hires for someone else: a board or an agency relaying the role.
- The posting says it was reposted.
- It was posted 30 or more days before PostingWatch saw it.
- It says it is not a live vacancy.
- LinkedIn's posting generator wrote it.
- The same company listed the same role on the same site days earlier. Listed twice before, that alone makes a likely ghost.

A likely ghost carries a chip in the dashboard and shows under its own Ghost tab as well as its status tab. It is a warning rather than a filter, so the job keeps its status unless `GHOST_AS_DROPPED` is on.

Boards that need more than a link scrape have their own handler in `packages/fetcher/src/handlers/` — around thirty of them, including a Google sweep that queries `site:lever.co "Frontend" after:<date>` across the ATS domains and feeds the results back through the same pipeline.

## Prerequisites

- **pnpm**, which downloads the Node 24 PostingWatch runs on (`devEngines` in `package.json`), whatever Node the system has
- **Podman**, which runs the browsers in a container; see [Browsers in a container](#browsers-in-a-container)
- **Brave** where the container cannot run, such as a Linux machine with no AMD, Intel or NVIDIA GPU, visible rather than headless — the fetcher launches it if none is running. "Browser binary" under Settings → Advanced names another Chromium browser instead
- **An OpenRouter API key**, or a key for any OpenAI-compatible API that `OPENROUTER_URL` points at. Without one, submitted postings stay queued instead of being mailed unfiltered.
- **An SMTP account** for the email (a Gmail App Password works), or a Telegram bot token

### Optional system packages (Linux)

Each of these powers a feature that degrades gracefully without it. Windows and macOS need neither: their own notifications carry the alert.

| Package | Used for | Needed when |
| --- | --- | --- |
| `libnotify` (`notify-send`) | Desktop notification when a captcha appears | `BOT_BYPASS_MODE=manual`, or `auto` when a click does not clear the page. Without it the run polls silently. |
| `wmctrl` | Raising the browser window with that notification | `BOT_BYPASS_MODE=manual`, or `auto` when a click does not clear the page. Best-effort — not every Wayland compositor honours it. |

```bash
sudo dnf install libnotify wmctrl        # Fedora
sudo apt install libnotify-bin wmctrl     # Debian/Ubuntu
```

## Setup

### Linux: one command

On Ubuntu, Linux Mint, Fedora and Arch, one command installs everything above that is missing and starts PostingWatch:

```bash
curl -fsSL <url>/install.sh | bash     # or: wget -qO- <url>/install.sh | bash
```

It asks for your password (sudo) only to install the browser side with the system's package manager, and only when it is not there yet. On a machine with an AMD, Intel or NVIDIA GPU that is Podman, and the browsers then run [in a container](#browsers-in-a-container). The installer builds its image, which downloads about 2 GB. A machine whose only GPU is NVIDIA also gets the NVIDIA Container Toolkit, from NVIDIA's package repository on Ubuntu, Mint and Fedora. Any other machine gets Brave, which opens on your desktop; `BROWSER_CONTAINER=off` in front of `bash` picks that yourself. On Arch without an AUR helper, it builds Brave's AUR package with makepkg. pnpm comes from its own installer and downloads the Node PostingWatch runs on, so a Node already on the machine, of any version, stays as it is. pnpm, that Node and uv all install under your home folder. PostingWatch needs no git: the installer downloads the code as an archive and unpacks it into `~/postingwatch` (`POSTINGWATCH_DIR` changes that). Running it again downloads the latest code over the old and installs nothing that is already there. A version you downloaded yourself updates the same way: unpack it anywhere and run its `./install.sh`. Either way, `settings.jsonc` and `data/` (the database, backups and browser profiles) stay as they are. `./install.sh` inside a clone installs that clone where it is, so `git pull` and `./install.sh` update it. `POSTINGWATCH_GIT=1` clones with git instead of downloading the archive, installing git when it is missing, and a rerun then updates with `git pull`. `POSTINGWATCH_START=0` skips the start at the end.

Afterwards, PostingWatch is in the app menu. It opens a terminal that runs `pnpm start --open`. Ctrl+C closes that window, and an error keeps it open.

### macOS: one command

On macOS 15, paste the same command into Terminal:

```bash
curl -fsSL <url>/install.sh | bash
```

It asks for your password once, for Podman's own installer package, and Apple's Command Line Tools are not needed. Podman runs the browsers [in a container](#browsers-in-a-container), inside a small Linux virtual machine that the installer makes: about 1 GB to download, and about 2 GB more for the image. An Intel Mac gets Podman 5.8, the last version for it, which gets fixes until June 2027. Where that machine cannot start, or with `BROWSER_CONTAINER=off` in front of `bash`, the installer uses Brave instead, from Brave's own disk image: it goes to `/Applications`, or to `~/Applications` for an account that is not an administrator. pnpm comes from its own installer, as on Linux, and a new terminal finds it through `~/.zshrc`. The rest is as on Linux. With `POSTINGWATCH_GIT=1`, git comes with the Command Line Tools: the installer installs them with `softwareupdate`, which asks for your password, and opens Apple's own dialog only when `softwareupdate` offers none. Afterwards, a PostingWatch shortcut is on the desktop.

### Windows: one command

On Windows 10 and 11, paste this into PowerShell. It installs everything above that is missing and starts PostingWatch:

```powershell
irm <url>/install.ps1 | iex
```

The browsers run [in a container](#browsers-in-a-container) under Podman, which needs WSL, a part of Windows. Where WSL is missing, Windows asks for your permission to install it and then needs a restart; the install goes on by itself once you sign in again. Everything else installs for your user only. Podman comes from winget, and pnpm from its own installer. When you refuse WSL, when the PC cannot run it, or with `$env:BROWSER_CONTAINER = 'off'` set first, the installer uses Brave from winget instead. pnpm then downloads the Node PostingWatch runs on, so a Node already on the PC, of any version, stays as it is. PostingWatch comes as a zip archive, unpacked into `%USERPROFILE%\postingwatch` (`$env:POSTINGWATCH_DIR` changes that). Running it again downloads the latest code over the old and installs nothing that is already there. A version you downloaded yourself updates the same way: unpack it anywhere and run `powershell -ExecutionPolicy Bypass -File install.ps1` in it. Either way, `settings.jsonc` and `data\` stay as they are. Run inside a clone, the installer installs that clone where it is. `$env:POSTINGWATCH_GIT = '1'` clones with git instead, installing MinGit, Git for Windows' portable build, when git is missing. `$env:POSTINGWATCH_START = '0'` skips the start at the end. Without winget, which Windows 10 gets from App Installer in the Microsoft Store, install Podman or Brave yourself first.

### By hand

```bash
pnpm install
pnpm start     # the first run writes settings.jsonc with the defaults, a note beside every key
```

On Windows and macOS, that first run also puts a PostingWatch shortcut on the desktop (on Linux, the PostingWatch entry in the app menu): it opens a terminal that runs `pnpm start --open`, which shows the dashboard in your default browser once the API answers, so later starts take a double-click. A double-click while PostingWatch runs only opens the dashboard, and its terminal window closes again. On macOS, the window of a PostingWatch stopped with Ctrl+C closes too. An error keeps the window open. `pnpm shortcut` adds it again.

`pnpm start` also installs [uv](https://docs.astral.sh/uv/) when it is missing, and with it the Python packages and, where needed, the Python the browser sidecar runs on.

The dashboard opens a two-step setup while no model key is stored. The first step takes an OpenRouter key and a model, with links to where a key and credit come from, and continues once a test request has been answered. The second step takes a description of the search in plain words; one model call drafts the keywords, stop words, role areas, work types, locations, languages and salary floor from it, and lists the boards that fit that kind of role with each one's search term filled in. Everything is shown for editing before it is saved. Skip setup leaves the defaults, which are tuned for a frontend search; Settings → Filtering offers the description step again at any time.

## Running

```bash
pnpm start          # the API + classifier worker, serving the dashboard (http://127.0.0.1:1356)
pnpm start --open   # the same, then opens the dashboard in the default browser
pnpm fetcher        # one fetch: walk every board, submit to the API, exit
pnpm api            # the same API, without the setup steps `pnpm start` runs first
pnpm dashboard      # rebuild the dashboard bundle; the running API serves it on the next reload
pnpm start-browser [url…]  # the scraping browser, each URL in a tab, to log into a board by hand
pnpm extension      # build the LinkedIn extension into packages/extension/dist/chrome
pnpm backup         # a verified snapshot of the store into data/backups (--keep N, default 5)
pnpm restore <file> # put a snapshot back, with the API stopped
pnpm shortcut       # a PostingWatch shortcut that runs pnpm start --open: the desktop, or Linux's app menu

pnpm test           # unit + handler + API tests
pnpm test:install   # install.sh and install.ps1 on fresh Linux, macOS and Windows desktops in VMs; POSTINGWATCH_VM_GUI=1 shows them (tests/install/CLAUDE.md)
pnpm build          # type-check, build the dashboard, and bundle PostingWatch into dist/postingwatch.mjs
pnpm typecheck      # type-check every package
pnpm eval:run       # the LLM prompt benches (needs a model)
```

`pnpm start` first does what a fresh clone lacks: uv and the sidecar's packages, and a PostingWatch or dashboard build older than its sources. It runs PostingWatch from that build, `dist/postingwatch.mjs`. Then it runs the API in the same terminal, which writes `settings.jsonc` when there is none. When an API already answers on its address, it says so and leaves that one running. Never run two: each API runs a classifier worker, so a second API on the same store refuses to start and names the first one's pid. With the portless switch on under Settings → Advanced, the dashboard is also at `http://postingwatch.localhost:1355`, through a [portless](https://portless.sh) proxy. The API must be up before a fetch: `pnpm fetcher` opens a run on it first and exits with an error when nothing answers.

Plain Node runs the same commands from that build, with no tsx: `node dist/postingwatch.mjs start --open`, or `api`, `fetcher`, `browser [url…]`, `shortcut`. Unlike `pnpm start`, it does not rebuild first. It runs inside the checkout, which holds the settings, `data/`, the dashboard build and the browser sidecar, and loads `better-sqlite3` and `node-notifier` from `node_modules`.

On Windows and macOS, the two browsers a fetch drives open side by side on the screen that shows PostingWatch's terminal. Move or resize them, and the next fetch opens them where you left them, unless that screen has been unplugged since.

## Configuring sites

The boards to fetch are the job sites under Settings in the dashboard: one listing-page URL per line, walked in order. A line starting with `//` is a comment the fetcher skips, and Ctrl+/ (Cmd+/ on a Mac) comments the selected lines out or back in, as in VS Code:

```text
// Boards that need no login.
https://startup.jobs/react-jobs?remote=true&since=7d
// https://4dayweek.io/react-jobs
```

They are saved to `settings.jsonc` as `JOB_SITES`. The API writes that file with a default list when it has none, and reads it again before each run, so an edit made there by hand counts from the next run. A URL line holds the address alone; a note goes on a line of its own. Adding a board that needs no special handling is just a line here — the generic handler reads JSON-LD, OG tags and then common selectors. A public Telegram channel is a line too, `https://t.me/s/<channel>`, and each of its messages is read as a posting; **Telegram channels** under Settings → Job sites finds channels that post jobs matching your search, and a switch per channel turns its line on or off. A board that hides its jobs behind a click, an infinite scroll or an unusual markup shape needs a handler in `packages/fetcher/src/handlers/`; see the CLAUDE.md there.

## Configuration

Everything lives in `settings.jsonc`, edited under Settings in the dashboard or by hand, with a note beside each key. A save applies at once, and a hand edit counts from the next fetch run or Settings load. Five keys are read only at start and need `pnpm start` run again: `API_HOST`, `DASHBOARD_PORT`, `DATA_DIR`, `CLASSIFY_WORKERS` and `PORTLESS`. A key set in the shell (`VAR=x pnpm start`) wins over the file for that run. The keys worth knowing about:

| Key | Default | What it does |
| --- | --- | --- |
| `KEYWORDS` | `react.js,react,next.js,frontend,typescript` | A page must contain one to reach the LLM |
| `MIN_KEYWORDS` | `1` | How many distinct keywords a page must hold; spellings of one (React, react.js) count once, and a number past the list's own asks for all of them |
| `STOP_WORDS` | `Angular` | Rejected in a job TITLE, at word boundaries |
| `AREAS` | a frontend taxonomy | What the model sorts each posting into, a `label: what belongs to it` line each, tried in order; any field, not only engineering. Edited under Settings → Role areas |
| `RELEVANT_AREAS` | `frontend,fullstack` | The areas a posting must fall into; empty turns the relevance gate off |
| `MIN_RELEVANT_SHARE` | `50` | Of the 100 points the model splits across the areas by duties, how many the relevant ones must hold; 0 disables |
| `WORK_TYPES` | `remote` | `remote` / `hybrid` / `on-site`; empty accepts any |
| `ALLOWED_LOCATIONS` | — | For hybrid and on-site roles; a role that may be remote skips it |
| `EXCLUDED_LOCATIONS` | — | Dropped when every place a posting lists is certainly in one, remote postings included; an uncertain place goes to the model |
| `MIN_MONTHLY_SALARY_USD` | `0` | Drops a job only when it states pay below this |
| `MAX_AGE_DAYS` | `3` | Ignore anything posted earlier; also how far back the dashboard shows by default |
| `GHOST_AS_DROPPED` | `false` | Show likely ghost jobs as dropped and keep them out of the email and Telegram. Nothing stored changes, so `false` brings them back |
| `BLACKLISTED_URLS` | social, code, docs, forum and salary-page hosts (`instagram.com`, `github.com`, `*/docs/*`, …), and dated, blog and news pages that name no hiring | Links never fetched. A host covers its subdomains; a path narrows it, e.g. `linkedin.com/posts`; `*` stands for any text, e.g. `*/wp-content/uploads/*`; `re:` starts a regular expression searched in host and path, e.g. `re:/20\d\d/[01]\d/` (in `settings.jsonc` each backslash is doubled; in a shell comma list a `re:` entry runs to the end, so it goes last). PDF, Word and image links are skipped with no entry |
| `MAX_DETAIL_FETCHES` | `160` | Detail pages per site per fetch, newest listed first |
| `NOTIFY_DEBOUNCE_MS` | `60000` | Quiet period before the digest goes out |
| `OPENROUTER_API_KEY` / `OPENROUTER_PAID_MODEL` | — / `z-ai/glm-5.3-flashx` | The model every gate asks; both are needed while `MERGED_PROMPT` is set. The model is also the dashboard's Settings → AI model, which lists the tested ones |
| `PRESCREEN_MODEL` | `typesafe/jev-1.14` | Decision model (OpenRouter Decisions API) asked before the main model; a posting it is sure fails a gate is dropped without the main model call. Empty turns it off |
| `EXTRACT_MODEL` | `google/gemini-2.5-flash-lite` | Cheap model that names the job (title, company) on a careers page no board handler knows. Empty keeps the page's own names |
| `PRESCREEN_PROMPT` | the shipped questions | The five yes/no questions the pre-screen asks, one `# field` section each with `YES:` and `NO:` criteria lines. Blank uses the shipped wording |
| `OPENROUTER_URL` | `https://openrouter.ai/api` | OpenRouter, or the base URL of any OpenAI-compatible API |
| `MERGED_PROMPT` | the shipped prompt | The one prompt per job that answers every model gate; blank turns them off |
| `CHROME_CDP_URL` | `http://localhost:9223` | An already-running browser to attach to |
| `CHROME_USER_DATA_DIR` | `data/browser-profile` | Point this at your real profile to reuse its logins |
| `SEARCH_PROFILE_COUNT` | `7` | Aged Google-sweep profiles to rotate between |
| `BROWSER_CONTAINER` | what this machine can run | `off`, `nvidia`, `amd`, `intel` or `software`. Runs the browsers in a Podman container instead of on your desktop: on that GPU, or on none with `software`. The first start sets it, when Podman is installed, to the GPU it finds on Linux and to `software` on macOS and Windows, and to `off` where the container cannot run; see [Browsers in a container](#browsers-in-a-container) |
| `BOT_BYPASS_MODE` | `auto` | `off`, `auto` or `manual`. `manual` fronts the browser tab and raises its window when a captcha appears — the only thing in a fetch that takes your focus |
| `SMTP_*` / `NOTIFY_TO` | — | Outgoing email |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | — | Telegram delivery |
| `DASHBOARD_PORT` | `1356` | The API port |
| `POSTINGWATCH_API_URL` | `http://127.0.0.1:<DASHBOARD_PORT>` | Where the fetcher submits |
| `PORTLESS` | `false` | `true` also serves the dashboard at `http://postingwatch.localhost:1355` |

### Browsers in a container

`BROWSER_CONTAINER=nvidia`, `amd` or `intel` runs PostingWatch's browsers in a Podman container on that GPU, and `software` in one without a GPU, so they never open windows on your desktop. A new install does this by itself. An install from before keeps the setting it has. You see and use them in a browser tab at http://127.0.0.1:1357, which `pnpm start --open` opens for you.

- It needs Podman 4.3 or newer, and for `nvidia` also the NVIDIA Container Toolkit. Podman runs as you, with no root service.
- A GPU in the container needs Linux. On macOS and Windows, Podman runs in a virtual machine and the pages are drawn on the CPU, which a site can see: it may ask for a captcha more often than it asks your own browser.
- The installer, or the first start without it, builds the image. It downloads about 2 GB, takes about 8 GB of disk and can take 10 minutes or more.
- The container's browsers start logged out. Their profiles are kept in `data/container-profiles`, apart from the ones Brave uses on your desktop. On macOS and Windows they are in a Podman volume, `postingwatch-profiles`.
- To go back to the desktop, set the key to `off` and run the installer again, which installs Brave when it is missing. `podman rm -f postingwatch-browser` and `podman rmi postingwatch-browser` remove the container and its image.
- Until 2026-12-29 the container ran under Docker. `docker rm -f postingwatch-browser` and `docker rmi postingwatch-browser` remove that one; the profiles stay and Podman's container uses them.

## Data files

- `data/postingwatch.db` — the SQLite store: every posting the classifier saw, with its facts and verdict (`jobs`), and every URL ever listed with its fingerprint and the job it belongs to (`urls`), so a job is never re-fetched or re-notified.
- `data/backups/postingwatch-<stamp>.db.gz` — the verified snapshots, five kept.
- `data/api-<timestamp>.log`, `data/fetch-<timestamp>.log` — one NDJSON record per event, for debugging. The dashboard reads the database, not these.
- `data/browser-profile/`, `data/google-profile-*/` — the scraping browser's profiles. The Google ones are throwaway; the main one holds your logins.
- `data/site-health.json` — the fetcher's per-site link-parsing streaks. The ATS board registry is the database's `ats_boards` table; an `ats-boards.json` from before is read once on the first start and can then be deleted.
- `data/extensions/` — unpacked extensions, from `pnpm install-extensions`.

## Browser extension

`packages/extension` is a Bedframe (Vite + crxjs) and Preact extension for the browser you browse LinkedIn with. Open a posting in the right pane of a jobs search and it is sent to `POST /api/jobs` with the same facts the fetcher's LinkedIn handler would parse: title, company, location, work type, posted, description, applicant count. The classifier treats it like any other submission, so the dashboard shows the verdict under its site, `www.linkedin.com`. A posting the API judges a likely ghost gets a marker above its description naming the signals, and the popup counts them. The toolbar badge counts the postings the extension sends. A posting is counted the moment it is read. The ones the API has taken drop off together once 6 s pass with no new posting. A posting the API never got stays counted, and `!` marks a failed send. The service worker keeps its facts and sends it again after the next posting the API takes, or within a minute, so a posting you left while the API was down still arrives. The popup holds the API URL (`http://127.0.0.1:1356` by default), this session's tally and the last error.

In the search list, a card the classifier would drop is covered with the reason: a work type not in `WORK_TYPES` (`Blocked · On-site`), a place on `EXCLUDED_LOCATIONS` (`Blocked · Bengaluru, Karnataka, India`), a hybrid or on-site place outside `ALLOWED_LOCATIONS` (`Blocked · Hybrid in London`), or a company on `BLACKLISTED_COMPANIES` (`Blocked · <company>`). LinkedIn's dismiss button stays on top, and a card you dismiss fades. The settings come from `GET /api/settings` when the service worker starts and every minute, so a change in the dashboard reaches an open page within a minute, no reload.

A card whose posting the API took, new or already known, gets a green tick in its bottom-right corner, in every open list. The extension remembers each posting it sent for 30 days, across browser restarts.

A card with the exact title and the company logo of a posting the API took in the last 3 days is covered as `Duplicate?`, whatever its location, since a company often posts one opening in many places. A card without a logo is never saved or labelled. The service worker keeps those keys in its own IndexedDB, and stores one only after the API answers the send without an error.

An excluded place is matched as the classifier matches it before asking the model: by an entry it names, or by the country it resolves to. A place that resolves to no country, such as `Greater Karachi Area`, stays uncovered unless the list names the city.

```bash
pnpm extension        # build packages/extension/dist/chrome
```

Then load that directory unpacked at `chrome://extensions` (Developer mode, Load unpacked). After a rebuild, remove the extension there and load it again. Chromium can keep an unpacked extension's old service worker while it re-reads the content script on every page, so a stale worker answers new page scripts with nothing. On 2026-09-26 bumping the version in `packages/extension/package.json` did not replace it (the old worker never stored the settings, so no card was covered); removing the extension did. Do not load it into the scraping browser: it would submit every posting the fetcher opens there.

## Backups

The API takes a snapshot of `data/postingwatch.db` into `data/backups/` once a day: at start when the newest archive is a day old, then every 24 hours. It keeps the five newest. `pnpm backup` takes one now, and `--keep N` changes how many stay. An archive is a `VACUUM INTO` copy, one consistent read of the live file taken without stopping the API, that passed `integrity_check` and holds at least as many jobs and URLs as the source, then gzipped. The live file gets its own integrity check before anything older is pruned. A copy that fails is deleted and the run exits 1.

To restore, stop the API first, because the file it holds open would not be the one restored, then:

```bash
pnpm restore data/backups/postingwatch-20260919-120000.db.gz
```

The archive is unpacked and verified before anything is touched, and the previous database is kept beside it as `postingwatch.db.replaced-<stamp>`, WAL included.

The store also looks after itself. An API start rebuilds the file with `VACUUM` and empties its WAL when the last rebuild is 3 days old. On a large store that takes a while, and the dashboard shows "Starting PostingWatch…" until it is done. The daily pass forgets URLs not listed for `SEEN_TTL_DAYS` and the jobs that leaves without an address, then hands the freed pages back through SQLite's incremental auto-vacuum. The file still grows with the jobs on record, each keeping its page text, until `SEEN_TTL_DAYS` (90 by default, 0 for ten times `MAX_AGE_DAYS`) starts pruning them.

## Auth walls and broken handlers

A site that redirects to a login page is detected, skipped, and reported by the fetcher in its own message when the fetch ends, with a link to sign in. The dashboard's Site health dialog lists it under Walled listings until a fetch gets past the wall. Each line has a button that opens the board in the scraping browser; log in once, close the browser, and the next fetch works (`pnpm start-browser <url>` does the same from a terminal).

A board that changes its markup breaks more quietly: the page loads, the fetch succeeds, and the handler parses zero links every time. Two consecutive zero-link fetches flag the site in the dashboard — measured against the run logs, no healthy site ever went two runs without a job link.

## The AI model is not answering

A job the model gives no answer for (a timeout, an error) is tried three times, 30 s apart (`LLM_RETRY_MS`), then marked failed. When two jobs in a row get no answer, or OpenRouter refuses the model outright (a mistyped model name, a rejected key, no credit left), the model counts as down: the fetch run started from the dashboard stops, those jobs go back to the queue, and the dashboard shows an alert with the last error. Pick another model in Settings, check it with Test connection (one request of a few tokens, nothing saved), save it, and press Run; the new run resumes classification. A fetch started from a terminal is not stopped, and its postings wait in the queue.

## Useful extensions

- [WebRTC Leak Prevent](https://chromewebstore.google.com/detail/webrtc-leak-prevent/eiadekoaikejlgdbkbdfeijglgfdalml)
- [Fingerprint Spoofer](https://chromewebstore.google.com/detail/fingerprint-spoofer/facgnnelgcipeopfbjcajpaibhhdjgcp)
