# Dashboard

A Vite + React 19 single-page app, Tailwind v3, shadcn-style primitives in `components/ui`. It reads everything through the API ([api.ts](./api.ts)) and is served as a bundle by the API: `pnpm dashboard` builds it into `dist/`, and `pnpm --filter @postingwatch/dashboard dev` runs Vite with HMR on 5173 beside a running `pnpm api`, proxying `/api` to the address `settings.jsonc` names. Four pages under React Router: the job list, a job's page over it, the settings form and the setup wizard. The list's view state (tab, search, range) lives in the query string.

Every type the dashboard reads off the wire comes from `@postingwatch/api/contract`, imported as types only and re-exported from [api.ts](./api.ts); `@postingwatch/api` is a devDependency for that reason, so no API code reaches the bundle. The whole app's `localStorage` is prefixed `postingwatch:` (read rows, the closed model alert, site-health marks, the declined wizard, the dismissed banner).

| Concern | Where |
| --- | --- |
| the routes and the shell every page sits in | [App.tsx](./App.tsx), paths and link state in [routes.ts](./routes.ts) |
| view state in the URL | [useDashboardState.ts](./hooks/useDashboardState.ts) |
| server state: list, counts, health, one job, the event stream | [useJobs.ts](./hooks/useJobs.ts) |
| the stored settings, the suggestions and the one save every form shares | [useSettings.ts](./hooks/useSettings.ts) |
| the settings form's draft: seeding, secrets, the salary unit, what a save sends | [useSettingsDraft.ts](./hooks/useSettingsDraft.ts) |
| the query client, and what counts as coming back to the tab | [query-client.ts](./query-client.ts) |
| pure list logic: tabs, counts, patching pages with an event | [list.ts](./list.ts) |
| the table, its columns and rows | [pages/JobsPage.tsx](./pages/JobsPage.tsx) |
| the controls above the list, Check New over the Sent tab among them | [ListControls.tsx](./components/ListControls.tsx), [RangeSelect.tsx](./components/RangeSelect.tsx) |
| a job's page, and the way back to the list | [pages/JobPage.tsx](./pages/JobPage.tsx) |
| the job page's Tailor Resume in PostingFit link: the posting (url, site, title, company, posted, location, work types, and the description or, when it is empty, the page text; every field cut to PostingFit's limit, `MAX_CHARS`, and no link when both bodies are empty) as deflate-raw base64url JSON in the `#p=` fragment, so it never reaches a server. The spec is postingfit's `plan/handoff.md`; its `handoff-v1.json` and `.url` are copied to [tests/fixtures](../tests/fixtures) and must encode byte for byte; a format change bumps `v` and adds `handoff-v2.*` to both repos. The repos share no code | [lib/handoff.ts](./lib/handoff.ts), [tests/handoff.test.ts](../tests/handoff.test.ts) |
| a job's company, website and location rows: what Block adds and Unblock removes comes from the API's `blocks` on the job, and a press is one `POST /api/settings/lists` (`useEditSettingsList`) | [pages/JobPage.tsx](./pages/JobPage.tsx), [useSettings.ts](./hooks/useSettings.ts) |
| the status badge and ghost chip, the same on both pages | [JobStatus.tsx](./components/JobStatus.tsx) |
| a board's posted value and the date font | [lib/dates.ts](./lib/dates.ts) |
| the colours, and the contrast each text colour must clear | [index.css](./index.css), [tests/tokens.test.ts](../tests/tokens.test.ts) |
| the settings form: tabs, fields, Test connection | [pages/SettingsPage.tsx](./pages/SettingsPage.tsx), [pages/AdvancedSettings.tsx](./pages/AdvancedSettings.tsx), [SettingsTabs.tsx](./components/SettingsTabs.tsx), [settings-fields.tsx](./components/settings-fields.tsx) |
| every list setting: chips plus autocomplete | [ChipInput.tsx](./components/ChipInput.tsx) |
| the job sites textarea and its Ctrl+/ | [LineCommentTextarea.tsx](./components/LineCommentTextarea.tsx), [lib/line-comments.ts](./lib/line-comments.ts) |
| the Telegram channels under the job sites: Discover (run by the API, polled while it goes) and a switch per channel | [TelegramChannels.tsx](./components/TelegramChannels.tsx), [useTelegramChannels.ts](./hooks/useTelegramChannels.ts) |
| the first-run wizard: the model and its key, then the search in words | [pages/SetupPage.tsx](./pages/SetupPage.tsx), [setup/ModelStep.tsx](./components/setup/ModelStep.tsx), [setup/SearchStep.tsx](./components/setup/SearchStep.tsx), [lib/setup-skipped.ts](./lib/setup-skipped.ts) |
| starting and stopping a fetch, and its streamed log | [FetchRun.tsx](./components/FetchRun.tsx), [useFetchRun.ts](./hooks/useFetchRun.ts) |
| the fetch schedule: interval field and play/pause | [FetchSchedule.tsx](./components/FetchSchedule.tsx), [useFetchSchedule.ts](./hooks/useFetchSchedule.ts), [DurationField.tsx](./components/DurationField.tsx) |
| the broken-handler banner, dismissal included | [DegradedBanner.tsx](./components/DegradedBanner.tsx) |
| the alert when the model is down | [ModelDownDialog.tsx](./components/ModelDownDialog.tsx) |
| the site-health button and dialog, and its read marks | [SiteHealth.tsx](./components/SiteHealth.tsx), [useSiteHealthRead.ts](./hooks/useSiteHealthRead.ts) |
| the browser container's machine check and the header's Browser link, which opens a start page that runs the container before it becomes neko's view | [BrowserContainerStatus.tsx](./components/BrowserContainerStatus.tsx), [useBrowserContainer.ts](./hooks/useBrowserContainer.ts), [BrowserViewLink.tsx](./components/BrowserViewLink.tsx), [BrowserStartPage.tsx](./pages/BrowserStartPage.tsx) |
| Check New: each unread Sent row opened in a background tab by the extension, which closes a LinkedIn tab the API drops on its work type | [CheckNewButton.tsx](./components/CheckNewButton.tsx), the run in [useCheckNew.ts](./hooks/useCheckNew.ts), the postMessage protocol (core's `extension-bridge.ts`, shared with the extension) in [lib/extension-bridge.ts](./lib/extension-bridge.ts) |
| a header control's disabled state with its reason | [DisabledButton.tsx](./components/DisabledButton.tsx) |
| every modal: one native `<dialog>` | [ui/modal.tsx](./components/ui/modal.tsx) |

## Changing things

Tests run from the repo root: `pnpm vitest run packages/dashboard/tests` is the whole suite (31 files, happy-dom, about 6 s), and one file runs as `pnpm vitest run packages/dashboard/tests/list.test.ts`. Each browser test opens with `// @vitest-environment happy-dom`, because the root config runs in `node`. The many-tabs test, [tests/e2e/dashboard-tabs.test.ts](../../../tests/e2e/dashboard-tabs.test.ts), needs a real browser and runs under `pnpm test:e2e`.

| To | Edit | Then run |
| --- | --- | --- |
| add a page | a path constant in [routes.ts](./routes.ts), a `<Route>` in [App.tsx](./App.tsx) above the `*` catch-all | `pnpm vitest run packages/dashboard/tests/App.test.tsx` |
| add a settings tab | `SETTINGS_TABS` in [routes.ts](./routes.ts), `LABELS` in [SettingsTabs.tsx](./components/SettingsTabs.tsx), a `<SettingsTabPanel tab=…>` in [pages/SettingsPage.tsx](./pages/SettingsPage.tsx) | `pnpm vitest run packages/dashboard/tests/SettingsPage.test.tsx` |
| add a settings field | the key in core's `settings-schema.ts` (its zod type) and `settings-registry.ts` (`env`, `default`, `note`); it then exists on `Draft` (`Settings` from the contract), so `set('key', value)` typechecks. A list is a `ChipField` with `value`/`onChange`; a number or string is a `Field` around an `Input` in [SettingsPage.tsx](./pages/SettingsPage.tsx) or a `NumberField`/`TextField` in [AdvancedSettings.tsx](./pages/AdvancedSettings.tsx). A secret also goes in `SECRET_FIELDS` in [useSettingsDraft.ts](./hooks/useSettingsDraft.ts) | `pnpm typecheck`, then the SettingsPage test |
| give a ChipField suggestions | `options={options?.languages}` from `useSettingsOptions()` (`/api/options`: `languages`, `locations`, `companies`); `allowCustom={false}` when a value outside the list can never match | `pnpm vitest run packages/dashboard/tests/ChipInput.test.tsx` |
| add a column | an entry in `COLUMNS` (heading and grid track) and a `<Cell column=…>` in `JobRow`, both in [pages/JobsPage.tsx](./pages/JobsPage.tsx); the card label comes from the heading | `pnpm vitest run packages/dashboard/tests/JobsPage.test.tsx` |
| change a status badge's label or colour | a drop's words in `DROP_LABELS` of core's `drop-labels.ts`, its colour in `VARIANT_BY_CODE` and every other status in `STATUS_LABEL` of [JobStatus.tsx](./components/JobStatus.tsx); a new variant goes in [ui/badge.tsx](./components/ui/badge.tsx) and its fill pair in `FILLS` of [tokens.test.ts](../tests/tokens.test.ts) | `pnpm vitest run packages/core/tests/drop-labels.test.ts packages/dashboard/tests/tokens.test.ts packages/dashboard/tests/JobsPage.test.tsx` |
| add a list tab | the `Filter` union in [useDashboardState.ts](./hooks/useDashboardState.ts) and its statuses in `FILTER_SPEC` in [list.ts](./list.ts); the buttons render from `FILTERS`, the count from `/api/jobs/counts` | `pnpm vitest run packages/dashboard/tests/list.test.ts` |
| add a range | `Range` and `DAYS_OF_RANGE` in [useDashboardState.ts](./hooks/useDashboardState.ts), an `<option>` in [RangeSelect.tsx](./components/RangeSelect.tsx) | `pnpm vitest run packages/dashboard/tests/useDashboardState.test.tsx` |
| handle a new live event | the `JobEvent` union in the contract, then `onEvent` in `useJobStream` ([useJobs.ts](./hooks/useJobs.ts)); a row event goes through `applyEvent` in [list.ts](./list.ts), anything else invalidates a query key | `pnpm vitest run packages/dashboard/tests/useJobs.test.tsx packages/dashboard/tests/list.test.ts` |
| change the page size | the list sends no `limit`, so `jobsQuery.limit` in `packages/api/src/contract.ts` gives 50 (max 200); pass `limit` to `fetchJobs` in [api.ts](./api.ts) for another, as Check New does with 200 | `pnpm vitest run packages/dashboard/tests/useJobs.test.tsx` |
| change a colour | the `--token: h s% l%` lines in [index.css](./index.css); a new text colour goes in `TEXT`, a new surface in `SURFACES` of [tokens.test.ts](../tests/tokens.test.ts) | `pnpm vitest run packages/dashboard/tests/tokens.test.ts` |
| add an API call | a `fetch*` or `send*` function in [api.ts](./api.ts) typed from `@postingwatch/api/contract`, a hook with a query key beside it; add the key to `STREAMED_KEYS` in [useJobs.ts](./hooks/useJobs.ts) if a reopened socket should refresh it | `pnpm typecheck` |
| change Check New's pacing, its timeout, its thresholds or its rows | `LINKEDIN_PAUSE_MS`, `CONFIRM_ABOVE`, `MAX_FAILURES_IN_A_ROW` and the rows (`fetchUnreadSent`: status `passed`, the list's range, no search) in [useCheckNew.ts](./hooks/useCheckNew.ts); `CHECK_TIMEOUT_MS` in [lib/extension-bridge.ts](./lib/extension-bridge.ts); the messages themselves in core's `extension-bridge.ts`, which the extension bundles too | `pnpm vitest run packages/dashboard/tests/CheckNewButton.test.tsx` |
| add a modal | render [ui/modal.tsx](./components/ui/modal.tsx) while open; in [App.tsx](./App.tsx), not inside the list, if it must open over a job's page | `pnpm vitest run packages/dashboard/tests/App.test.tsx` |

## Routing

- The catch-all route renders the list: the API serves `index.html` for every non-`/api` path, so an unknown URL reaches the app, and without the catch-all it would render an empty shell.
- `useDashboardState` writes the URL with `replace`. Pushing would put every filter change and search keystroke in history, so Back from Settings would walk through them instead of returning to the list.
- `state-in-url` is inlined in [vitest.config.ts](../../../vitest.config.ts). Externalized, Node loads it and picks react-router's `module-sync` (ESM) build while vite gives the test file the CJS one, so the router context exists twice and every hook throws `useNavigate() may be used only in the context of a <Router>`. The browser build has one resolver and never hits it.
- react-router v7, not v8: v8 wants React 19.2.7 or later and this repo is on 19.2.5.

## The setup wizard

- `/api/health` says `needsSetup` while the model is in use and no key is stored, and [App.tsx](./App.tsx) sends every route but `/setup` there. A stored key is the only proof the wizard ran; Skip setup is remembered in this browser's `localStorage`, so an install meant to run without a key is never trapped.
- Continue waits for a passing test: the step saves the key and model only after `/api/settings/test-model` answered with them, and an edit after a pass disables Continue again. A provider outage blocks the step until it is back, which is the point.
- The second step drafts the filters, never the prompt. `/api/settings/draft` returns settings; the merged prompt reads its areas, languages and thresholds at request time, so it stays as benched. The draft shows in the form's own fields and saves as one `PATCH`.
- The boards come from core's `job-site-catalog.ts`, each with a scope (`any`, `software`, `web-frontend`) and a URL template rendered once per search title (or once for all titles when the match is `all`; the select is `SearchMatchSelect`, shared with Settings). The `ticked` boards are the four that pass most postings. Opened from Settings (`?step=search`), replacing the job sites is off by default, so a hand-tuned list is kept.

## Settings

- Every list setting is a `ChipInput`: chips with a remove button and a combobox suggesting from `/api/options`. A picked option is stored with the option's spelling, so typing "english" saves "English", the name the detector reports; free text into a fixed vocabulary is how a silent mismatch gets through.
- `allowCustom={false}` only where a value outside the list can never match (languages, relevant areas). Locations and companies take anything: no gazetteer covers how postings write places, and a company can be blacklisted before it is seen.
- The blur that closes the suggestion list waits 120 ms (`BLUR_GRACE_MS`) so a click on a suggestion lands first, and focus must cancel that timer: left running it closed the list under the cursor after a refocus. Escape dismisses the list and three typed characters bring it back.
- The job sites are a textarea, a URL or a `//` comment per line, not chips: a URL runs past any chip, and a board is switched off and on more often than replaced. Ctrl+/ (Cmd+/ on a Mac) follows VS Code: selected lines holding text are commented out, or uncommented when every one already is; blank lines are passed over; a selection ending at a line start leaves that line out.
- The edit goes through `execCommand('insertText')`, deprecated but the only edit a browser keeps on the textarea's undo stack, so Ctrl+Z takes a toggle back. Setting `value` (the fallback where it is missing, happy-dom) clears that stack. `tests/LineCommentTextarea.test.tsx` stubs `execCommand` for the browser path; the SettingsPage test runs the fallback.
- Commenting out then pressing again restores the lines; the reverse need not. Markers removed at several depths come back at the shallowest, and `//x` comes back as `// x`, as in VS Code. `tests/line-comments.test.ts` pins the first as a property, the second by example.
- A Telegram channel's switch edits the job-sites draft with core's `setChannelOn` (comment out, uncomment, or add `https://t.me/s/<channel>` after the last channel line), and Save writes it like any edit. A switch the API wrote itself would leave the textarea showing the old text, and the next Save would write that back over it. The rows are core's `joinChannels` over the draft: the order follows the last discovery, never the switch, so a row stays put.
- The marker is core's `COMMENT_MARKER` (`job-site-lines.ts`, which imports nothing), so Ctrl+/ writes exactly what the fetcher skips. The field shows the shortcut in `<kbd>` keys and sets `aria-keyshortcuts`.
- The draft is seeded once from the stored view and measured against that view on save, never against a refetch: a field another tab saved would read as edited here and be written back. Only changed keys are sent, so the API's `[settings] updated` line records exactly the edit; a secret is sent only once typed into.
- The settings query opts out of refetch on focus (`useSettings`): the draft is seeded once, so a refetch would only cost a request.
- A save invalidates `health`, `jobs`, `counts` and the browser-container check: `MAX_AGE_DAYS` is the list's default window, and `GHOST_AS_DROPPED` re-buckets the tabs.

## A job's page over the list

- `/jobs/:id` renders over the list, which stays mounted and `inert` underneath ([App.tsx](./App.tsx)). Unmounted, the list would come back at the top with the stream having stopped patching it. Measured 2026-09-25 in headless Chromium: `scrollTop` 1800 before and after, through the button and `history.back()`, at 1280 and 390 px.
- The job link carries the list's query string: the list reads its view off it and keeps rendering underneath; on a bare `/jobs/:id` it would fall back to defaults.
- Back steps back in history when the list opened the page (`FROM_LIST` in the link state): a pushed list would leave the job page next in history, and a phone's back gesture would reopen it. Opened directly, Back is a link to the list under the same query.
- A sibling's earlier listings are links, at most `JOB_LINK_LINES` lines: past that, one fewer link and a button for the rest. Each pushes one step further from the list (`oneStepFurther`), so Back to list steps back as many (`stepsToList`).
- Not a modal `<dialog>`, unlike the run log: a dialog keeps its own open state, which Escape changes without the route knowing, and the URL is the one place that says whether a job is open.
- An event carries the row but not the facts, so the stream invalidates `['job', id]`; that works only while the list is mounted.
- The page shows the parsed description, never `facts.text`: the page text is the whole page, navigation and footer included, and reads as noise even folded.
- Scraped markup never renders. The description is markdown shown by `react-markdown`, which prints raw HTML as text and blanks a `javascript:` link; it adds 34 KB gzipped to the bundle against 28 KB for `markdown-to-jsx` (measured 2026-09-25 with `vite build`) and was chosen for its safe defaults. `prose` comes from `@tailwindcss/typography`, since preflight strips list markers and margins.
- `nestHeadings` renumbers a description's headings to h3 and down, in order: Lighthouse failed heading order on a posting going from `##` to `####`, and its `#` rendered at 30px over the page's title. `prose` styles h1 to h4 only, hence `prose-headings:font-semibold`.
- Two `<main>` elements, one landmark: the list's is `inert` under a job's page, so a screen reader and axe find only the page's.

## The list

- The title link's `::after` covers its row (`ROW_LINK`), so a click anywhere opens the job and a middle-click opens a tab, with no click handler. The ghost chip and seen time sit above the cover (`OVER_ROW_LINK`, `z-[1]`) to keep their own click or tooltip; the sticky header is `z-10`, and a row at 10 would run over it. happy-dom does no hit-testing, so no unit test can click the cover; checked 2026-09-25 in headless Chromium at 1280 and 390 px.
- The title is text, not a link colour: bold until opened, because the row is the link. It stays the link's content, so a screen reader names the row by the job's title. A read row greys out, so the jobs still to open stand out.
- A job is read once its page mounts (`useMarkRead`), never on the link's click: a middle-click fires `auxclick` and no `click`, so a list opened down the page in background tabs stayed bold. Every tab hears the write through the `storage` event, the list tab included.
- `localStorage` has no compare-and-set, so tabs loading at once each write back the list they read and drop each other's ids: 2 or 3 of 4 tabs lost their mark in 3 of 3 runs of [tests/e2e/dashboard-tabs.test.ts](../../../tests/e2e/dashboard-tabs.test.ts) (2026-10-27). An open job page hears the write that dropped it and adds its id back, but never drops old marks to make room: with storage nearly full and more pages open than marks fit, two pages that evicted to re-add rewrote the list without end (a review's tab simulation, 2026-10-27). Only a page's first mark drops the oldest 40%.
- From `lg` (1024px) the table is a CSS grid and each row a subgrid, so cells line up across rows while each track comes from `COLUMNS`: the title takes what the fixed and capped tracks leave, down to 16rem. Below `lg` each row is a card, one line per cell, in column order.
- One breakpoint holds where none did for a `<table>`: a table column never shrinks below its content, so the width the list needed moved with the rows (973-1154px measured 2026-09-23 and 25). A grid track cuts its content at the width it is given.
- `lg`, not `md`: at 768px the fixed tracks (posted, seen) and the floors (title, then a URL column) left site, company and status a few pixels each; not measured again since the URL column went on 2026-10-24.
- No URL column (removed 2026-10-24): the row opens the job's page, which links the posting and lists its aliases under "Also at".
- Roles are spelled out on the table, rows and cells: some browsers drop a table's semantics once its display changes.
- Dates are monospace (`DATE_FONT`) on the value, not the cell: a card's label is the cell's `::before` and takes the cell's font.
- The Ghost tab is not a status. `FILTER_SPEC` gives each tab statuses plus an optional `ghost` flag; `matchesFilter` checks the verdict too, so `applyEvent` drops a row from Ghost the moment its verdict clears. `countOf('all')` sums the six statuses only, because `ghost` counts those jobs a second time. The chip's tooltip lists each signal with what tripped it.
- The default tab is `sent`: it opens on what passed; the other tabs are for checking the classifier.

## Contrast

- The list's text is 10-12px, where AA asks 4.5:1. [tokens.test.ts](../tests/tokens.test.ts) reads the `:root` tokens out of [index.css](./index.css) and measures every text colour on the page, the header tint (`bg-muted/80`) and the hover tint (`/40`), plus each foreground on its fill. shadcn's defaults failed: `--muted-foreground` measured 4.42 on the header, white on `--destructive` 3.59 (Lighthouse, 2026-09-25); the file uses slate-600 and red-700 instead.
- Lighthouse 13.4, 2026-09-25, production build: accessibility 100 on the list and a job page, desktop and mobile. A job page's CLS of 0.22 on a phone is the list underneath shifting when its tab counts arrive. SEO reads 82 for a missing meta description and robots.txt, which a dashboard with no public address has no use for.

## Paging

- `/api/jobs` is keyset-paged: `?before=<id>` returns rows older than that id. An offset would shift every page under the reader as the classifier inserts rows at the head.
- `useInfiniteQuery` owns the paging and cache; `getNextPageParam` reads the server's `next`. Pushed events patch the cache through `applyEvent`, which puts a new row in the first page and leaves every page's cursor alone, so a burst of arrivals cannot move where the next page starts. A row older than the oldest loaded belongs to a page not read yet; a row is never added while a search narrows the list.
- `pageCount` is in the load effect's dependencies: a fetch quick enough to flip `isFetchingNextPage` inside one render batch changes nothing else the effect watches, and paging stops after one page.
- The sentinel is `useInView` from `react-intersection-observer`. A hand-rolled observer re-armed on every list change was torn down by each pushed row during a fetch run, and an observer disconnected before its first callback reports nothing, so the list stopped loading exactly while entries streamed in.
- `tests/useJobs.test.tsx` covers both against a fake API that pages like the real one. It needs explicit `cleanup()` and `setupIntersectionMocking()`: vitest runs without `globals`, so neither library registers its own `afterEach`.

## Streams

- The job events (`/api/events`) and the run log (`/api/fetch/log`) are WebSockets, not `EventSource`. A browser keeps six HTTP/1.1 connections per origin across all its tabs, so two SSE streams a tab let a list and two job pages hold all six and every later request waited; Chromium pools WebSockets apart, 255 per host (`client_socket_pool_manager.cc`). Measured 2026-10-02: a list plus eight job tabs, two loaded, the rest never got their job, every endpoint answering in 1-125 ms.
- [tests/e2e/dashboard-tabs.test.ts](../../../tests/e2e/dashboard-tabs.test.ts) pins it: the list and eight job pages in background tabs, then a live event and a fresh request from the list.
- partysocket reopens a socket after any close, an API restart included (3 s, backing off to 10 s), and reads the URL on every opening, so the log resumes from the cursor held then. A reopening invalidates every `STREAMED_KEYS` query, since whatever was pushed while the API was away is gone; a first opening reads only `health`, which may have changed while nothing listened on Settings.
- The URL is relative: browsers open a socket on the page's origin (Chrome 125, Firefox 124, Safari 17.3 and later), behind Vite and a phone's LAN address alike. The API refuses a socket from any other origin, because CORS does not cover sockets ([API notes](../../api/src/CLAUDE.md)).
- The dev proxy is an object with `ws: true`. Vite's string form also sets `changeOrigin`, which rewrites `Host` to the API's, so every socket from the dev server would be refused as cross-origin. [tests/vite-config.test.ts](../tests/vite-config.test.ts) pins both.

## The run control and its log

- `useFetchRun` keeps the log in its own state, not the query cache, which is keyed on arguments a moving cursor would keep invalidating.
- A frame is safe to apply twice: Run and Stop answer the log from the hook's cursor and the socket pushes from the same one, so the hook drops lines it already holds.
- A new run replaces the log. Each run numbers its lines from 0 on the API, so the hook watches `runId` and swaps the lines. Every request carries the cursor and its run; a cursor the API cannot match to the current run reads as 0, so a stale one shows the new run's head rather than skipping it.
- The tail is followed only from the tail (`AT_BOTTOM_PX`): a run appends for minutes, and scrolling back to read a site's output would be yanked away on every frame.
- Nothing here reads an exit code. The API settles each run's `outcome` (`running`, `finished`, `stopped`, `failed`), because a stop and a failure both arrive as exit 1; the last log line, with pid and code, is the status's tooltip.
- Run never moves: Log sits before Run, and Run and the status each take one fixed width (64px, 56px), so the button is at one x in every state. Checked 2026-09-25 at 1440, 390 and 360px; 320px still cuts "canceled".
- The log, the site-health dialog and the model alert are native `<dialog>`s opened with `showModal()` through [ui/modal.tsx](./components/ui/modal.tsx). A positioned panel only outranks what shares its stacking context, and the list's sticky header rendered over one; `showModal()` uses the top layer, which no `z-index` reaches, and brings the backdrop, focus trap and Escape with it. A backdrop click targets the dialog element itself, never a child, which is how the handler tells them apart.
- The schedule's interval is clamped to core's `MIN_FETCH_EVERY_MINUTES`..`MAX_FETCH_EVERY_MINUTES` (15 to 1440); the API answers 400 outside it.

## The model-down alert

- When `/api/health` carries `modelOutage`, [ModelDownDialog.tsx](./components/ModelDownDialog.tsx) opens: jobs in a row got no answer, the last error, a link to Settings. It renders in [App.tsx](./App.tsx), not in the list: the list is `inert` under a job's page and a dialog inside it cannot be clicked. `tests/App.test.tsx` fails if it moves.
- No resume button: the API holds the queue until the next fetch run declares itself, so Run is the way on, and the dialog says so.
- Closed per outage, by the outage's `since` in `localStorage`. The Settings link closes it too, so coming back with a new model finds the list; the next outage opens it again.
- A `{type:'model'}` event invalidates `['health']`, so an open dashboard shows the outage as it happens.

## Site health

- The dashboard never computes a verdict: `problems` comes from core ([health/CLAUDE.md](../../core/src/health/CLAUDE.md)), so the CLI, the API and the button agree. The button turns destructive with the count of sites carrying one.
- The dialog's window follows the list's `range` until one is picked in the dialog, and changing it there never moves the list. `week` is left out of the select when `MAX_AGE_DAYS` is 7, or two options would read the same.
- Walls get a section above the rows: a person clears a login wall or CAPTCHA in the PostingWatch browser, while every other problem needs a handler fix. The section takes the verdict from `problems` and since-when and the landed page from `listing.wall`.
- Native `<details>` per site, nothing interactive inside a `<summary>`; the sample links are in the body.
- The report is one query per window (`['site-health', days]`), 30 s stale, refetched on focus and when a fetch run ends (`useFetchRun`), never on a job event. Each read walks every posting in the window (0.4 s over a week, 1.7 s over a month), and refetching after every event burst spent 34 of the API's 85 CPU-seconds in a run (2026-11-04). Handler drift follows the same rule.
- Mark read quiets the button until something is new or worse. It stores each flagged problem's whole percent (core's `shares`, as the badge shows it) in this browser's `localStorage`, per window: a breakage flagged over three days can dilute under the threshold over a month, and one shared set would forget its mark on a look at the month. Worse is the share rising past that percent, never a count, because the window slides with how often the fetcher runs. Listing problems and handler drift have no share and stay read while they last. A mark goes once a report stops flagging its problem, so a problem that clears and comes back warns at any share.

## Check New

- The page talks to the extension's bridge content script by `window.postMessage` on its own origin, and accepts only messages from this window, this origin and `source: EXTENSION_SOURCE`.
- The button is disabled with no reason while the first pings are out (10 pings, 500 ms apart, about 5 s), then says the extension is missing. A `refused` message means the extension is installed with its API URL on another origin, and the reason names `location.origin` to set in its popup. A later `ready` still enables it.
- It stands over the Sent tab, whose unread rows it opens (requested 2026-11-09; it was in the header, ~680 px from the tab at 1440). The tabs are a two-column grid split at `sent`, so the button's column starts at that tab at every width, and `contain: inline-size` keeps a long status from widening the column and shifting the tabs.
- Hidden below `sm`: a phone browser cannot run the extension.
- `DisabledButton` uses `aria-disabled`, not `disabled`: a disabled button takes no focus, so a keyboard user would never hear the reason in `aria-description`.
- More than 20 rows (`CONFIRM_ABOVE`) ask "Open N tabs?" before the first check, as the `confirming` phase of the run; Cancel goes back to idle and marks nothing read.
- While running, the progress is a label where Check New was and Stop sits beside it, so the second click of a double-click lands on the label, never on Stop. Stop ends the run once the rows in flight (one per lane) answer.
- Each row re-reads the stored read marks at its turn (`isJobRead`) and is skipped without asking the extension when it was read meanwhile, in this tab or another.
- Rows are marked read as their tab opens, never up front: a stopped or failed run leaves the rest bold. A `failed` or `skipped` check opened no tab and stays unread.
- The run is two lanes side by side, each one row at a time, newest first: the LinkedIn rows and the rest. A LinkedIn check waits up to 25 s on the page's read, and with one lane every other board's row queued behind it and its pause. The split is core's `linkedInPostingOf` over the row's `urls` and `url`, the function the extension opens by, never the row's `site`: a merged row's `site` can be another board's.
- The pause of a random 2-3 s follows an outcome in core's `LINKEDIN_OUTCOMES`, in either lane, so a row that gained a LinkedIn address after the list was read is paced too. The tabs load on the reader's own signed-in account, and a burst of loads is what LinkedIn's automation checks look for; the fetcher's second look paces the same way.
- 3 failures in a row (`MAX_FAILURES_IN_A_ROW`), counted across both lanes as the results arrive, end the run: the extension or the API is gone, and every further row would fail the same way. They abort the run's controller as Stop does, which also cuts a LinkedIn pause short. The summary names the last failure's error.
- The summary counts the rows handled and names only the failures ("Checked 12", "Checked 12: 2 failed: <error>"), "Stopped after 3 of 40" when ended early, "Nothing new" when nothing was unread. The per-outcome counts were cut on 2026-11-05 to keep the header to one line.
- A check with no answer fails after 60 s, twice the 30 s the extension may spend reading a LinkedIn page.
- The run never refetches the list: a dropped row's status reaches it through the event stream.

## While the API starts

- `/api/health` answers `starting: true` while the API's upkeep child vacuums and backs up the store at start, and every other route answers 503 ([API notes](../../api/src/CLAUDE.md)). [App.tsx](./App.tsx) then covers every page with "Starting PostingWatch…" and a spinner, asks for health every second (`STARTING_POLL_MS`), and uncovers the page once the store is ready, with no reload. `useStartingGate` in [useJobs.ts](./hooks/useJobs.ts) holds the rules below.
- No page mounts before the first ready answer: the browser start page starts the container and the settings form seeds its draft once, and either would meet the start's 503s. Until health's first answer nothing renders, a localhost round trip.
- After that the pages stay mounted: a restart covers them and makes them `inert`, then every query is refetched once the API is ready. Unmounting them lost an unsaved settings draft and the list's scroll (review, 2026-11-09).
- The poll runs while the window lacks the focus too (`refetchIntervalInBackground`): the tab is often on screen beside the terminal that restarted the API, and the default skipped every tick until a click into the browser.
- A failed health check counts as ready, at once (`retry: false`), and stops the poll: health is advisory, so the pages show their own errors rather than a spinner for an API that died while starting. An API without the field loads as ready too.
- The `role="status"` line is mounted throughout and only its text changes, because a screen reader announces a change to a live region already there. The cover itself is `aria-hidden`.
- `useHealth` gives the ready answer only, so no page reads `needsSetup` or `degraded` off a starting one.

## Refetch on focus

- The client default is `refetchOnWindowFocus: 'always'`: a fetch run changes site health and the degraded banner without a job event, and a wall once showed only after a reload.
- Focus means the window holds the input focus (`trackWindowFocus`), not only a visible tab: TanStack Query 5 listens to `visibilitychange` alone, and a tab on screen beside a terminal on a tiling window manager never turns hidden.
- Only a focus lost and regained counts. The state is seeded at start, and a browser reports one return as both a focus and a visibility change, which is one refetch either way.
- `retry: 1`: the API is on localhost, so a failure is the API being down, and the list should say so sooner.
