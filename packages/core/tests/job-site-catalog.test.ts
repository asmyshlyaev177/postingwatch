import { describe, it, expect } from 'vitest';
import {
  buildSiteUrl,
  buildSiteUrls,
  fillDays,
  JOB_SITE_CATALOG,
  renderJobSites,
  sitesForScope,
  toSlug,
} from '#src/job-site-catalog.js';
import { DEFAULT_JOB_SITES } from '#src/default-job-sites.js';
import { getSiteLines, isWebAddress } from '#src/job-site-lines.js';

const hostsOf = (urls: string[]) => new Set(urls.map((url) => new URL(url).hostname));

describe('the job site catalog', () => {
  it('names every board the shipped job sites walk, and none they do not list, on or commented out', () => {
    const walked = hostsOf(getSiteLines(DEFAULT_JOB_SITES).map((line) => line.text));
    const listed = hostsOf(DEFAULT_JOB_SITES.match(/https:\/\/\S+/g) ?? []);
    const offered = hostsOf(JOB_SITE_CATALOG.map((site) => site.url));

    expect([...walked].filter((host) => !offered.has(host))).toEqual([]);
    expect([...offered].filter((host) => !listed.has(host))).toEqual([]);
  });

  it('builds a web address for any keyword, placeholders gone', () => {
    for (const keyword of ['Frontend', 'Product Manager', 'C++', 'Node.js / Go']) {
      for (const site of JOB_SITE_CATALOG) {
        const url = buildSiteUrl(site, { keyword }) ?? '';
        expect(isWebAddress(url), site.host).toBe(true);
        expect(url).not.toContain('{{');
      }
    }
  });

  it('gives no address for a keyword a board cannot carry, and leaves that board out of the sites', () => {
    const remoteok = JOB_SITE_CATALOG.find((site) => site.host === 'remoteok.com')!;
    const wellfound = JOB_SITE_CATALOG.find((site) => site.host === 'wellfound.com')!;
    const totaljobs = JOB_SITE_CATALOG.find((site) => site.host === 'www.totaljobs.com')!;
    // Only "<keyword>-developer" slugs honour the board's filters; a keyword naming the word keeps one.
    expect(buildSiteUrl(totaljobs, { keyword: 'Frontend', days: 3 })).toContain(
      '/jobs/frontend-developer?',
    );
    expect(buildSiteUrl(totaljobs, { keyword: 'Frontend Developer', days: 3 })).toContain(
      '/jobs/frontend-developer?',
    );
    expect(buildSiteUrl(remoteok, { keyword: '' })).toBeNull();
    expect(buildSiteUrl(remoteok, { keyword: 'Разработчик' })).toBeNull();
    expect(buildSiteUrl(remoteok, { keyword: 'Développeur' })).toBe(
      'https://remoteok.com/remote-developpeur-jobs',
    );
    expect(buildSiteUrl(wellfound, { keyword: '' })).toBe('https://wellfound.com/jobs');
    expect(renderJobSites([remoteok, wellfound], [''])).toBe('https://wellfound.com/jobs');
    for (const site of JOB_SITE_CATALOG) {
      const url = buildSiteUrl(site, { keyword: 'Frontend' });
      expect(url && !url.includes('--'), site.host).toBe(true);
    }
  });

  it('lists a searchable board once per title, each once, and a fixed board once', () => {
    const remoteok = JOB_SITE_CATALOG.find((site) => site.host === 'remoteok.com')!;
    const wellfound = JOB_SITE_CATALOG.find((site) => site.host === 'wellfound.com')!;
    expect(buildSiteUrls(remoteok, ['Frontend', 'React Developer', 'frontend'])).toEqual([
      'https://remoteok.com/remote-frontend-jobs',
      'https://remoteok.com/remote-react-developer-jobs',
    ]);
    expect(buildSiteUrls(wellfound, ['Frontend', 'React Developer'])).toEqual([
      'https://wellfound.com/jobs',
    ]);
    expect(renderJobSites([remoteok, wellfound], ['Frontend', 'React'])).toBe(
      'https://remoteok.com/remote-frontend-jobs\nhttps://remoteok.com/remote-react-jobs\n\nhttps://wellfound.com/jobs',
    );
  });

  // The Google handler ignores the query and sweeps every keyword itself; a second line ran
  // the same sweep again in parallel (127 extra URLs over 25 runs, 2026-10-23).
  it('lists Google once for any number of titles, as the shipped job sites carry it', () => {
    const google = JOB_SITE_CATALOG.find((site) => site.host === 'www.google.com')!;
    const line = 'https://www.google.com/search?q=postingwatch-ats';
    expect(buildSiteUrls(google, ['Frontend', 'Product Manager', 'C++'], 7)).toEqual([line]);
    const text = renderJobSites(sitesForScope('any'), ['Frontend', 'React Developer']);
    const lines = getSiteLines(text).map((l) => l.text);
    expect(lines.filter((url) => new URL(url).hostname === 'www.google.com')).toEqual([line]);
    expect(getSiteLines(DEFAULT_JOB_SITES).map((l) => l.text)).toContain(line);
  });

  it('encodes the keyword for a query and slugs it for a path', () => {
    const indeed = JOB_SITE_CATALOG.find((site) => site.host === 'www.indeed.com')!;
    const remoteok = JOB_SITE_CATALOG.find((site) => site.host === 'remoteok.com')!;
    expect(buildSiteUrl(indeed, { keyword: 'Product Manager' })).toContain('q=Product%20Manager&');
    expect(buildSiteUrl(remoteok, { keyword: 'Product Manager' })).toBe(
      'https://remoteok.com/remote-product-manager-jobs',
    );
    expect(toSlug(' Node.js / Go ')).toBe('node-js-go');
  });

  it("sets each board's day filter to the age window, the shipped default without one", () => {
    const workable = JOB_SITE_CATALOG.find((site) => site.host === 'jobs.workable.com')!;
    expect(buildSiteUrl(workable, { keyword: 'React' })).toContain('&day_range=3');
    expect(buildSiteUrl(workable, { keyword: 'React', days: 7 })).toContain('&day_range=7');
    // 0 is "no limit" in settings, which no board's filter can say.
    expect(buildSiteUrl(workable, { keyword: 'React', days: 0 })).toContain('&day_range=3');
    expect(renderJobSites([workable], ['React'], 2)).toContain('&day_range=2');
    expect(JOB_SITE_CATALOG.filter((site) => site.url.includes('{{days}}')).length).toBe(27);
  });

  it("rounds the window up to the next entry of a board's own date menu, and no further than its last", () => {
    const by = (host: string) => JOB_SITE_CATALOG.find((site) => site.host === host)!;
    const value = (host: string, days: number) => fillDays(by(host), days);
    expect([1, 2, 3, 4, 7, 10, 14, 20, 30, 90].map((d) => value('www.indeed.com', d))).toEqual([
      '1',
      '3',
      '3',
      '7',
      '7',
      '14',
      '14',
      '30',
      '30',
      '30',
    ]);
    expect(value('builtin.com', 4)).toBe('7');
    expect([2, 3, 4, 14, 90].map((d) => value('hh.ru', d))).toEqual(['3', '3', '7', '30', '30']);
    // The smallest entry when the window is narrower than any the board offers.
    expect(value('findwork.dev', 3)).toBe('7');
    // A menu whose URL values are not the counts.
    expect([1, 2, 3, 5].map((d) => value('remotefirstjobs.com', d))).toEqual([
      '24h',
      '3d',
      '3d',
      '7d',
    ]);
    expect(value('startup.jobs', 3)).toBe('7d');
    expect(value('whoishiring.io', 14)).toBe('30d');
    expect(buildSiteUrl(by('startup.jobs'), { keyword: 'React', days: 3 })).toBe(
      'https://startup.jobs/react-jobs?remote=true&since=7d',
    );
    // Every menu is ascending, so "the first entry that covers it" is the nearest.
    for (const site of JOB_SITE_CATALOG) {
      const steps = (site.days ?? []).map((s) => s.days);
      expect(steps, site.host).toEqual([...steps].sort((a, b) => a - b));
    }
  });

  it('lists the boards that passed the most postings first', () => {
    expect(JOB_SITE_CATALOG.slice(0, 4).map((site) => site.host)).toEqual([
      'www.linkedin.com',
      'www.google.com',
      'ats.local',
      'www.indeed.com',
    ]);
    expect(sitesForScope('any')[0].host).toBe('www.linkedin.com');
  });

  it('ticks those four by default and no other', () => {
    expect(JOB_SITE_CATALOG.filter((site) => site.ticked).map((site) => site.host)).toEqual([
      'www.linkedin.com',
      'www.google.com',
      'ats.local',
      'www.indeed.com',
    ]);
  });

  it('widens with the scope: a frontend search sees every board, a general one the general boards', () => {
    const any = sitesForScope('any');
    const software = sitesForScope('software');
    expect(any.every((site) => site.scope === 'any')).toBe(true);
    expect(software.length).toBeGreaterThan(any.length);
    expect(software.some((site) => site.scope === 'web-frontend')).toBe(false);
    expect(sitesForScope('web-frontend')).toEqual([...JOB_SITE_CATALOG]);
  });

  it('renders the job sites with each note above its address, as the fetcher reads them', () => {
    const sites = JOB_SITE_CATALOG.filter((site) => site.note).slice(0, 2);
    const text = renderJobSites(sites, ['Frontend']);
    expect(
      text.startsWith(`// ${sites[0].note}\n${buildSiteUrl(sites[0], { keyword: 'Frontend' })}`),
    ).toBe(true);
    expect(getSiteLines(text).map((line) => line.text)).toEqual(
      sites.map((site) => buildSiteUrl(site, { keyword: 'Frontend' })),
    );
    expect(text).toContain(`\n${buildSiteUrl(sites[1], { keyword: 'Frontend' })}`);
  });
});
