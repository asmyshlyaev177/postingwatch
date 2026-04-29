Analyze this job posting page and extract details. Return JSON with these fields:
- **isJob** — true if this is a single job listing page, false otherwise
- **id** — numeric job ID or slug from the URL or page
- **title** — job title
- **company** — company name
- **location** — city/country or "Remote"
- **posted** — date or relative time posted (e.g. "2 days ago")
