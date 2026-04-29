---
name: "my.greenhouse.io"
url: "https://my.greenhouse.io/jobs?query=react&date_posted=past_five_days&work_type[]=remote"
enabled: true
# CSS selector to scope content sent to the LLM (keeps tokens low)
selector: "body"
# Extra ms to wait after page load (increase for slow SPAs)
waitMs: 2000
# Set to false to temporarily disable this site
---
## What to extract

Look for job listings on this page. For each listing extract:

- **id** — the most stable unique identifier available: a `data-job-id` attribute,
  the numeric part of the job URL, or any other unique token. This field is mandatory.
- **title** — the job title / position name
- **company** — the hiring company name
- **location** — city, country, or "Remote"
- **salary** — salary range if shown (omit if not visible)
- **posted** — date or relative time the listing was posted (e.g. "2 days ago")
- **url** — the full URL to the individual job posting detail page

## Return format

Return a JSON array. Every element must have at least `id` and `title`:

```json
[
  {
    "id": "job-12345",
    "title": "Senior Frontend Engineer",
    "company": "Acme Corp",
    "location": "Remote",
    "salary": "$90k–$120k",
    "posted": "1 day ago",
    "url": "<actual URL from the page — never invent or guess URLs>"
  }
]
```

## Site-specific notes

<!-- Edit this section after reviewing the page:
     - Which CSS selector scopes the listing area? (update frontmatter: selector)
     - Does the page use infinite scroll? (consider increasing waitMs)
     - Are there additional fields worth extracting?
-->
