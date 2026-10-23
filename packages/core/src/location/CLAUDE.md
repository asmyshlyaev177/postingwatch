# Location

How a posting's place is read. Two screens run before any model call: the allowed-place screen drops a hybrid or on-site posting whose place cannot be one of `ALLOWED_LOCATIONS`, and the excluded-place screen drops a posting placed in an `EXCLUDED_LOCATIONS` country. Both read places through one resolver over a gazetteer (countries, subdivisions, the aliases postings use) and, on the server only, a city list. Anything the resolver cannot settle goes on to the model, which reads the whole posting.

| Concern | Where |
| --- | --- |
| the two screens `classify.ts` calls, and the hybrid/on-site switch | [location.ts](./location.ts) |
| the resolver and the allowed-place verdict | [place-resolve.ts](./place-resolve.ts) |
| the `EXCLUDED_LOCATIONS` verdict, on the same resolver | [excluded.ts](./excluded.ts) |
| the country of a place the gazetteer cannot settle | [country-resolve.ts](./country-resolve.ts) |
| countries, subdivisions and city aliases; the extension bundles it | [gazetteer.ts](./gazetteer.ts) |
| the server's city list, read from `cities.tsv` | [cities.ts](./cities.ts) |
| the names the Settings location field suggests | [gazetteer-names.ts](./gazetteer-names.ts) |
| the `POST /api/places` answer the extension asks for | [place-verdicts.ts](./place-verdicts.ts) |
| continents and trade regions ("EMEA") with their member countries | [regions.ts](./regions.ts) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| teach the resolver a spelling postings use for a city | `CITY_ALIASES` in [gazetteer.ts](./gazetteer.ts) | `pnpm vitest run packages/core/tests/location` |
| add a region or change its member countries | `REGIONS` in [regions.ts](./regions.ts) | same |
| change when a hybrid or on-site posting drops | add the case to [place-cases.ts](../../tests/location/place-cases.ts), then `locationVerdict` in [place-resolve.ts](./place-resolve.ts) | same |
| change when a place counts as excluded | `locationExclusion` in [excluded.ts](./excluded.ts) | same |
| refresh the city list from GeoNames | `pnpm tsx scripts/build-cities.ts`, commit `cities.tsv` | same |
| change what the Settings location field suggests | `gazetteerNames` in [gazetteer-names.ts](./gazetteer-names.ts) | `pnpm test` |

A file the extension bundles ([gazetteer.ts](./gazetteer.ts), [excluded.ts](./excluded.ts), [place-resolve.ts](./place-resolve.ts), [country-resolve.ts](./country-resolve.ts)) imports no config, log or Node module: a runtime import would pull Node into every LinkedIn page. The city list stays on the server for the same reason, and because it costs 53 MB of heap.

## Allowed places (hybrid and on-site postings)

- A posting drops only when no place in it can be an allowed one. Anything uncertain goes to the model, which reads the whole posting; a lost valid posting costs more than a passed unrelated one.
- An uncertain place costs no model call of its own: the merged prompt runs for every posting that passes the screen, and `remote-scope.ts` judges the places it names with the same verdict.
- A place is certain when every part that names a place allows one country ("Atlanta" ∩ "Georgia" ∩ "United States" = US), or when it lists only countries.
- City plus state only breaks a tie, never removes the last candidate: "San Francisco, CA" is the US because El Salvador's San Francisco is not in its CA region, while GeoNames and ISO spell regions differently ("North Holland", "Noord-Holland").
- Not allowed means no reading of the place is allowed: "Paris" (FR, US) drops, while "Georgia", "EMEA" and "Tbilisi, Georgia, United States" never do.
- With an allowed town (tbilisi), a place certain only of the town's country stays uncertain.
- A posting that may be remote is bound by no place: "remote worldwide, or on-site in London" passes whatever London is.
- The extension covers a LinkedIn card by this rule too. It asks the API (`POST /api/places`) how the city list reads each card's place; until the API answers, or while it is down, it runs the rule on the gazetteer alone, which leaves a bare city ("Ramat Gan (Hybrid)") uncertain and its card uncovered.

## Excluded places

- Excluded only when every place listed is certainly in an excluded country or names an excluded town: "Poland - Romania - Ukraine" hires in Poland. Dropping on any one country read "South", "East" and "West" as Cameroon's regions, so "Rotterdam, South Holland" dropped.
- A region is never excluded: "South Asia" may hire outside the list, and the model judges where a remote posting hires.
- An uncertain place ("Kochi": India or Japan) asks the model its country; a place naming none ("Remote") asks nothing.
- The list is a blocklist: a remote posting placed in an excluded country drops even when its text says the team hires anywhere. A place neither allowed nor excluded is the model's, which reads where the posting hires.
- A field reading only "Worldwide" or "Anywhere in the World" names no place, so it costs no country lookup.

## Why the server has a city list (measured 2026-10-03)

On a live store of 8,822 rows (2,618 distinct locations) and the cases in [place-cases.ts](../../tests/location/place-cases.ts):

| | Server (city list) | Gazetteer alone |
| --- | --- | --- |
| wrong certain answers on the labelled cases | 0 | 0 |
| rows resolved with certainty | 87.8% | 75.5% |
| screen under `tbilisi, georgia`: dropped / to the model / allowed | 92.3% / 7.3% / 0.3% | 86.7% / 12.9% / 0.3% |

Under that store's `EXCLUDED_LOCATIONS` (8,915 rows with a place), the every-place rule excludes 1,322 rows and asks the model the country of 275; the any-one-country rule it replaced excluded 1,305 and asked of 1,847.

## The city list

- GeoNames cities of 15,000 people or more (34,152), CC BY 4.0: credit GeoNames wherever the data ships. `pnpm tsx scripts/build-cities.ts` refreshes it.
- 15,000 rather than 1,000: the larger list added 0.2 points of coverage for three times the heap, and an unknown small town only leaves the place uncertain.
- Alternate names are kept when they are proper Latin names, or native scripts for cities of 100,000 or more; machine transliterations, codes, and names another city, country or region bears are dropped (Warner Robins was once "York").
- Not country-state-city: GPL-3.0 and no population. Not the GeoNames npm packages: 2023 snapshots with about 180 downloads a week.
