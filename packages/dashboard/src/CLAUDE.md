# Dashboard

Vite + React 19 SPA, Tailwind v3, shadcn-style primitives in `components/ui`.
Built to `dist/`, which [the API](../../api/src/CLAUDE.md) serves. Four pages
under React Router: the list, a job's page over it, the settings form and the setup wizard. The
list's own view state still lives in the query string.

| Concern | Where |
| --- | --- |
| the routes, and the shell both pages sit in | [App.tsx](./App.tsx), paths in [routes.ts](./routes.ts) |
| view state (filter, search, range, highlight window) | [useDashboardState.ts](./hooks/useDashboardState.ts) |
| server state (list, counts, health, one job, the event stream) | [useJobs.ts](./hooks/useJobs.ts) |
| server state (the stored settings, the suggestions, and the one save every form shares) | [useSettings.ts](./hooks/useSettings.ts) |
| the settings form's draft: seeding, secrets, the salary unit, and what a save sends | [useSettingsDraft.ts](./hooks/useSettingsDraft.ts) |
| the query client, and what counts as coming back to the tab | [query-client.ts](./query-client.ts) |
| pure list logic (filters, counts, patching pages) | [list.ts](./list.ts) |
| the controls above the list | [ListControls.tsx](./components/ListControls.tsx) |
| the broken-handler warning, dismissal included | [DegradedBanner.tsx](./components/DegradedBanner.tsx) |
| the alert when the AI model is down, closed per outage | [ModelDownDialog.tsx](./components/ModelDownDialog.tsx) |
| the site-health button and dialog | [SiteHealth.tsx](./components/SiteHealth.tsx) |
| which site-health problems were marked read | [useSiteHealthRead.ts](./hooks/useSiteHealthRead.ts) |
| the range select the list and that dialog share | [RangeSelect.tsx](./components/RangeSelect.tsx) |
| starting and stopping a fetch, and its streamed output | [FetchRun.tsx](./components/FetchRun.tsx), [useFetchRun.ts](./hooks/useFetchRun.ts) |
| the fetch schedule: the interval field and the play/pause button left of Log | [FetchSchedule.tsx](./components/FetchSchedule.tsx), [useFetchSchedule.ts](./hooks/useFetchSchedule.ts) |
| a duration as HH:MM spinbuttons: digits, arrows, the wheel (`<input type="time">` is a time of day) | [DurationField.tsx](./components/DurationField.tsx) |
| the table and its rows | [pages/JobsPage.tsx](./pages/JobsPage.tsx) |
| a board's posted value, less its weekday, fraction and zone, and the face dates are set in | [lib/dates.ts](./lib/dates.ts) |
| the colours, and the contrast each text colour must clear | [index.css](./index.css), [tests/tokens.test.ts](../tests/tokens.test.ts) |
| a job's page, and the way back to the list | [pages/JobPage.tsx](./pages/JobPage.tsx) |
| a job's status badge and ghost chip, the same on both pages | [JobStatus.tsx](./components/JobStatus.tsx) |
| the columns: each heading and its grid track | `COLUMNS` in [pages/JobsPage.tsx](./pages/JobsPage.tsx) |
| the settings form's tabs and fields, and its Test connection button for the AI model | [pages/SettingsPage.tsx](./pages/SettingsPage.tsx) |
| the browser container's machine check and image build, under its select; the jobs header's Browser link waits on it | [BrowserContainerStatus.tsx](./components/BrowserContainerStatus.tsx), [useBrowserContainer.ts](./hooks/useBrowserContainer.ts), [BrowserViewLink.tsx](./components/BrowserViewLink.tsx) |
| the first-run wizard: the model and its key, then the search described in words | [pages/SetupPage.tsx](./pages/SetupPage.tsx), [setup/ModelStep.tsx](./components/setup/ModelStep.tsx), [setup/SearchStep.tsx](./components/setup/SearchStep.tsx) |
| whether this browser declined the wizard | [lib/setup-skipped.ts](./lib/setup-skipped.ts) |
| the settings tabs, and the one a `?tab=` opens | [SettingsTabs.tsx](./components/SettingsTabs.tsx), `SETTINGS_TABS` in [routes.ts](./routes.ts) |
| every list field: chips plus autocomplete | [ChipInput.tsx](./components/ChipInput.tsx) |
| the job sites, and their Ctrl+/ | [LineCommentTextarea.tsx](./components/LineCommentTextarea.tsx), [lib/line-comments.ts](./lib/line-comments.ts) |

`components/ui` is shadcn-style primitives; anything above it is this app's own.

## The setup wizard opens on the API's word, and closes on this browser's

`/api/health` says `needsSetup` while the model is in use and no key is stored, and [App.tsx](./App.tsx) sends every route but `/setup` there. No setting records that the wizard was run: a stored key is the proof, and Skip setup is remembered in `localStorage` like the model-down dismissal, so the wizard never traps an install that means to run without a key. Three decisions in it:

- **Continue waits for a passing test.** The step saves the key and the model only after `/api/settings/test-model` answered with them, and an edit after a pass disables Continue again: the gate is on what was checked. A provider outage blocks the step until it is back, which is the point.
- **The second step drafts the filters, never the prompt.** The merged prompt is generic and reads its areas, languages and thresholds from the settings at request time, so `/api/settings/draft` returns those settings and the prompt stays as benched. The draft is shown in the Settings form's own fields and saved as one `PATCH`.
- **The boards come from core's catalog, not from the shipped job sites.** The shipped list searches for React in its URLs. `job-site-catalog.ts` holds each board with the scope it serves (`any`, `software`, `web-frontend`) and a URL template rendered once per search (a title at a time, or every title as one search when the match is `all`; the select beside the titles is `SearchMatchSelect`, shared with Settings); the step lists the boards for the draft's scope with the four that pass most postings ticked (LinkedIn, the Google sweep, the ATS boards, Indeed; `ticked` in the catalog, Alex's call 2026-10-09), and renders the ticked ones as the job sites. Opened from Settings (`?step=search`), the replacement is off by default, so a hand-tuned list is kept unless asked.

## Every list setting is a `ChipInput`

Seven fields hold lists, and all seven use the same component: chips with a
remove button, and a combobox that suggests from `/api/options`. It is
hand-rolled rather than a combobox dependency, at about 150 lines, and two
decisions in it are load-bearing:

- **A picked option is stored with the option's spelling**, so typing "english"
  saves "English" — the name the detector actually reports. Typing free text
  into a field whose value must match a fixed vocabulary is how the old
  comma-separated box let a silent mismatch through.
- **`allowCustom={false}` only on languages.** A language outside the detector
  set can never match anything, so the form refuses it. Locations and companies
  take anything: no gazetteer covers how postings write places, and a company
  can be blacklisted before it is ever seen.

The blur that closes the suggestion list is deferred by 120 ms, so a click on a
suggestion lands before the list unmounts under the pointer. **Focus has to
cancel that timer.** Left running, it fired after the field was focused again
and closed the list under the cursor, and only a second click away and back
cleared it — the timer resolved during the gap. Escape also dismisses the list,
and three typed characters bring it back, so correcting an entry never needs a
click out of the field either.

## The job sites are text, with VS Code's Ctrl+/

The job sites are a textarea, a URL or a `//` comment per line, not a `ChipInput`: a URL runs past any chip, and a board is switched off and on more often than it is replaced. Ctrl+/ (Cmd+/ on a Mac) follows VS Code: each selected line that holds text is commented out, or uncommented when every one already is a comment; blank lines are passed over; a selection that ends at the start of a line leaves that line out.

- **The edit goes through `execCommand('insertText')`.** It is deprecated, but it is the only edit a browser keeps on a textarea's undo stack, so Ctrl+Z takes a toggle back. Setting the value, the fallback where it is missing (happy-dom), clears that stack. `tests/LineCommentTextarea.test.tsx` stubs `execCommand` to pin the path every browser takes; the fallback is what the Settings page test runs.
- **Commenting out then pressing again restores the lines; the reverse need not.** Markers taken off at several depths come back at the shallowest one, and `//x` comes back as `// x`, as in VS Code. `tests/line-comments.test.ts` pins the first direction as a property and the reverse by example.
- **The marker is core's `COMMENT_MARKER`** (`job-site-lines.ts`, which imports nothing), so Ctrl+/ writes exactly what the fetcher skips.
- **The shortcut is on the page, not only in the docs.** The field shows it in `<kbd>` keys, ⌘ on a Mac and Ctrl elsewhere, and sets `aria-keyshortcuts`, so a screen reader announces it with the field.

## The router, and the two things it cost

There was no router while this was one page, and `useUrlStateBase` with
`routerHistory` was the documented path for that. The settings form is a page
now, so `react-router` v7 is a dependency and `useDashboardState` uses
`state-in-url/react-router`'s `useUrlState` — the adapter written for this
exact case. Two things had to be settled for that to work:

- **`state-in-url` is inlined in [vitest.config.ts](../../../vitest.config.ts).**
  Left external, **react-router is loaded twice in one process** — once as CJS
  and once as ESM — so its context exists twice and every hook inside a
  provider threw `useNavigate() may be used only in the context of a <Router>`.
  The cause is react-router's `exports` map, whose `node` condition lists
  `module-sync` (ESM) ahead of `default` (CJS): Node 24 understands
  `module-sync` and loads the `.mjs`, vite's SSR resolver does not and falls to
  the `.js`. An externalized dependency is loaded by **Node**, an inlined one by
  **vite**, so state-in-url got the ESM copy and the test file the CJS one.
  Inlining puts both on vite's resolver, and only one copy loads. The browser
  build never had the problem: one resolver, one build. **state-in-url v8 being
  ESM-only did not end this** — the split is in react-router's map, not in
  state-in-url's, so dropping the inline still fails three tests.
- **The state is written with `replace`.** Pushing would put every filter and
  every keystroke of a search in the history, so Back from the settings page
  would walk through them instead of returning to the list.

v7, not v8: v8 wants React >= 19.2.7 and this repo is on 19.2.5, which is not a
bump worth taking for three routes.

The catch-all route renders the list. The API serves `index.html` for every
non-`/api` path, so an unknown URL reaches the app rather than a 404, and
without the catch-all it would render an empty shell.

## A job's page covers the list

`/jobs/:id` renders over the list, which stays mounted and `inert` underneath
([App.tsx](./App.tsx)). Unmounted, the list comes back at the top, its scroll
box at 0, and the stream stops patching it while it is away. Measured 2026-09-25
in headless Chromium on a copy of the live store: `scrollTop` 1800 before and
after, through the button and through `history.back()`, at 1280 and 390 px.

- **The job link carries the list's query string.** The list reads its view off
  it and keeps rendering underneath; on a bare `/jobs/:id` it would switch to
  its defaults and lose its place.
- **Back steps back in history when the list opened the page** (`FROM_LIST` in
  the link's state). A pushed list would leave the job page next in history, so
  the phone's back gesture would open it again. Opened directly, the button is a
  link to the list under the same query.
- **A sibling's earlier listings are links, three lines at most**: past three, two
  and a button for the rest. A link pushes, one step further from the list
  (`oneStepFurther`), so the back gesture returns to the job before, and Back to
  list steps back as many (`stepsToList`). Checked 2026-09-25 in headless Chromium:
  list, job 5476, its sibling 3758, then Back to list landed on the list at
  `scrollTop` 400, as it was left.
- **The title is the body's h1, and the header bar carries a one-line copy.** The bar names the
  job while the description scrolls; the heading sits at size over Posted, Location and Seen,
  the three facts read first, apart from the rest of the record. Before 2026-10-02 the 14px bar
  text was the only title, smaller than a posting's own section headings.
- **Not a modal `<dialog>`**, unlike the run log. A dialog keeps its own open
  state, which Escape changes without the route knowing; the URL is the one
  place that says whether a job is open.
- **The page follows the list's stream.** An event carries the row but not the
  facts, so it invalidates `['job', id]`; that works only while the list is
  mounted.
- **No page text.** `facts.text` is the whole page, navigation and footer
  included, and read as noise even folded under a `<details>`; the page shows
  the parsed description, or only the facts and the posting's link without one.
- **Scraped markup never renders.** The description is markdown, shown by
  `react-markdown`, which prints raw HTML in it as text and blanks a
  `javascript:` link. Chosen over
  `markdown-to-jsx` for its reach and safe defaults; measured 2026-09-25 with
  `vite build`, it takes the bundle from 115 to 149 KB gzipped (28 KB for the
  other). `prose` comes from `@tailwindcss/typography`, since preflight strips
  every list marker and margin.
- **A posting's headings nest under the page's.** `nestHeadings` renumbers the
  levels a description uses to h3 and on, in order: Lighthouse failed heading
  order on a posting that went from `##` to `####`, and its `#` rendered at 30px
  over a 14px page title. `prose` styles h1 to h4 only, hence
  `prose-headings:font-semibold` for the deeper ones.
- **Two `<main>` elements, one landmark.** The list's is `inert` under a job's
  page, so a screen reader and axe find only the page's; the tests look for the
  same.

## The whole row is the title's link

The title link's `::after` covers its row (`ROW_LINK` in
[JobsPage.tsx](./pages/JobsPage.tsx)), so a click anywhere on the row opens the
job, and a middle-click opens it in a new tab, with no click handler. The posting
address, the ghost chip, the `+N` addresses and the seen time sit above the
cover (`OVER_ROW_LINK`) to keep their own click or tooltip, at `z-[1]`: the sticky
header is `z-10`, and a row painted at 10 would run over it. happy-dom does no
hit-testing, so no unit test can click the cover. Checked 2026-09-25 in headless
Chromium at 1280 and 390 px: `elementFromPoint` finds the title link over the
site, company and status cells, and a real click on the company cell opens the job.

**The title is set as text** (2026-09-30): no link colour, no underline, bold until the job is opened, because the row is the link. It stays the link's content, so a screen reader still names the row's link by the job's title.

## The list is a grid from `lg` up, and cards below

From `lg` (1024px) the table is a CSS grid and each row a subgrid of it, so the cells
line up across rows while each track comes from `COLUMNS`: the title takes width
first, up to 30rem, and the URL gets what is left, down to 6rem. Below `lg` each row
is a card, a line per cell, with site, title and company first.

- **One breakpoint holds now, where none did for the `<table>`.** A table column
  never shrinks below its content, so the width the list needed moved with the rows
  (973-1154px, measured 2026-09-23 and 25), a fixed `md` breakpoint left a sideways
  scrollbar at 772px, and a hook measured the table instead. A grid track cuts its
  content at the width it is given, so no row can widen the list.
- **`lg`, not `md`:** at 768px the fixed tracks (posted, seen) and the floors (title,
  URL) leave site, company and status a few pixels each.
- **On a card the URL follows the company:** under the title it took taps meant for
  the row. `order` does it, so the grid keeps title and URL side by side.
- **Roles are spelled out** on the table, its rows and cells: some browsers drop a
  table's semantics once its display changes.

Measured 2026-09-25 in headless Chromium on a copy of the live store, All tab, two
pages: title and URL were 480/602px wide at 1920, 480/122 at 1440, 403/96 at 1280 and
334/96 at 1024; no sideways scroll at any width, headers aligned to the pixel.

## Text clears WCAG AA on every surface a row paints

The list's text is 10-12px, where AA asks 4.5:1. [tokens.test.ts](../tests/tokens.test.ts)
reads [index.css](./index.css) and measures every text colour on the page, the
header tint, the hover tint and the new-row tint, and on its own fill. shadcn's
defaults failed: Lighthouse measured `--muted-foreground` at 4.42 on the header
and 4.43 on a new row, and white on `--destructive` at 3.59 (2026-09-25).

- **A read row's address is violet** (`--link-visited`), the web's visited colour.
  Muted with the rest of the row, it no longer read as a link. The title is text,
  muted with its row.
- **Dates are monospace** (`DATE_FONT`), set on the value and not the cell: a
  card's label is the cell's `::before` and takes the cell's font.

Lighthouse 13.4, 2026-09-25, on a production build over a copy of the live store,
in Chrome 154 with a window: accessibility 100 on the list (All tab, a third of
the rows read, three new) and on a job page, desktop and mobile; it was 95 and 97.
Two readings are not the app's:

- **Performance 63-64 in the windowed browser.** Every display was asleep, and
  Chrome drew under XWayland only (Wayland paints nothing then: Lighthouse fails
  with NO_FCP). One unattributed ~2s task gave 1.7s of blocking time; headless
  Chrome 154 on the same build read 99 with none.
- **A job page's CLS of 0.22 on a phone** is the list underneath, which shifts when
  its tab counts arrive, under a page that hides it.

SEO reads 82 for a meta description and a robots.txt, which a dashboard with no
public address has no use for.

## The list is paged on an id, never on an offset

`/api/jobs` is keyset-paged: `?before=<id>` returns rows older than that id.
An offset would have every page shift under the reader as the classifier
inserts rows at the head — which is what the dashboard is for.

`useInfiniteQuery` owns the paging and the cache; `getNextPageParam` reads the
server's `next`. Pushed events patch that cache in place through `applyEvent`,
which puts a new row in the **first** page and leaves every page's cursor alone,
so a burst of arrivals cannot disturb where the next page starts.

Two things about the load trigger are load-bearing, both learned from it
breaking:

- **`pageCount` is in the effect's dependencies.** A fetch fast enough to flip
  `isFetchingNextPage` inside one render batch changes nothing else the effect
  watches, and paging stops dead after a single page.
- **The sentinel is `useInView` from `react-intersection-observer`, not a
  hand-rolled observer.** The hand-rolled one was re-armed on every list change;
  under a live fetch run each pushed row tore it down, and an observer
  disconnected before its first callback lands reports nothing. The list stopped
  loading exactly while entries streamed in.

`tests/useJobs.test.tsx` covers both against a fake API that pages the way the
real one does. It needs explicit `cleanup()` and `setupIntersectionMocking()`:
this repo runs vitest without `globals`, so neither library registers its own
`afterEach`.

## The streams are WebSockets

The job events and the run log were two `EventSource` streams per tab until 2026-10-02. A browser keeps six HTTP/1.1 connections per origin for all its tabs together, so the list and two job pages held all six, and every request after that waited for one of them to close.

- **Measured 2026-10-02 on the live dashboard** in a headed Chromium: the list, then eight job pages opened from it with Ctrl+click. Two loaded; the rest never got their job, and the list could make no request at all. Every endpoint answered in 1-125 ms, so the API was never the limit.
- **Chromium pools WebSockets apart**: 255 per host against 6 for everything else (`client_socket_pool_manager.cc`), so two sockets a tab cost the pages nothing.
- **`tests/e2e/dashboard-tabs.test.ts` pins it**: the list and eight job pages in background tabs, then a live event and a fresh request from the list. On the SSE build it failed after 50 s with six job pages unloaded; on sockets it passes in 6 s.
- **partysocket reopens a socket after any close**, an API restart included: 3 s after the drop, then backing off to 10 s. It reads the URL on every opening, so the log resumes from the cursor held then.
- **The URL is relative** (`/api/events`): browsers open it on the page's origin since Chrome 125, Firefox 124 and Safari 17.3, behind Vite, portless and the phone's LAN address alike.
- **The API refuses a socket from any other origin**, because CORS does not cover sockets ([API notes](../../api/src/CLAUDE.md)).
- **The dev proxy is an object with `ws: true`.** Vite's string form also sets `changeOrigin`, which rewrites `Host` to the API's, so every socket from the dev server would be refused as cross-origin. `tests/vite-config.test.ts` pins both.

## The run control holds the log itself

`useFetchRun` keeps the run's output in its own state rather than the query
cache, which is keyed on arguments a moving cursor would keep invalidating. It
reads `/api/fetch/log`, a second socket beside the job stream. Three decisions
in it are load-bearing:

- **A frame is safe to apply twice.** Run and Stop answer the log from the
  hook's cursor, and the socket pushes from the same one, so a frame can repeat
  lines an answer carried. The hook drops what it already has rather than
  appending it again.
- **A new run replaces the log; it does not extend it.** Each run is its own
  record on the API, numbering its lines from 0, so the hook watches `runId`
  and swaps the held lines rather than appending. Every request carries the
  cursor *and* its run: a cursor the API cannot match to the current run is
  read as 0, so a stale one shows the new run's head rather than skipping it.
- **The tail is followed only from the tail.** A run appends for minutes, and
  scrolling back to read a site's output would be yanked away on every frame.
  The scroll handler records whether the reader is within `AT_BOTTOM_PX`.
- **Nothing here reads an exit code.** The API settles each run's `outcome` —
  `running`, `finished`, `stopped`, `failed` — because a stop and a failure
  both arrive as exit 1. The status says it in a word (done, canceled, failed)
  or counts the time while running; the run's last log line, which carries the
  pid and the code, is its tooltip.
- **Run never moves.** The header's controls sit at its right edge, so Log goes
  before Run, and Run and the status take one width each: 64px for Run or Stop,
  56px for the widest status, "119m 59s" at 52px. On a phone the Site health
  label is for screen readers only, or the row cut the status at 360px. Checked
  2026-09-25 in headless Chromium, each outcome faked on `/api/fetch/log`: Run
  at one x in every state at 1440, 390 and 360px; 320px still cuts "canceled".

**The log is a native `<dialog>` opened with `showModal()`**, as are the site
health dialog and the model alert, all through [ui/modal.tsx](./components/ui/modal.tsx), not a positioned
panel. It was an `absolute` dropdown under the header first, and the list's
sticky table header rendered straight over it — a positioned element only
outranks what shares its stacking context. `showModal()` puts the dialog in the
browser's **top layer**, which no `z-index` on the page can reach, and it brings
the backdrop, the focus trap and Escape-to-close with it. Backdrop clicks target
the dialog element itself, never a child, which is how the click handler tells
them apart.

## The model-down alert sits in the shell

When `/api/health` carries a `modelOutage`, [ModelDownDialog.tsx](./components/ModelDownDialog.tsx) opens a modal `<dialog>`: jobs in a row got no answer, the last error, and a link to Settings to change the model. Three decisions:

- **Rendered in [App.tsx](./App.tsx), not in the list.** The list is `inert` under a job's page, and a dialog inside it cannot be clicked. `tests/App.test.tsx` fails if it moves in.
- **No resume button.** The API holds the queue until the next fetch run declares itself, so Run is the way on; the dialog says so.
- **Closed per outage, in localStorage** (`since` of the one closed). Following the Settings link closes it too, so coming back with a new model finds the list and its Run button, not the dialog. The next outage opens it again.

A `{type:'model'}` event on `/api/events` invalidates `['health']`, so an open dashboard shows it as it happens. The stream lives with the list, so every opening of it reads `['health']` again (a return from Settings, where nothing listened), and a reopening after the API went away reads every streamed query again. The socket reopens itself after an API restart (above).

## Site health is the API's verdict

`SiteHealth` renders `/api/site-health` as one `<details>` row per site: the
counts as an icon row with tooltips, the problems as badges, and behind the
summary the reasons, the listing streak and the first postings behind each
count. Four decisions:

- **The dashboard never computes a verdict.** `problems` comes from core
  ([health/CLAUDE.md](../../core/src/health/CLAUDE.md)), so the CLI, the API
  and the button agree; the button turns destructive with the count of sites
  that carry one.
- **The dialog's window follows the list's until one is picked.** It offers the
  same `RangeSelect` as the list, plus `week`, and reads the list's `range` off
  the URL until the reader changes it in the dialog; changing it there never
  moves the list. `week` is left out of the select when `MAX_AGE_DAYS` is 7, or
  two options would read the same.
- **Walls get a section above the rows.** A person clears a login wall or a
  CAPTCHA in the PostingWatch browser, while every other problem needs a handler fix.
  The section takes the verdict from `problems`, and since-when and the landed
  page from `listing.wall`.
- **Native `<details>`, native `<dialog>`.** The accordion needs no state, and
  the dialog is `showModal()` for the same top-layer reason as the run log.
  Nothing interactive sits inside a `<summary>`; the sample links are in the body.

The report is one query per window (`['site-health', days]`), 30 s stale, and
the job stream invalidates it with the counts so the chip follows a running fetch.
Coming back to the tab refetches it too (below).

**Mark read** quiets the button until something is new or worse. What it keeps, and why:

- Each flagged problem's whole percent (core's `shares`, as the badge shows it), in this browser's localStorage, like the rows' read state; the phone keeps its own.
- Worse is the share rising past that percent, never a count: the window slides, so a count moves with how often the fetcher runs.
- The listing problems have no share and stay read while they last: the zero streak grows every fetch on its own.
- A mark goes once a report stops flagging its problem, so a problem that clears and comes back warns at any share.
- One set of marks per window: a breakage flagged over three days can be diluted under the threshold over a month, and one shared set would forget its mark on a look at the month.

## Coming back to the tab refetches everything on screen

The client's default is `refetchOnWindowFocus: 'always'`, so a regained focus
refetches every query on screen, fresh or not. The list used to opt out and lean
on the job stream, but a fetch run changes site health and the degraded banner
without a job event, and on 2026-09-27 a wall showed only after a reload.

- **Focus is the window holding the input focus** (`trackWindowFocus`), not only
  a visible tab. TanStack Query 5 listens to `visibilitychange` alone, and a tab
  on screen beside a terminal on a tiling WM never turns hidden.
- **Only a focus lost and regained counts.** The state is seeded at start, and a
  browser reports one return as both a focus and a visibility change; either way
  it is one refetch.
- **The settings form keeps its opt-out.** Its draft is seeded once, so a refetch
  under it would only cost a request.

## The Ghost tab is not a status

A likely ghost shows in its status tab and in Ghost, so `FILTER_SPEC` in
[list.ts](./list.ts) gives each tab statuses plus an optional `ghost` flag
rather than a status list. The list, the cache and the counts all read it:

- `matchesFilter` checks the verdict as well as the status, so `applyEvent` drops a row from Ghost the moment its verdict clears.
- `/api/jobs/counts` carries `ghost` beside the six statuses. `countOf('all')` sums the statuses only; adding `ghost` would count those jobs twice.
- `GHOST_AS_DROPPED` moves a ghost into Dropped at read time, on the API. The settings save (`useSaveSettings`) invalidates `jobs` and `counts`, so the tabs re-bucket without a reload.

The chip's tooltip lists each signal with what tripped it (`reposted: Reposted 2 hours ago`), one per line.

## Freshness is a moving window

The highlight window (5/10/15/30 min, default 15) is compared against a `now`
that a 30 s interval advances. Without the tick a row stays highlighted long
after it ages out, because nothing else re-renders an idle list.
