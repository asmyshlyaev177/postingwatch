# LinkedIn extension

An optional extension for Brave, Chrome and other Chromium browsers. While you browse LinkedIn's job search, it covers the jobs your rules drop, marks likely ghost jobs, and sends each posting you open to PostingWatch.

> **LinkedIn doesn't allow this kind of extension.** Its [rules](https://www.linkedin.com/help/linkedin/answer/a1341387) forbid extensions that read its pages or change how they look, and it can restrict accounts that use them. The rest of PostingWatch reads LinkedIn signed out and doesn't involve your account.

## Add it to your browser

1. In the PostingWatch folder, run `pnpm extension`. It builds the extension into `packages/extension/dist/chrome`.
2. Open `chrome://extensions` and turn on Developer mode.
3. Press Load unpacked and choose that folder.

To update it, build it again, remove it on that page and load it again. A reload alone can leave the old version running in the background.

Don't add it to the browser PostingWatch searches with, because it would send every posting opened there a second time.

## What it does

Open a posting in the right pane of a jobs search and it is sent to `POST /api/jobs` with the same facts the fetcher's LinkedIn handler would parse: title, company, location, work type, posted, description, applicant count. The classifier treats it like any other submission, so the dashboard shows the verdict under its site, `www.linkedin.com`. A posting the API judges a likely ghost gets a marker above its description naming the signals, and the popup counts them. The toolbar badge counts the postings the extension sends. A posting is counted the moment it is read. The ones the API has taken drop off together once 6 s pass with no new posting. A posting the API never got stays counted, and `!` marks a failed send. The service worker keeps its facts and sends it again after the next posting the API takes, or within a minute, so a posting you left while the API was down still arrives. The popup holds the API URL (`http://127.0.0.1:1356` by default), this session's tally and the last error.

In the search list, a card the classifier would drop is covered with the reason: a work type not in `WORK_TYPES` (`Work Type: On-site`), a place on `EXCLUDED_LOCATIONS` (`Location: Bengaluru, Karnataka, India`), a hybrid or on-site place outside `ALLOWED_LOCATIONS` (`Location: London`), or a company on `BLACKLISTED_COMPANIES` (`Company: <company>`). LinkedIn's dismiss button stays on top, and a card you dismiss fades. The settings come from `GET /api/settings` when the service worker starts and every minute, so a change in the dashboard reaches an open page within a minute, no reload.

A card whose posting the API took, new or already known, gets a green tick in its bottom-right corner, in every open list. The extension remembers each posting it sent for 30 days, across browser restarts.

A card with the exact title and the company logo of a posting the API took in the last 3 days is covered as `Duplicate?`, whatever its location, since a company often posts one opening in many places. A card without a logo is never saved or labelled. The service worker keeps those keys in its own IndexedDB, and stores one only after the API answers the send without an error.

An excluded place is matched as the classifier matches it before asking the model: by an entry it names, or by the country it resolves to. A place that resolves to no country, such as `Greater Karachi Area`, stays uncovered unless the list names the city.
