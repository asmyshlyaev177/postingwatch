# Extension

The browser extension, Bedframe (Vite + crxjs) with Preact for the popup. A content script on linkedin.com reads the posting open in the right pane and hands it to the service worker, which posts it to `/api/jobs` as the same `JobFacts` a fetcher handler would parse, under the site name `www.linkedin.com`. From there the posting is the classifier's. In the search list, the content script covers each card the classifier's free checks would drop (work type, place, company, a copy of a posting sent lately), ticks each card whose posting the API took, and marks a likely ghost above the open description. The popup holds the API URL and the session's tally.

| Concern | Where |
| --- | --- |
| the content script: observe the page, read, cover, tick, send | [scripts/content.ts](./scripts/content.ts) |
| finding the open posting and reading its fields | [scripts/pane.ts](./scripts/pane.ts) |
| the cards of a search list and the posting id each shows | [scripts/cards.ts](./scripts/cards.ts) |
| covering a card, and why | [scripts/blocked.ts](./scripts/blocked.ts), [scripts/blocked.css](./scripts/blocked.css) |
| the tick on a sent card | [scripts/sent.ts](./scripts/sent.ts), [scripts/sent.css](./scripts/sent.css) |
| the card keys the API took, in the worker's IndexedDB | [scripts/sent-keys.ts](./scripts/sent-keys.ts) |
| the ghost marker and the read notice | [scripts/marker.ts](./scripts/marker.ts), [scripts/notice.ts](./scripts/notice.ts) |
| the service worker: send, resend, settings poll, places, badge | [scripts/service-worker.ts](./scripts/service-worker.ts) |
| the dashboard's Check New: open a row's posting behind, close it once the API drops it | [scripts/check-job.ts](./scripts/check-job.ts) |
| the bridge between the dashboard page and the worker (protocol in `packages/core/src/extension-bridge.ts`) | [scripts/dashboard-bridge.ts](./scripts/dashboard-bridge.ts) |
| the messages, storage keys and `DEFAULT_API_URL` | [scripts/shared.ts](./scripts/shared.ts) |
| the popup | [pages/main.tsx](./pages/main.tsx) |
| the manifest: hosts, permissions, scripts | [manifests/base.manifest.ts](./manifests/base.manifest.ts) |
| the text rules shared with the fetcher's LinkedIn handler | `packages/core/src/linkedin-rules.ts` |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| change the API URL default | `DEFAULT_API_URL` in [scripts/shared.ts](./scripts/shared.ts), built from `DEFAULT_API_PORT` in `packages/core/src/api-address.ts`; a user overrides it in the popup (`apiUrl` in `chrome.storage.local`) | `pnpm extension` |
| let the worker reach the API on another host | `host_permissions` in [manifests/base.manifest.ts](./manifests/base.manifest.ts) | `pnpm extension`, then remove and reload the extension |
| add a card cover rule | a `CoverReason`, a value function and its place in `coverOf` in [scripts/blocked.ts](./scripts/blocked.ts); a colour for `data-reason` in [scripts/blocked.css](./scripts/blocked.css); a setting it reads goes in `CoverSettings` and `pickCoverSettings` in [scripts/shared.ts](./scripts/shared.ts) | `pnpm vitest run packages/extension/tests/blocked.test.ts packages/extension/tests/cover-settings.test.ts` |
| read another field off the pane | `readPosting` in [scripts/pane.ts](./scripts/pane.ts), from `postingBlocks` only; add it to `SHOWN_FIELDS` and `FIELD_NAMES` in [scripts/notice.ts](./scripts/notice.ts) when every posting shows it | `pnpm vitest run packages/extension/tests/pane.test.ts` |
| change a LinkedIn text rule (badge words, posted-date shape, description selectors, closed wording) | `packages/core/src/linkedin-rules.ts`, which the fetcher's handler reads too | `pnpm vitest run packages/core/tests/linkedin-rules.test.ts packages/extension/tests/pane.test.ts` |
| bundle another core module | import it as `@postingwatch/core/<module>`; it and everything it imports must be free of `node:`, `config`, `db` and `debug` imports, since the bundle runs in every LinkedIn page | `pnpm extension` and `pnpm typecheck` |
| change how long a tick or a copy key is kept | `KEEP_SENT_MS` in [scripts/service-worker.ts](./scripts/service-worker.ts) (30 days, LinkedIn's widest date filter), `KEEP_KEYS_MS` in [scripts/sent-keys.ts](./scripts/sent-keys.ts) (3 days) | `pnpm vitest run packages/extension` |
| change how long a check waits for its tab, or what it may open | `CHECK_WAIT_MS` (25 s, under the 30 s after which Chrome stops an idle MV3 worker and loses the check) in [scripts/check-job.ts](./scripts/check-job.ts), and `linkedInPostingOf` in `packages/core/src/url.ts`, which the dashboard's run splits its lanes by too; `ANSWER_WAIT_MS` (45 s) in [scripts/dashboard-bridge.ts](./scripts/dashboard-bridge.ts) stays longer than the worker's 10 s GET plus `CHECK_WAIT_MS`, so the worker's `unread` arrives first | `pnpm vitest run packages/extension/tests/service-worker.test.ts packages/extension/tests/dashboard-bridge.test.ts` |
| build and load it | `pnpm extension` writes `packages/extension/dist/chrome`; load that folder unpacked at `chrome://extensions` (Developer mode) | after a rebuild, remove the extension and load it again |

Load it in the browser you read LinkedIn in, signed in, never the scraping browser (`pnpm start-browser`): there it would submit every posting the fetcher opens. Chromium can keep an unpacked extension's old service worker while it re-reads the content script on every page, so a stale worker answers new page scripts with nothing; a version bump does not replace it, removing the extension does.

## Rules

- Nothing is harvested off the list. Reading a posting needs a signed-in page, and the scraping browser is not one, so the page sends only the posting it shows, once per selection, from the visible tab. A posting the API never got stays with the worker, which sends it again after the next posting the API takes or at the minute poll.
- The pane is found from its own `/jobs/view/<id>` link, the nearest ancestor of the description that links to the id the URL names (`currentJobId` on a search, the path on a posting's own page). A pane still showing the previous posting is never sent under the new id; the content script waits, and after 5 s (`UNREAD_GRACE_MS`) shows the notice instead.
- On a posting's own page the pane must also hold the header's meta line above the description, because that page links to itself from below the description too. A search pane stops at its title link, because the list's cards above it carry meta lines of their own.
- On a posting's own page a block LinkedIn keys with the posting id (`JobDetails…_<id>` in `componentkey`) counts as a link, because the badges are that page's only links to itself and on some postings they are plain text (2026-12-14). A search pane ignores the keys: they sit nearer the description than its title link and would cut the header off.
- `text` is the posting's own blocks only: the pane's header blocks above the description, and the description, without button labels, and without the "People you can reach out to" section that names the hiring team and the reader's contacts (`stripHiringTeam` in `core/linkedin-rules.ts`, 2026-10-24; the dashboard's hand-off to PostingFit sends `text` on when a posting has no parsed description, so the names must not be stored). Premium, "About the company" with the company's posts, and more jobs are never sent, because the API fingerprints `text` to merge copies and runs its keyword check over it.
- Header fields are read only above the description (`isAbove`); what follows it belongs to other postings. A field the page lacks is left out rather than read off another posting, and the notice names it.
- A posting shown without a work-type badge on a signed-in page is on-site (`UNLABELLED_WORK_TYPE`): LinkedIn leaves the arrangement off many on-site postings.
- A signed-out (guest) page never shows the arrangement (checked on a logged-out `/jobs/view/` page, 2026-11-05), so there the reader states no work type at all (`isGuestPage` in `pane.ts`); the on-site default would make every Check New read under an expired session drop its posting and close the tab. Card covers keep the default.
- The text rules both LinkedIn readers share (`isPostedDate`, `workTypeOfBadge`, `skipReasonOf`, the description selectors) live in `core/linkedin-rules.ts`, so the fetcher's cheerio handler and this live-DOM reader reach the same verdicts. `stripHiringTeam` lives there too but only this reader calls it: the fetcher's scraping browser is never signed in, so its pages have no sidebar. That file imports nothing with a Node dependency, for the bundling reason above.
- A card is covered by the rules that drop the posting, in the classifier's gate order where it matters: `matchesBlacklistedCompany`, then a copy, then `isWorkTypeMismatch`, then `locationExclusion`, then `isBoundByPlace` with `locationVerdict`. A blacklisted company is never worth a look and a copy's first card was already judged; a work type or a place can change.
- The city list stays in the API. The page asks `POST /api/places` (through the worker, because a page request carries LinkedIn's origin and the API's CORS turns it away) how the list reads each card's place and goes by that answer; until it answers, the gazetteer alone stands in, which leaves a bare city ("Ramat Gan (Hybrid)") uncertain and its card uncovered. The model's country fallback never runs here, so "Greater Karachi Area" stays uncovered unless the list names the city.
- A cover never holds a `<p>`, and the tick is a `<span>`: a card is read by counting its paragraphs (title, company, location).
- LinkedIn's dismiss button stays above the cover, and a dismissed covered card fades (CSS only, from the button's relabel).
- A card's copy key is its shown title plus its logo URL without the query, which LinkedIn signs afresh on each load. A card without a logo gets no key: companies that show none hardly ever post one opening twice. Keys live in the worker's own IndexedDB, because a content script's IndexedDB is LinkedIn's.
- Cover settings (`workTypes`, `excludedLocations`, `allowedLocations`, `blacklistedCompanies`) come from `GET /api/settings` at worker start and every minute into `chrome.storage.local`; a failed read keeps the last ones, so an API restart does not uncover the cards. A change reaches every open page through `storage.onChanged`, no reload.
- Every DOM writer (`showBlocked`, `showSent`, `showMarker`, `showNotice`) writes only on a change: the observer that calls it sees its writes and would call it again.
- The badge counts what the worker holds, not the API's backlog; `!` means the last send failed. A 4xx is a body the API will never take, so it leaves the count without a retry.
- `host_permissions` names loopback and `*.localhost` so the worker reaches the API by permission rather than CORS; the content script runs on every LinkedIn page, not only `/jobs/`, because the jobs list is reached by in-page navigation, which injects nothing.
- The bridge runs on every loopback page, but the worker honours `dashboard-hello` and `check-job` only from the page whose origin is the configured API URL's. A refused hello makes the bridge post `refused` once, so the dashboard can name the API URL rather than a missing extension. The page sends a job id, never a URL: the worker reads the URL from `GET /api/jobs/:id` and opens only `http:`/`https:`, so a hostile page can at most open postings already on record.
- A check tab is exempt from the visible-tab rule (`is-check-tab`): it is opened behind on purpose, and its read is the point. Every other hidden tab still sends nothing.
- The exemption covers only the posting the URL named at load, until the worker confirms it: a kept tab the user browses on in is an ordinary tab again. The page asks the worker once at load, never per pass, because every hidden LinkedIn tab would wake the worker.
- A row that no longer passes when its turn comes (a fetch or another tab dropped it meanwhile) is `skipped`, with nothing opened.
- The LinkedIn link is the first of the job's `urls`, then `url`, whose canonical form is a `/jobs/view/` link, because a merged job's `url` can be another board's; only with none is `url` opened as another board's posting (`opened`).
- A check tab is opened by the canonical id-only link, because `openJobId` reads only that form, and its send always reaches the API (the page's `verdicts` are per tab), so the outcome is the API's current answer.
- Unsure means the tab stays open: a check closes its tab only on a `known` answer whose `id` is the job the dashboard asked about, with `jobStatus: 'dropped'`, for the posting it opened. No answer in 25 s, a tab the user closed, or an answer about another posting or another job leaves it open (`unread` or `kept`), because a closed tab can hide a valid posting.
- A check never closes the tab the user is looking at: an active tab, or one Chrome fails to close, answers `kept`. The check leaves the pending map, its timer cleared, before any await, so the wait running out mid-close cannot answer `unread` for a tab being closed.

## Tests

`pnpm vitest run packages/extension` runs the package's tests under happy-dom against captured LinkedIn markup: the search list in `tests/fixtures/`, the posting pages in `packages/fetcher/tests/fixtures/`, shared with the fetcher's LinkedIn handler tests. A LinkedIn layout change shows up as a failing `pane.test.ts` or `blocked.test.ts` fixture first and as the read notice on the page second.
