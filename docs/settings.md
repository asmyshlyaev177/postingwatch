# Settings

## Settings reference

Everything lives in `settings.jsonc`, edited under Settings in the dashboard or by hand, with a note beside each key. A save applies at once, and a hand edit counts from the next fetch run or Settings load. Five keys are read only at start and need `pnpm start` run again: `API_HOST`, `DASHBOARD_PORT`, `DATA_DIR`, `CLASSIFY_WORKERS` and `PORTLESS`. A key set in the shell (`VAR=x pnpm start`) wins over the file for that run. The keys worth knowing about:

| Key | Default | What it does |
| --- | --- | --- |
| `KEYWORDS` | `react.js,react,next.js,frontend,typescript` | A page must contain one to reach the LLM |
| `MIN_KEYWORDS` | `1` | How many distinct keywords a page must hold; spellings of one (React, react.js) count once, and a number past the list's own asks for all of them |
| `STOP_WORDS` | `Angular` | Rejected in a job TITLE, at word boundaries |
| `AREAS` | a frontend taxonomy | What the model sorts each posting into, a `label: what belongs to it` line each, tried in order; any field, not only engineering. Edited under Settings → Filtering |
| `RELEVANT_AREAS` | `frontend,fullstack` | The areas a posting must fall into; empty turns the relevance gate off |
| `MIN_RELEVANT_SHARE` | `50` | Of the 100 points the model splits across the areas by duties, how many the relevant ones must hold; 0 disables |
| `WORK_TYPES` | `remote` | `remote` / `hybrid` / `on-site`; empty accepts any |
| `ALLOWED_LOCATIONS` | — | Where you can work. Hybrid and on-site roles must be in one of these. A remote role that hires only elsewhere is set aside as "Hires only in …", so list your country |
| `EXCLUDED_LOCATIONS` | — | Dropped when every place a posting lists is certainly in one, remote postings included; an uncertain place goes to the model |
| `MIN_MONTHLY_SALARY_USD` | `0` | Drops a job only when it states pay below this |
| `MAX_AGE_DAYS` | `3` | Ignore anything posted earlier; also how far back the dashboard shows by default |
| `GHOST_AS_DROPPED` | `false` | Show likely ghost jobs as dropped and keep them out of the email and Telegram. Nothing stored changes, so `false` brings them back |
| `BLACKLISTED_URLS` | social, code, docs, forum and salary-page hosts (`instagram.com`, `github.com`, `*/docs/*`, …), and dated, blog and news pages that name no hiring | Links never fetched. A host covers its subdomains; a path narrows it, e.g. `linkedin.com/posts`; `*` stands for any text, e.g. `*/wp-content/uploads/*`; `re:` starts a regular expression searched in host and path, e.g. `re:/20\d\d/[01]\d/` (in `settings.jsonc` each backslash is doubled; in a shell comma list a `re:` entry runs to the end, so it goes last). PDF, Word and image links are skipped with no entry |
| `MAX_DETAIL_FETCHES` | `160` | Detail pages per site per fetch, newest listed first |
| `FETCH_SCHEDULE_ENABLED` / `FETCH_EVERY_MINUTES` | `false` / `60` | Starts a run by itself every so many minutes, 15 to 1440, while PostingWatch is open. The interval and play button beside Run set both |
| `NOTIFY_DEBOUNCE_MS` | `60000` | Quiet period before the digest goes out |
| `OPENROUTER_API_KEY` / `OPENROUTER_PAID_MODEL` | — / `z-ai/glm-5.3-flashx` | The model every gate asks; both are needed while `MERGED_PROMPT` is set. The model is also under Settings → AI settings, which lists the tested ones |
| `PRESCREEN_MODEL` | `typesafe/jev-1.14` | Decision model (OpenRouter Decisions API) asked before the main model; a posting it is sure fails a gate is dropped without the main model call. Empty turns it off |
| `EXTRACT_MODEL` | `google/gemini-2.5-flash-lite` | Cheap model that names the job (title, company) on a careers page no board handler knows. Empty keeps the page's own names |
| `PRESCREEN_PROMPT` | the shipped questions | The five yes/no questions the pre-screen asks, one `# field` section each with `YES:` and `NO:` criteria lines. Blank uses the shipped wording |
| `OPENROUTER_URL` | `https://openrouter.ai/api` | OpenRouter, or the base URL of any OpenAI-compatible API |
| `MERGED_PROMPT` | the shipped prompt | The one prompt per job that answers every model gate; blank turns them off |
| `CHROME_CDP_URL` | `http://localhost:9223` | An already-running browser to attach to |
| `CHROME_USER_DATA_DIR` | `data/browser-profile` | Point this at your real profile to reuse its logins, with `BROWSER_CONTAINER` at `off` |
| `SEARCH_PROFILE_COUNT` | `7` | Aged Google-sweep profiles to rotate between |
| `BROWSER_CONTAINER` | what this machine can run | `off`, `nvidia`, `amd`, `intel` or `software`. Runs the browsers in a Podman container instead of on your desktop: on that GPU, or on none with `software`. The first start sets it, when Podman is installed, to the GPU it finds on Linux and to `software` on macOS and Windows, and to `off` where the container cannot run; see [Browsers in a container](#browsers-in-a-container) |
| `BOT_BYPASS_MODE` | `auto` | `off`, `auto` or `manual`. `manual` fronts the browser tab and raises its window when a captcha appears — the only thing in a fetch that takes your focus |
| `SMTP_*` / `NOTIFY_TO` | — | Outgoing email |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | — | Telegram delivery |
| `DASHBOARD_PORT` | `1356` | The API port |
| `POSTINGWATCH_API_URL` | `http://127.0.0.1:<DASHBOARD_PORT>` | Where the fetcher submits |
| `PORTLESS` | `false` | `true` also serves the dashboard at `http://postingwatch.localhost:1355` |

## Telegram alerts

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and follow its questions. It gives you a bot token.
2. Open your new bot and send it any message.
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` in your browser, with your token in place of `<TOKEN>`. The number after `"chat":{"id":` is your chat id.
4. Under Settings → Notifications, enter both, tick "Send jobs to Telegram" and save.

## Email alerts

PostingWatch sends mail through an account of yours, to any address. Under Settings → Notifications, enter the account's details and the address to send to, tick "Send the digest by email" and save. With Telegram on as well, email is used only when Telegram fails.

- **Gmail:** the host and port are already filled in. Use your address as the SMTP user and an [app password](https://myaccount.google.com/apppasswords) as the SMTP password. An app password works in place of your real one, and you can delete it at any time. It opens the whole mailbox to whoever holds it, so a separate Gmail account for this is a good idea.
- **Outlook.com and Hotmail** can receive the alerts but can't send them, because Microsoft requires a sign-in method (OAuth) that PostingWatch doesn't support.
- **Other providers:** search their help pages for "SMTP settings".

## Running without AI

The plain rules (keywords, stop words, work type, places, blocked companies, duplicates) need no AI and cost nothing. The salary, the duties and where a remote job really hires are not checked, so more postings that don't fit will get through.

1. On the first screen, press Skip setup.
2. Under Settings → AI settings, clear the Merged prompt field.
3. If you list excluded locations, also turn off "Ask the model where a place the gazetteer cannot pin is" under Settings → Advanced.
4. Save. Under Filtering, set your keywords, search titles and stop words, because the defaults are for frontend jobs. Then set your job sites under Job sites.

## Using your own AI model

Any server with an OpenAI-compatible API works, such as [Ollama](https://ollama.com) on your own computer.

1. Under Settings → Advanced, set API URL to the server's address without `/v1`, for example `http://127.0.0.1:11434` for Ollama.
2. Under Settings → AI settings, enter the model's name and any text as the key, since the key can't be empty. Clear Pre-screen model, which only OpenRouter offers.
3. Press Test connection, then save.

Small models miss more: the ones tested are listed in the Model field.

## Job sites

The boards to fetch are the job sites under Settings in the dashboard: one listing-page URL per line, walked in order. A line starting with `//` is a comment the fetcher skips, and Ctrl+/ (Cmd+/ on a Mac) comments the selected lines out or back in, as in VS Code:

```text
// Boards that need no login.
https://startup.jobs/react-jobs?remote=true&since=7d
// https://4dayweek.io/react-jobs
```

They are saved to `settings.jsonc` as `JOB_SITES`. The API writes that file with a default list when it has none, and reads it again before each run, so an edit made there by hand counts from the next run. A URL line holds the address alone; a note goes on a line of its own. Adding a board that needs no special handling is just a line here — the generic handler reads JSON-LD, OG tags and then common selectors. A public Telegram channel is a line too, `https://t.me/s/<channel>`, and each of its messages is read as a posting; **Telegram channels** under Settings → Job sites finds channels that post jobs matching your search, and a switch per channel turns its line on or off. A board that hides its jobs behind a click, an infinite scroll or an unusual markup shape needs a handler in `packages/fetcher/src/handlers/`; see [the notes there](../packages/fetcher/src/handlers/CLAUDE.md).

## Browsers in a container

`BROWSER_CONTAINER=nvidia`, `amd` or `intel` runs PostingWatch's browsers in a Podman container on that GPU, and `software` in one without a GPU, so they never open windows on your desktop. A new install does this by itself. An install from before keeps the setting it has. You see and use them in a browser tab at http://127.0.0.1:1357, which `pnpm start --open` opens for you.

- It needs Podman 4.3 or newer, and for `nvidia` also the NVIDIA Container Toolkit. Podman runs as you, with no root service.
- A GPU in the container needs Linux. On macOS and Windows, Podman runs in a virtual machine and the pages are drawn on the CPU, which a site can see: it may ask for a captcha more often than it asks your own browser.
- The installer, or the first start without it, builds the image. It downloads about 2 GB, takes about 8 GB of disk and can take 10 minutes or more.
- The container's browsers start logged out. Their profiles are kept in `data/container-profiles`, apart from the ones Brave uses on your desktop. On macOS and Windows they are in a Podman volume, `postingwatch-profiles`.
- To go back to the desktop, set the key to `off` and run the installer again, which installs Brave when it is missing. `podman rm -f postingwatch-browser` and `podman rmi postingwatch-browser` remove the container and its image.
- Until 2026-12-29 the container ran under Docker. `docker rm -f postingwatch-browser` and `docker rmi postingwatch-browser` remove that one; the profiles stay and Podman's container uses them.
