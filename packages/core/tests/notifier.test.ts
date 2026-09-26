import { describe, it, expect, vi } from 'vitest';

vi.mock('#src/config.js', () => ({
  config: {
    dataDir: '/fake/data',
    notify: { to: '', from: 'JobBot <noreply@localhost>' },
    smtp: { host: 'smtp.example.com', port: 587, secure: false, user: '', pass: '' },
  },
}));

import { buildText } from '#src/notifier.js';
import type { SiteResult, SiteConfig } from '#src/types.js';

function makeSite(name: string, url = `https://${name.toLowerCase()}.com`): SiteConfig {
  return { name, url, key: name.toLowerCase(), selector: 'body', waitMs: 0, enabled: true };
}

// ── buildText ─────────────────────────────────────────────────────────────────

describe('buildText', () => {
  it('returns empty string when there are no results at all', () => {
    expect(buildText([])).toBe('');
  });

  it('returns empty string when all sites have no entries and no issues', () => {
    const results: SiteResult[] = [
      { site: makeSite('RemoteOK'), newEntries: [] },
      { site: makeSite('WFH'), newEntries: [] },
    ];
    expect(buildText(results)).toBe('');
  });

  it('includes site name, job title, and URL for new entries', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('RemoteOK'),
        newEntries: [
          {
            id: 'remoteok.com:12345',
            title: 'Senior React Developer',
            url: 'https://remoteok.com/jobs/12345',
          },
        ],
      },
    ];
    const text = buildText(results);
    expect(text).toContain('RemoteOK');
    expect(text).toContain('Senior React Developer');
    expect(text).toContain('https://remoteok.com/jobs/12345');
    expect(text).toContain('New Jobs');
  });

  it('includes company and location in entry metadata when present', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('Test'),
        newEntries: [
          {
            id: 'test:1',
            title: 'Frontend Engineer',
            url: 'https://example.com/jobs/1',
            company: 'Acme Corp',
            location: 'Remote',
          },
        ],
      },
    ];
    const text = buildText(results);
    expect(text).toContain('Acme Corp');
    expect(text).toContain('Remote');
  });

  it('renders the Login Required section for auth-blocked sites', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('LinkedIn', 'https://www.linkedin.com/jobs'),
        newEntries: [],
        authRequired: true,
        landedUrl: 'https://www.linkedin.com/login',
      },
    ];
    const text = buildText(results);
    expect(text).toContain('Login Required');
    expect(text).toContain('LinkedIn');
    expect(text).toContain('https://www.linkedin.com/jobs');
  });

  it('includes the redirect URL when the site landed somewhere different', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('Test', 'https://example.com/jobs'),
        newEntries: [],
        authRequired: true,
        landedUrl: 'https://auth.example.com/login',
      },
    ];
    const text = buildText(results);
    expect(text).toContain('https://auth.example.com/login');
  });

  it('does not show redirect when landedUrl equals the site URL', () => {
    const site = makeSite('Test', 'https://example.com/jobs');
    const results: SiteResult[] = [
      {
        site,
        newEntries: [],
        authRequired: true,
        landedUrl: site.url,
      },
    ];
    const text = buildText(results);
    // landedUrl same as site.url — redirect line should be absent
    expect(text).not.toContain('landed:');
  });

  it('renders the Bot Protection section for bot-blocked sites', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('Wellfound', 'https://wellfound.com/jobs'),
        newEntries: [],
        botBlocked: true,
      },
    ];
    const text = buildText(results);
    expect(text).toContain('Bot Protection');
    expect(text).toContain('Wellfound');
    expect(text).toContain('https://wellfound.com/jobs');
  });

  it('renders all three sections when results are mixed', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('RemoteOK'),
        newEntries: [{ id: 'a', title: 'React Dev', url: 'https://remoteok.com/jobs/1' }],
      },
      {
        site: makeSite('LinkedIn', 'https://linkedin.com/jobs'),
        newEntries: [],
        authRequired: true,
      },
      {
        site: makeSite('Wellfound', 'https://wellfound.com'),
        newEntries: [],
        botBlocked: true,
      },
    ];
    const text = buildText(results);
    expect(text).toContain('New Jobs');
    expect(text).toContain('Login Required');
    expect(text).toContain('Bot Protection');
  });

  it('lists all entries from multiple sites', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('SiteA'),
        newEntries: [{ id: 'a:1', title: 'Job A1', url: 'https://sitea.com/1' }],
      },
      {
        site: makeSite('SiteB'),
        newEntries: [
          { id: 'b:1', title: 'Job B1', url: 'https://siteb.com/1' },
          { id: 'b:2', title: 'Job B2', url: 'https://siteb.com/2' },
        ],
      },
    ];
    const text = buildText(results);
    expect(text).toContain('Job A1');
    expect(text).toContain('Job B1');
    expect(text).toContain('Job B2');
    expect(text).toContain('SiteA');
    expect(text).toContain('SiteB');
  });

  it('uses id as fallback when entry has no title', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('Test'),
        newEntries: [{ id: 'test:fallback-id', url: 'https://example.com/jobs/1' }],
      },
    ];
    const text = buildText(results);
    expect(text).toContain('test:fallback-id');
  });

  it('includes a sign-in reminder in the auth section', () => {
    const results: SiteResult[] = [
      {
        site: makeSite('Test', 'https://example.com/jobs'),
        newEntries: [],
        authRequired: true,
      },
    ];
    const text = buildText(results);
    expect(text.toLowerCase()).toContain('sign in');
  });
});
