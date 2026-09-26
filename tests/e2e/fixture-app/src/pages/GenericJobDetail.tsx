import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { Job } from '../fixtures';

/**
 * Generic job detail page with JSON-LD structured data.
 *
 * On SSR: renders synchronously with job data in the HTML.
 * On CSR: fetches /api/jobs/:id — body content loads asynchronously,
 *         letting tests verify the scraper waits for content hydration.
 */
export function GenericJobDetail() {
  const { id } = useParams<{ id: string }>();
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (job || !id) return;

    fetch(`/api/jobs/${id}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<Job>;
      })
      .then(setJob)
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p>Error: {error}</p>;
  if (!job) return <p id="loading">Loading…</p>;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    datePosted: job.datePosted,
    hiringOrganization: { '@type': 'Organization', name: job.company },
    jobLocationType: 'TELECOMMUTE',
    jobLocation: {
      '@type': 'Place',
      address: { '@type': 'PostalAddress', addressLocality: job.location },
    },
    description: job.description,
  };

  return (
    <article>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <header>
        <h1>{job.title}</h1>
        <p className="company" itemProp="hiringOrganization">{job.company}</p>
        <p className="location" itemProp="jobLocation">{job.location}</p>
        <p className="date">
          Posted: <time dateTime={job.datePosted}>{job.datePosted}</time>
        </p>
      </header>
      <div className="job-description" itemProp="description">
        {job.description.split('\n\n').map((para, i) => (
          <p key={i}>{para}</p>
        ))}
      </div>
    </article>
  );
}
