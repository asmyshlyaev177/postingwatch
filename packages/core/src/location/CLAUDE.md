# Location

| Concern | Where |
| --- | --- |
| the allowed-place verdict, and the resolver behind it | [place-resolve.ts](./place-resolve.ts) |
| countries, subdivisions and the aliases postings use; the extension bundles it | [gazetteer.ts](./gazetteer.ts) |
| the server's city list, read from `cities.tsv` | [cities.ts](./cities.ts) |
| the `EXCLUDED_LOCATIONS` verdict, on the same resolver | [excluded.ts](./excluded.ts) |
| continents and trade regions ("EMEA") | [regions.ts](./regions.ts) |

## The allowed-place rule

- The screen drops a hybrid or on-site posting only when no place in it can be an allowed one; anything uncertain goes on to the LLM, which reads the whole posting (decided with Alex 2026-10-03).
- An uncertain place costs no model call of its own: the merged prompt runs for every posting that passes the screen, and `remote-scope.ts` judges the places it names with the same verdict.
- A place is certain when every part that names a place allows one country ("Atlanta" ∩ "Georgia" ∩ "United States" = US), or when it lists only countries.
- City plus state only breaks a tie, never removes the last candidate: "San Francisco, CA" is the US because El Salvador's San Francisco is not in its CA region, while GeoNames and ISO spell regions differently ("North Holland", "Noord-Holland").
- Not allowed means no reading of the place is allowed: "Paris" (FR, US) drops, while "Georgia", "EMEA" and "Tbilisi, Georgia, United States" never do.
- With an allowed town (tbilisi), a place certain only of the town's country stays uncertain.
- The extension cannot carry the city list, which costs the API 53 MB of heap, so it asks the API (`POST /api/places`) how the list reads each card's place and covers by that answer. Until the API answers, or while it is down, it runs the rule on the gazetteer alone, which leaves a bare city ("Ramat Gan (Hybrid)", as LinkedIn often words a card) uncertain and its card uncovered: Alex found such cards uncovered on 2026-10-04.
- A posting that may be remote is bound by no place: "remote worldwide, or on-site in London" passes whatever London is.

## The excluded-place rule

- Excluded only when every place listed is certainly in an excluded country or names an excluded town: "Poland - Romania - Ukraine" hires in Poland. The old rule dropped a list for any one country, and read "South", "East" and "West" as Cameroon's regions ("Rotterdam, South Holland" dropped).
- A region is never excluded: "South Asia" may hire outside the list, and the model judges where a remote posting hires.
- An uncertain place ("Kochi": India or Japan) asks the model its country; a place naming none ("Remote") asks nothing.
- The list is a blocklist: a remote posting placed in an excluded country drops even when its text says the team hires anywhere (Alex, 2026-10-03). A place neither allowed nor excluded is the model's, which reads where the posting hires.
- A field reading only "Worldwide" or "Anywhere in the World" names no place, so it costs no country lookup.

## Measured 2026-10-03

On the store's 8,822 rows (2,618 distinct locations, 2026-09-19..10-03) and the cases in `../../tests/location/place-cases.ts`:

| | Server (city list) | Gazetteer alone |
| --- | --- | --- |
| wrong certain answers on the labeled cases | 0 | 0 |
| rows resolved with certainty | 87.8% | 75.5% |
| screen under `tbilisi, georgia`: dropped / to the LLM / allowed | 92.3% / 7.3% / 0.3% | 86.7% / 12.9% / 0.3% |

Under the live `EXCLUDED_LOCATIONS` (8,915 rows with a place): the old rule excluded 1,305 and asked the model the country of 1,847; this one excludes 1,322 and asks of 275.

The scripts behind it are in `developer/jobbot-place-research/` (outside this repo).

## The city list

- GeoNames cities of 15,000 people or more (34,152), CC BY 4.0: credit GeoNames wherever the data ships. `pnpm tsx scripts/build-cities.ts` refreshes it.
- 15,000 rather than 1,000: the larger list added 0.2 points of coverage for three times the heap; an unknown small town just leaves the place uncertain.
- Alternate names are kept when they are proper Latin names, or native scripts for cities of 100,000 or more; machine transliterations, codes, and names another city, country or region bears are dropped (Warner Robins was once "York").
- Not country-state-city: GPL-3.0 and no population. Not the GeoNames npm packages: 2023 snapshots with about 180 downloads a week.
