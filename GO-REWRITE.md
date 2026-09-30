# Go rewrite — scope, order and known traps

Estimate for porting jobbot from TypeScript to Go with no prior Go experience,
working with Claude. **11–15 weeks full-time**, 6–9 months at 10–12 h/week.

## What is in scope

Only `src/` gets ported — **14,137 lines**. Everything else stays in
TypeScript permanently, not as a deferred phase:

| Never ported | Lines | Why |
| --- | --- | --- |
| `scripts/llm-bench/` | 3,172 | evalite's watch UI and autoevals have no Go counterpart. The bench talks to Ollama over HTTP and reads fixtures off disk, so it keeps working against the Go bot unchanged. |
| `scripts/` (the rest) | 2,198 | Dev tooling — `origin_test`, `find-dependents`, `check-handlers`, the fetch/discover scripts, the shell wrappers. Run once, never shipped. |
| `dashboard/` | 1,021 | React + Vite, served as static files. The Go binary replaces `dashboard-server.ts`, not the UI. |
| `tests/fixtures/` | 100 files | Saved HTML. Format is language-neutral, reuse verbatim. |

Tests under `tests/` (10,366 lines) port alongside the module they cover, not
as a phase of their own. The per-phase estimates below include them.
`tests/remote-scope.test.ts` and `tests/relevance-score.test.ts` mention
`llm-bench` but exercise `src/` modules, so they port with everything else.

No module in `src/` exists only for the bench — every file is reached from
`src/` or `tests/` — so nothing further drops out of the 14,137.

An earlier figure in chat said 11–13 weeks over 19.5k lines. That counted
`scripts/` as port scope and was reasoned top-down. The table below is
bottom-up and supersedes it.

## Order of work

Each phase ends with its tests passing, so the port is verifiable throughout
rather than at the end.

| # | Phase | Lines | Weeks |
| --- | --- | --- | --- |
| 0 | Learn Go, spike on `simhash.ts` + `format-date.ts` + `utils.ts` | 166 | 1 |
| 1 | Foundations — `types`, `config`, `storage`, `debug`, `match`, `relevance-score`, `remote-scope`, `log-formats`, `sites`, `site-health`, `scheduler` | ~2,200 | 1.5–2 |
| 2 | `language.ts` + `location/` | 652 | 0.5–1 |
| 3 | `ollama.ts` + `merged-prompt.ts` | 1,011 | 1 |
| 4 | `handlers/` (47 files) + `ats/` | 5,868 | 2–2.5 |
| 5 | `browser.ts` + `stealth.ts` + `anti-bot/` | 2,553 | 3–4 |
| 6 | `scraper.ts` | 1,051 | 1–1.5 |
| 7 | `notifier.tsx` + `email-template.tsx` + `dashboard-server.ts` | 810 | 1 |
| 8 | Cutover and real-site shakeout | — | 1–2 |

Phase 5 is the one that slips. Everything else is translation; that one is
empirical work against live anti-bot systems.

## Dependency map

| TypeScript | Go | Note |
| --- | --- | --- |
| `chrome-remote-interface` | `chromedp` | Same CDP protocol. `browser.ts` assumes raw CDP semantics, so this is a rewrite of the 1,912 lines, not a swap. |
| `cheerio` | `goquery` | Direct equivalent, same jQuery-style selectors. Affects 45 files. |
| `franc` + `cld3-asm` | `pemistahl/lingua-go` | Replaces both — see below. |
| `chrono-node` | `markusmobius/go-dateparser` | Port of Python `dateparser`, handles relative phrases. Verify against fixtures. |
| `jsonrepair` | `kaptinlin/jsonrepair` | Direct equivalent. |
| `ollama` | `net/http` | JSON over HTTP, no client library needed. |
| `nodemailer` | `net/smtp` or `wneessen/go-mail` | |
| `node-cron` | `robfig/cron` | |
| `p-retry` | `cenkalti/backoff` | |
| `jsonc-parser` | `tailscale/hujson` | For `settings.jsonc`. |
| `iso-3166-2`, `i18n-iso-countries`, `iso-639-3` | `go:embed` the same JSON | Static tables, not logic. Under a day for all three. |
| `@nlptools/distance` | hand-port | 63 lines in `simhash.ts`, Hamming distance. |
| `ghost-cursor` | hand-port | Bézier path under Fitts's law, ~300 lines. See trap 4. |
| `react-email` | `html/template` | Rewrite, not port. |
| `vitest` | `go test` | Table-driven. |
| `express` | `net/http` | For `dashboard-server.ts`. |

## Traps

### 1. lingua-go collapses `language.ts` rather than replacing a call

The file runs two detectors because neither covers the range — franc is
unreliable under ~1000 chars, cld3 handles the short dense CJK postings.
Lingua targets short text specifically, so `config.languageMinChars`, both
`classify*` functions and the branch in `isAllowedLanguage` become one call.

The three ISO maps go too. Lingua's `Language.String()` returns `"English"`,
`"Russian"` — exactly what `ALLOWED_LANGUAGES` already holds — and
`IsoCode639_1()` gives the badge code. No `iso-639-3` table in this file, no
`cmn`/`zho` alias, no `bg-Latn` suffix stripping. Roughly 60 of the 107 lines
are deleted rather than translated.

Keep fail-open using `ComputeLanguageConfidenceValues`, which returns the
ranked distribution: a top score below threshold returns `{ok: true}`, the same
way `is_reliable` does today.

### 2. Do not restrict lingua to the allowlist

`WithLanguages(English, Russian)` is the obvious memory fix and it inverts the
filter. A restricted detector picks the best of its set, so a Chinese posting
scores as whichever of the two wins and `isAllowedLanguage` returns **true**.
Any subset must include the languages you expect to reject, which for a job
scraper is most of Europe plus CJK.

Use `WithLowAccuracyMode()` and lazy loading instead — lingua-go loads models
on first use unless `WithPreloadedLanguageModels()` is called. Measure RSS and
binary size before committing. The models are embedded, and a large binary
partly undoes the reason for porting.

### 3. Every detector swap needs a differential test

`tests/language.test.ts` and `tests/classify-language.test.ts` exist already.
Run the Go detector and the TS pair over one corpus and diff the verdicts.
Same method for `go-dateparser` against `chrono-node`. A disagreement is either
the new library being right on short text or a threshold that needs moving, and
neither is visible without the diff.

### 4. ghost-cursor is on the live path

`human-input.ts:68` calls `ghostPath` inside `humanMove`, which `humanClick`
feeds, which `humanClickSelector` feeds, and `browser.ts:1003` and `:1011` call
that. Decide whether the feature survives the port before budgeting it.

### 5. Go has no discriminated unions

`src/types.ts` and `src/handlers/types.ts` lean on them. The Go shapes are an
interface with a type switch, or a struct with a kind field and a validator.
Pick one and apply it everywhere — mixing the two across 47 handlers is how
this gets unpleasant.

### 6. The injected stealth JS ports unchanged

`stealth.ts` is 59 lines of Go string literals holding the same JavaScript.
Do not translate the payloads.

## What porting does not buy

Wall-clock is dominated by browser waits and Ollama inference. Go gives a
single binary and lower RSS, not speed. If deployment simplicity is the actual
goal, `node --experimental-sea-config` or a container is days of work rather
than months.
