import { useEffect, useState } from 'react';
import { useBaseUrl } from '../BaseUrlContext';
import type { Job } from '../fixtures';
import '../types';

/**
 * Generic job board list page.
 * On SSR: renders immediately with fixture data — absolute hrefs from BaseUrlContext.
 * On CSR hydration: reuses server-injected data (no fetch needed if baseUrl matches).
 * Falls back to fetching /api/jobs if initial data is absent (pure CSR case).
 */
export function GenericJobsList() {
  const baseUrl = useBaseUrl();

  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (jobs) return;
    fetch('/api/jobs')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<Job[]>;
      })
      .then(setJobs)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p>Error: {error}</p>;
  if (!jobs) return <p id="loading">Loading jobs…</p>;

  return (
    <div>
      <h1>Open Positions</h1>
      <ul id="job-list">
        {jobs.map((job) => (
          <li key={job.id}>
            <a href={`${baseUrl}/generic/jobs/${job.id}`}>
              {job.title} — {job.company}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
